#!/usr/bin/env node
// Sends every email bundle in emails/ that hasn't gone out yet, one tailored copy per team,
// through Gmail. Run by .github/workflows/emails.yml; secrets come from the environment:
//   GMAIL_USER, GMAIL_APP_PASSWORD, LEAGUE_EMAILS = {"DR":"a@b.com", ...}
// A bundle with "test": true sends every team's copy to the test address only
// (LEAGUE_EMAILS[bundle.testTo || "DR"]), with the team named in the subject.
//
//   node tools/send-emails.mjs --preview <dir>   writes the HTML instead of sending
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderFor } from './render-email.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'emails'), SENT = path.join(DIR, 'sent.json');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'league.json'), 'utf8'));
const OWNERS = Object.values(CFG.cap.owners).map(o => o.tab);
const pi = process.argv.indexOf('--preview'), preview = pi > 0 ? process.argv[pi + 1] : null;
const MAX_AGE_DAYS = 4;   // never blast out a stale bundle (e.g. after a re-run)

const sent = fs.existsSync(SENT) ? JSON.parse(fs.readFileSync(SENT, 'utf8')) : {};
const bundles = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter(f => f.endsWith('.json') && f !== 'sent.json')
  .map(f => ({file: f, ...JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'))})) : [];
const key = b => b.id + (b.test ? ':test' : '');
const todo = bundles.filter(b => preview || !sent[key(b)]);
if (!todo.length){ console.log('Nothing to send.'); process.exit(0); }

let transport = null, emails = {};
if (!preview){
  const {GMAIL_USER, GMAIL_APP_PASSWORD, LEAGUE_EMAILS} = process.env;
  if (!GMAIL_USER || !GMAIL_APP_PASSWORD || !LEAGUE_EMAILS){ console.error('Missing GMAIL_USER, GMAIL_APP_PASSWORD or LEAGUE_EMAILS secret.'); process.exit(1); }
  // phones turn " into curly quotes; accept either
  try { emails = JSON.parse(LEAGUE_EMAILS.replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"').replace(/[\u2018\u2019]/g, "'")); }
  catch { console.error('LEAGUE_EMAILS is not valid JSON. It should look like {"DR":"you@example.com"}.'); process.exit(1); }
  console.log(`Addresses on file for: ${Object.keys(emails).filter(k => /@/.test(emails[k] || '')).join(', ') || 'nobody'}`);
  const nodemailer = (await import('nodemailer')).default;
  transport = nodemailer.createTransport({host: 'smtp.gmail.com', port: 465, secure: true, auth: {user: GMAIL_USER, pass: GMAIL_APP_PASSWORD.replace(/\s/g, '')}});
}

for (const b of todo){
  const age = (Date.now() - Date.parse(b.written || 0)) / 864e5;
  if (!preview && !(age <= MAX_AGE_DAYS)){ console.log(`Skipping ${b.file}: written ${b.written}, too old to send.`); sent[key(b)] = {skipped: 'stale', at: new Date().toISOString()}; continue; }
  const done = [];
  for (const owner of OWNERS){
    const {subject, html, text} = renderFor(b, owner);
    if (preview){ fs.mkdirSync(preview, {recursive: true}); fs.writeFileSync(path.join(preview, `${b.id}-${owner}.html`), html); done.push(owner); continue; }
    const to = b.test ? emails[b.testTo || 'DR'] : emails[owner];
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to || '')){ console.log(`  no address yet for ${b.test ? (b.testTo || 'DR') : owner}, skipped`); continue; }
    await transport.sendMail({from: `"Harvey's League" <${process.env.GMAIL_USER}>`, to,
      subject: b.test ? `[TEST · ${owner}'s copy] ${subject}` : subject, html, text});
    done.push(owner);
    await new Promise(r => setTimeout(r, 1500));   // stay well under Gmail's rate limits
  }
  console.log(`${b.file}: ${preview ? 'previewed' : 'sent'} ${done.length} (${done.join(', ')})`);
  if (!preview) sent[key(b)] = {at: new Date().toISOString(), teams: done, test: !!b.test};
}
if (!preview) fs.writeFileSync(SENT, JSON.stringify(sent, null, 1) + '\n');
