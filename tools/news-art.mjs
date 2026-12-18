// Draws a comic-book caricature for a Fake News story with Cloudflare Workers AI (FLUX.1 schnell, free tier),
// crops it to a 16:9 banner, bakes "SATIRE · AI ILLUSTRATION" into the corner, saves data/news-img/<id>.jpg
// and sets the story's `art` field in data/news.json.
//
//   NODE_USE_ENV_PROXY=1 node tools/news-art.mjs --id <story id> --scene "<what's happening>" [--pid <sleeper id>] [--look "<how he looks>"]
//     --pid    the lead player: adds his team's jersey colors and number to the prompt (from Sleeper)
//     --team / --number   the same by hand (e.g. --team PIT --number 9), or for a scene with no real player
//     --look   only what you know for sure about how he looks (hair, beard, build). Leave it out if unsure.
//     --y      where the 16:9 crop starts, 0 = top of the square, 1 = bottom (default 0.12)
//     --from   recrop an image saved earlier with --keep, instead of drawing a new one
//     --keep   also save the square original here (a scratch folder, not the repo)
//     --dry-run  print the prompt only
// The Cloudflare token is added by the session's network proxy, so this script never sees it.
// Needs python3 with Pillow for the crop and label.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ACCOUNT = process.env.CF_ACCOUNT_ID || 'a2782b4c0ef9572ab31bfde20462ba2f';
const MODEL = '@cf/black-forest-labs/flux-1-schnell';

const args = process.argv.slice(2), opt = {};
for (let i = 0; i < args.length; i++) { const a = args[i]; if (!a.startsWith('--')) continue;
  const k = a.slice(2), v = args[i+1]; if (v === undefined || v.startsWith('--')) opt[k] = true; else { opt[k] = v; i++; } }
if (!opt.id || (!opt.scene && !opt.from)) { console.error('Usage: node tools/news-art.mjs --id <story id> --scene "<scene>" [--pid <id>] [--look "..."] [--y 0.12]'); process.exit(1); }

// Jersey colors only: no logos (FLUX draws garbled ones, and they're trademarks anyway).
const JERSEY = {
  ARI:'cardinal red jersey with white numbers', ATL:'black jersey with red trim and white numbers', BAL:'purple jersey with white numbers',
  BUF:'royal blue jersey with red trim and white numbers', CAR:'black jersey with light blue trim and white numbers', CHI:'navy blue jersey with orange numbers',
  CIN:'black jersey with orange numbers and orange stripes', CLE:'brown jersey with orange numbers', DAL:'white jersey with navy blue numbers and silver pants',
  DEN:'orange jersey with navy blue numbers', DET:'bright Honolulu blue jersey with white numbers and silver pants', GB:'dark green jersey with gold and white sleeve stripes and white numbers',
  HOU:'deep navy jersey with red trim and white numbers', IND:'royal blue jersey with white numbers', JAX:'teal jersey with gold trim and white numbers',
  KC:'red jersey with gold trim and white numbers', LV:'black jersey with silver numbers', LAC:'powder blue jersey with gold trim and white numbers',
  LAR:'royal blue jersey with yellow numbers', MIA:'aqua jersey with orange trim and white numbers', MIN:'purple jersey with gold trim and white numbers',
  NE:'navy blue jersey with red trim and white numbers', NO:'black jersey with gold numbers', NYG:'royal blue jersey with red trim and white numbers',
  NYJ:'kelly green jersey with white numbers', PHI:'midnight green jersey with white numbers', PIT:'black jersey with gold numbers',
  SF:'scarlet red jersey with gold trim and white numbers', SEA:'navy blue jersey with neon green trim and white numbers', TB:'red jersey with pewter trim and white numbers',
  TEN:'navy blue jersey with light blue trim and white numbers', WAS:'burgundy jersey with gold numbers',
};
const STYLE = 'Bold modern comic-book caricature, thick clean outlines, bright flat colors with cel shading, exaggerated big head on a smaller body, expressive funny face, sports cartoon';
const FRAME = 'Landscape framing: the main character is centered with his head in the upper middle of the picture, the funny props on either side of him, all inside the middle band of the image. No logos, no words, no letters, no numbers other than the jersey number.';

async function sleeperPlayer(pid) {
  const r = await fetch('https://api.sleeper.app/v1/players/nfl'); if (!r.ok) throw new Error('Sleeper players ' + r.status);
  return (await r.json())[pid];
}

async function main() {
  const out = path.join(ROOT, 'data/news-img', opt.id + '.jpg');
  let src;
  if (opt.from) src = opt.from;
  else {
    let team = opt.team, number = opt.number, pos = '';
    if (opt.pid && !/^[A-Z]+$/.test(opt.pid)) { const p = await sleeperPlayer(opt.pid);
      if (p) { team ??= p.team; number ??= p.number; pos = p.position || ''; } }
    const POS = {QB:'quarterback', RB:'running back', WR:'wide receiver', TE:'tight end', K:'kicker'};
    const who = team && JERSEY[team] ? `The main character is an NFL ${POS[pos] || 'football player'}${opt.look ? `, ${opt.look},` : ''} wearing a ${JERSEY[team]}${number ? `, number ${number}` : ''}. ` : (opt.look ? `The main character: ${opt.look}. ` : '');
    const prompt = `${STYLE}. ${who}Scene: ${opt.scene}. ${FRAME}`.slice(0, 2048);
    console.log(prompt);
    if (opt['dry-run']) return;
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/run/${MODEL}`, {
      method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({prompt, steps: 8})});
    const j = await r.json().catch(() => ({}));
    if (!j.result?.image) { console.error('Cloudflare said no:', r.status, JSON.stringify(j.errors || j).slice(0, 300)); process.exit(2); }
    src = path.join(opt.keep || fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'art-')), opt.id + '-square.jpg');
    fs.mkdirSync(path.dirname(src), {recursive: true});
    fs.writeFileSync(src, Buffer.from(j.result.image, 'base64'));
  }
  fs.mkdirSync(path.dirname(out), {recursive: true});
  const py = spawnSync('python3', ['-I', '-c', CROP, src, out, String(opt.y ?? 0.12)], {stdio: 'inherit'});
  if (py.status) process.exit(3);
  const file = path.join(ROOT, 'data/news.json'), news = JSON.parse(fs.readFileSync(file, 'utf8'));
  const s = news.stories.find(x => x.id === opt.id);
  if (s) { s.art = `data/news-img/${opt.id}.jpg`; fs.writeFileSync(file, JSON.stringify(news, null, 1) + '\n'); console.log('Saved', s.art); }
  else console.log('Saved', out, '(no story with that id yet: add "art" yourself)');
}

// crop to 16:9 from the given height, shrink to 960x540, bake in the label
const CROP = `
import sys
from PIL import Image, ImageDraw, ImageFont
src, out, y = sys.argv[1], sys.argv[2], float(sys.argv[3])
im = Image.open(src).convert('RGB'); W, H = im.size; h = round(W * 9 / 16)
top = max(0, min(H - h, round(y * H)))
im = im.crop((0, top, W, top + h)).resize((960, 540), Image.LANCZOS)
font = None
for f in ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf']:
    try: font = ImageFont.truetype(f, 32); break
    except Exception: pass
font = font or ImageFont.load_default()
d = ImageDraw.Draw(im, 'RGBA'); t = 'SATIRE \u00b7 AI ILLUSTRATION'
w = d.textlength(t, font=font)
d.rectangle((960 - w - 32, 540 - 52, 960, 540), fill=(0, 0, 0, 175))
d.text((960 - w - 16, 540 - 44), t, font=font, fill='white')
im.save(out, quality=80, optimize=True, progressive=True)
`;

main().catch(e => { console.error(e.message || e); process.exit(1); });
