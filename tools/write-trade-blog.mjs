// Writes the trade blog in data/trade-blog.json with Claude.
//   * A new trade gets an "initial reaction", written only from what was known the day it happened.
//   * A trade that is a year old gets a "1 year later" review, written from how it actually played out.
// Posts already in the file are kept, so each run only writes what is missing.
//
//   npm install @anthropic-ai/sdk          (once)
//   ant auth login   # or set ANTHROPIC_API_KEY
//   node tools/build-history.mjs && node tools/write-trade-blog.mjs
//
// Options:  --dry-run (print the prompts, call nothing)   --limit N   --redo <tradeId>
//           --redo-reviews (rewrite the 1-year reviews of trades whose picks have since been drafted)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HIST = path.join(ROOT, 'data/history.json');
const BLOG = path.join(ROOT, 'data/trade-blog.json');
const MODEL = 'claude-opus-5-5';

const args = process.argv.slice(2);
const flag = f => args.includes(f);
const opt = f => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const DRY = flag('--dry-run'), LIMIT = Number(opt('--limit') || Infinity), REDO = opt('--redo'), REDO_REVIEWS = flag('--redo-reviews');
const picksResolved = t => t.sides.some(s => s.picks.some(k => ['player', 'skipped'].includes(k.became?.status)));

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'league.json'), 'utf8'));
const hist = JSON.parse(fs.readFileSync(HIST, 'utf8'));
const blog = fs.existsSync(BLOG) ? JSON.parse(fs.readFileSync(BLOG, 'utf8')) : {posts:{}};
blog.posts ||= {};

// Owner labels: the cap sheet's tab names, then former owners, then the Sleeper username.
const label = uid => cfg.cap?.owners?.[uid]?.tab || cfg.formerOwners?.[uid] || hist.owners[uid]?.name || 'Unknown';

const GRADES = ['A+','A','A-','B+','B','B-','C+','C','C-','D+','D','D-','F'];
const schema = {
  type:'object', additionalProperties:false,
  required:['title','body','grades','verdict'],
  properties:{
    title:{type:'string', description:'Punchy headline, under 70 characters'},
    body:{type:'string', description:'The post: 2 to 4 short paragraphs separated by blank lines, plain text'},
    grades:{type:'array', description:'One letter grade per side, in the same order as the sides were listed',
      items:{type:'object', additionalProperties:false, required:['team','grade'],
        properties:{team:{type:'string'}, grade:{type:'string', enum:GRADES}}}},
    verdict:{type:'string', description:'One sentence: who won, or why it is still too close to call'},
  },
};

const LEAGUE = `You write the trade blog for "${cfg.appName}", a 10-team dynasty fantasy football league on Sleeper.
League facts that change how trades should be judged:
- Superflex (a second QB can start), so quarterbacks are worth far more than in normal leagues.
- Dynasty: teams keep players for years, so age, youth and draft picks matter, not just this season.
- A salary cap measured in contract years (34 per team). Long contracts eat cap, and dropping a player with more than 2 years left leaves dead cap.
- The worst regular-season team is the league loser; the Toilet Bowl winner gets the best draft lottery odds.
Write like a sharp, funny fantasy columnist who knows these owners: confident takes, specific numbers, no hedging filler.
Use the owners' names as given. Do not invent injuries, stats or events that are not in the facts below; general knowledge of the NFL up to the trade date is fine.`;

// what a pick turned into, from the draft board (reviews only: the initial take can't know this)
function became(k, uid){
  const b = k.became || {}, at = b.no ? ` at pick ${b.round}.${String(b.slot).padStart(2, '0')}` : '';
  if (b.status === 'player'){
    const who = b.by === uid ? 'they' : `${label(b.by)} (the pick was traded on before the draft)`;
    return `; used${at}: ${who} drafted ${b.name} (${b.pos}${b.rookie ? ', rookie' : ''}). ${b.name} scored ${b.firstSeason.started} starting-lineup points for that team in ${k.season}, and ${b.startedSince} in total for them through now (${b.weeksSince} weeks rostered)`;
  }
  if (b.status === 'skipped') return `; never used${at}: the team's roster was already full, so the pick was skipped`;
  if (b.status === 'not drafted yet') return '; that draft has not happened yet';
  return '';
}

function side(s, season, after){
  const lines = s.players.map(p => {
    let t = `${p.name} (${p.pos}${p.age ? `, age ${Math.round(p.age)}` : ''}): ${p.before.ppg} points per game in ${p.before.games} games this season before the trade`;
    if (after) t += `; over the next year on the new team: ${p.after.pts} points (${p.after.startedPts} in the starting lineup) across ${p.after.weeksOnTeam} weeks rostered`;
    return t;
  });
  for (const k of s.picks) lines.push(`${k.season} round ${k.round} draft pick (originally ${label(k.from)}'s)` + (after ? became(k, s.uid) : ''));
  if (s.faab) lines.push(`$${s.faab} of waiver budget`);
  return `${label(s.uid)} receives:\n${lines.length ? lines.map(l => '  - ' + l).join('\n') : '  - nothing'}`;
}

function prompt(t, kind){
  const facts = t.sides.map(s => side(s, t.season, kind === 'review')).join('\n\n');
  const order = t.sides.map(s => label(s.uid)).join(', then ');
  if (kind === 'initial') return `${LEAGUE}

Write the INITIAL REACTION post for this trade, as if it were the day it happened (${t.date}, ${t.season} season, week ${t.week}). You know only what was known that day: do not mention how anything turned out later.

${facts}

Grade each side on the value they got at the time. Give the grades in this order: ${order}.`;
  const first = blog.posts[t.id]?.initial;
  return `${LEAGUE}

Write the 1 YEAR LATER REVIEW of this trade from ${t.date} (${t.season} season, week ${t.week}). Say how it actually turned out using the numbers below, and whether the original take held up.${first ? `\n\nThe original take graded it ${first.grades.map(g => `${g.team} ${g.grade}`).join(', ')} and said: "${first.verdict}"` : ''}

${facts}

Where the facts say who a draft pick became, judge the pick by that player. Otherwise say what it could still become, and do not name a player picked with it.
Grade each side with hindsight. Give the grades in this order: ${order}.`;
}

let client;
async function write(t, kind){
  const content = prompt(t, kind);
  if (DRY){ console.log(`\n===== ${t.id} ${kind} =====\n${content}`); return null; }
  if (!client){ const { default: Anthropic } = await import('@anthropic-ai/sdk'); client = new Anthropic(); }
  // Server-side fallbacks: if a safety check declines, the API retries on a fallback model in the same call.
  const res = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 8000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    thinking: {type: 'adaptive'},
    output_config: {effort: 'medium', format: {type: 'json_schema', schema}},
    messages: [{role: 'user', content}],
  });
  if (res.stop_reason === 'refusal') throw new Error('declined to write this post');
  if (res.stop_reason === 'max_tokens') throw new Error('ran out of tokens');
  const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('');
  const out = JSON.parse(text);
  if (out.grades.length !== t.sides.length) throw new Error(`expected ${t.sides.length} grades, got ${out.grades.length}`);
  out.grades = out.grades.map((g, i) => ({uid: t.sides[i].uid, team: label(t.sides[i].uid), grade: g.grade}));
  return {...out, written: new Date().toISOString().slice(0, 10), by: res.model};
}

const today = new Date().toISOString().slice(0, 10);
const jobs = [];
for (const t of hist.trades){
  const p = blog.posts[t.id] || {};
  if (REDO === t.id){ delete p.initial; delete p.review; }
  if (REDO_REVIEWS && picksResolved(t)) delete p.review;
  if (!p.initial) jobs.push([t, 'initial']);
  if (!p.review && t.reviewDue <= today) jobs.push([t, 'review']);
}
console.log(`${jobs.length} post(s) to write`);

let done = 0, failed = 0;
for (const [t, kind] of jobs.slice(0, LIMIT)){
  try {
    const post = await write(t, kind);
    if (!post) continue;
    (blog.posts[t.id] ||= {})[kind] = post;
    blog.updated = new Date().toISOString();
    fs.writeFileSync(BLOG, JSON.stringify(blog, null, 1));   // save after every post, so a crash loses nothing
    console.log(`✓ ${t.date} ${kind}: ${post.title}`);
    done++;
  } catch (e){
    failed++;
    const status = e?.status ? ` (HTTP ${e.status})` : '';
    console.error(`✗ ${t.id} ${kind}${status}: ${e.message}`);
    if (e?.status === 401 || e?.status === 403 || /authentication/i.test(e.message)){ console.error('Check your login: ant auth login, or set ANTHROPIC_API_KEY.'); process.exit(1); }
  }
}
if (!DRY) console.log(`wrote ${done}, failed ${failed}`);
