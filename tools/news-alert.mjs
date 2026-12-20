#!/usr/bin/env node
// Fake News alerts: when a new story lands in data/news.json, send its headline to every phone that
// signed up for "New Fake News stories" in the app (#alerts), either every story or only those tagged with one owner. Run by the "Fake News alerts" Action
// whenever data/news.json changes on main, and hourly as a backup.
//
// Only stories written in the last 12 hours count, so a phone that signs up later isn't flooded with
// old ones. Each phone hears about each story once (the Apps Script keeps what was sent). If a phone
// has missed more than one, it gets the newest with a count of the others.
//
//   node tools/news-alert.mjs              send (needs ALERTS_KEY)
//   node tools/news-alert.mjs --dry-run [--now 2026-12-20T03:00:00Z] [--tag DS]   print what would be sent
//                                          (--tag: as a phone that only wants stories about that owner)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { vapid } from './push-key.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'league.json'), 'utf8'));
const NEWS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'news.json'), 'utf8'));
const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const DRY = process.argv.includes('--dry-run');
const NOW = arg('--now') ? Date.parse(arg('--now')) : Date.now();
const KEY = process.env.ALERTS_KEY || '';
const SITE = (CFG.alerts?.subject || 'https://danroche97.github.io/Harvey-s-league/').replace(/\/?$/, '/');
const WINDOW = 12 * 36e5;

const fresh = (NEWS.stories || []).filter(s => s.written && NOW - Date.parse(s.written) < WINDOW && Date.parse(s.written) <= NOW + 6e4)
  .sort((a, b) => Date.parse(b.written) - Date.parse(a.written));
if (!fresh.length){ console.log('No story in the last 12 hours.'); process.exit(0); }

let phones;
if (DRY) phones = [{id:'dry-run', team:'', news:true, newsTag:arg('--tag') || '', sent:{}}];
else {
  if (!KEY || !CFG.cap?.appsScriptUrl) throw new Error('News alerts need ALERTS_KEY and league.json cap.appsScriptUrl');
  const r = await (await fetch(CFG.cap.appsScriptUrl, {method:'POST', headers:{'Content-Type':'text/plain'}, body:JSON.stringify({action:'alertsList', key:KEY})})).json();
  if (!r.ok) throw new Error('Apps Script: ' + r.error);
  phones = r.phones;
}

const cut = (t, n) => t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t;
const messages = [];
for (const ph of phones){
  if (!ph.news) continue;
  // a phone can ask for only the stories tagged with one owner (newsTag); none means every story
  const unsent = fresh.filter(s => !(ph.sent || {})['news:' + s.id] && (!ph.newsTag || (s.tags || []).includes(ph.newsTag)));
  if (!unsent.length) continue;
  const s = unsent[0], more = unsent.length - 1, at = new Date(NOW).toISOString();
  messages.push({ph, mark:Object.fromEntries(unsent.map(x => ['news:' + x.id, at])), payload:{
    title: cut('Fake News: ' + s.title, 120),
    body: cut((s.dek || '') + (more ? `\n(+${more} more new ${more === 1 ? 'story' : 'stories'})` : ''), 300),
    url: '#story-' + s.id, tag: 'news', image: s.art ? SITE + s.art : undefined}});
}

if (DRY){
  for (const m of messages) console.log(`→ ${m.payload.title}\n${m.payload.body}\n(opens ${m.payload.url}${m.payload.image ? ', picture ' + m.payload.image : ''})`);
  if (!messages.length) console.log('Nothing to send.');
  process.exit(0);
}

const webpush = (await import('web-push')).default;
const v = vapid(KEY);
webpush.setVapidDetails(SITE, v.publicKey, v.privateKey);
const sentOut = {}, gone = [];
for (const m of messages){
  try { await webpush.sendNotification(m.ph.sub, JSON.stringify(m.payload), {TTL:6 * 3600, urgency:'normal'}); sentOut[m.ph.id] = m.mark; }
  catch (e){ if (e.statusCode === 404 || e.statusCode === 410) gone.push(m.ph.id);
    else console.log(`Couldn't send to a phone: ${e.statusCode || ''} ${e.body || e.message}`); }
}
if (Object.keys(sentOut).length || gone.length){
  const r = await (await fetch(CFG.cap.appsScriptUrl, {method:'POST', headers:{'Content-Type':'text/plain'}, body:JSON.stringify({action:'alertsSent', key:KEY, sent:sentOut, gone})})).json();
  if (!r.ok) console.log('Could not record what was sent:', r.error);
}
console.log(`"${fresh[0].title}": ${Object.keys(sentOut).length} sent, ${gone.length} removed, ${phones.filter(p => p.news).length} phone(s) signed up for news.`);
