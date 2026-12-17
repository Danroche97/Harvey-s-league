# Harvey's League app

A phone app for our Sleeper league: live scores, standings, rosters and moves from Sleeper, plus our homebrew rules. It's a web app that installs to the home screen on iPhone and Android, so there's no App Store and nothing to pay for.

## 1. Put it online (free, about 5 minutes)

**GitHub Pages**
1. Create a GitHub repo (public), and upload everything in this folder.
2. In the repo, go to **Settings → Pages → Build and deployment**, set *Source* to **Deploy from a branch**, then pick `main` and `/ (root)`.
3. Your app is live at `https://<your-username>.github.io/<repo-name>/` after a minute.

**Netlify (even easier):** go to app.netlify.com/drop and drag this folder onto the page.

## 2. Connect your league

Open `league.json` and paste your Sleeper league ID into `"leagueId"`. To find it in Sleeper, open the league, then **Settings → General**, and scroll down. It's also the long number in the league's web address (sleeper.com/leagues/**1234567890…**).

If you leave it blank, the app asks each person for the ID the first time they open it.

## 3. Tell the league to install it

- **iPhone:** open the link in **Safari** → Share button → **Add to Home Screen**.
- **Android:** open the link in **Chrome** → ⋮ menu → **Install app** (or *Add to Home screen*).

## Editing your homebrew rules

Everything homebrew lives in **`league.json`**. Edit it on GitHub (click the file → pencil icon → *Commit changes*), and everyone sees the update the next time they open the app.

| Section | What it's for |
|---|---|
| `appName`, `commissioner` | Shown in the header and on the Rules tab |
| `announcements` | Pinned at the top of Home (the two newest show) |
| `rules` | The rulebook. Each rule has `id`, `category`, `title`, `summary` (always shown), `details` (shown when tapped) |
| `rulings` | Your log of commish decisions, newest first |

In `details` and `body` text you can use `**bold**`, start lines with `- ` for bullet lists, and leave a blank line between paragraphs. In JSON, a line break is written as `\n`.

The examples in `league.json` are placeholders, so replace them with your real rules. If the app stops loading after an edit, there's usually a missing comma or quote. Paste the file into jsonlint.com to find it.

## What's in the app

- **Home:** announcements, the league loser, this week's high and low score, the Toilet Bowl bracket, latest rulings
- **Matchups:** any week, with both starting lineups and player points
- **Standings:** seeds with playoff, Toilet Bowl and league loser tags, both brackets, draft lottery odds, and payouts (1st, 2nd, each week's $20 high score, and money won so far). Tap a team to see its contracts.
- **Cap:** every team's cap use against the 34-year limit, plus a **Sheet check** for the commish
- **History:** the trophy case, all-time standings (head-to-head, median and playoff records), start/sit accuracy for every owner and season, owner pages with head-to-head records against everyone, every draft since 2021 (by round or by team, with rookies, steals and each pick's first-season points), and the trade archive with graded blog posts
- **Rules:** the by-laws as a searchable rulebook
- **Moves** (linked from Home): trades, waivers and free-agent pickups by week

## How the salary cap works

The app keeps the cap **automatically**. You don't need to maintain per-owner contract tabs any more.

1. **Starting point:** `contracts.json` holds every rostered player's contract as of Dec 17, 2026. It was built from the old contract sheet, with in-season pickups at 1 year.
2. **Sleeper moves after that are applied automatically, in order:**
   - **Waiver or free-agent add:** a 1-year deal.
   - **Drop:** the contract is voided. If he had more than 2 years left, the guaranteed years stay as **dead cap** and count down each season: 3 years left = 1 dead this season, 4 = 2 then 1, 5 = 3, 2, 1.
   - **Trade:** the contract moves with the player.
3. **Commish edits** handle everything else: rookie signings, extensions, penalties and odd cases.

Contracts tick down by themselves each season. When Sleeper rolls the league over to 2027, the app follows the new league back to this one, so nothing is lost. **IR players count** against the cap.

The Cap tab shows each team, a **Needs the commish** box (unsigned rookies, expired deals, edit rows it couldn't understand) and the latest cap moves. Each team page shows contracts by year, dead cap, what cutting each player would cost, and the team's cap history.

### Commish edits

Edits live in an **App Ledger** tab of the league Google Sheet. Each row has these columns:

| When | Type | Team | Player | Years | Season | Note | Id |
|---|---|---|---|---|---|---|---|

- **Type:** `Contract`, `Extension`, `Dead cap`, `Clear dead cap` or `Void`
- **Team:** the owner's short name: DR, Miller, Paul, Shelly, Zack, Ryan, Billy, Alec, Nick or DS
- **Years** are years left starting in **Season** (blank means the current season). An extension that starts next season leaves the current deal running until then.
- Rows apply in **When** order alongside Sleeper's moves. Rows with no date apply last.

**Edit from the app (recommended).** This is a one-time setup of about 5 minutes:
1. Open the league Google Sheet → **Extensions → Apps Script**.
2. Paste in `apps-script.gs` from this folder, and change `PASSCODE` at the top.
3. Choose `setup` in the function menu and click **Run**. Approve the permissions. This creates the App Ledger tab.
4. Click **Deploy → New deployment → Web app**. Set *Execute as* to **Me** and *Who has access* to **Anyone**.
5. Put the Web app URL in `league.json` → `cap` → `appsScriptUrl`.
6. In the app, go to **Cap → Commish? Unlock editing** and enter your passcode.

After that, **Edit**, **Set a contract** and **Add dead cap** buttons appear on team pages, and **Undo** appears on your past edits. Everyone can read the edit log. Only the passcode can change it.

**Or type rows straight into the App Ledger tab.** This works even without the script, though you still need to run `setup` once, or create the tab with the headers above.

The sheet must stay shared as **"Anyone with the link can view."**

### Re-freezing the starting point

Normally you never need this. If the starting point ever has to be rebuilt, edit `contracts.json` (`L` = years left in `season`, `r` = Sleeper roster id), or ask for a fresh snapshot.

### Tests

`node tests/cap.test.js` checks the cap rules: pickups, the 3, 4 and 5-year dead-cap cases, trades, extensions and each edit type.

Data comes from Sleeper's public read-only API, which needs no login. Player names are cached on each phone for a day.

## League history and the trade blog

Past seasons don't change, so the History tab reads two files instead of making hundreds of Sleeper requests:

- `data/history.json`: every season, game, start/sit grade, draft and trade. Drafts come from Sleeper, the commish's draft-day roster adds, and the commish's draft board sheet (`draftBoardSheet` in `league.json`), which sets the pick numbers from 2022 on. The board is saved in `data/draft-boards.json`; after editing the sheet, run `node tools/import-draft-boards.mjs`, then rebuild the history. The rebuild prints any pick where the board and Sleeper disagree on the team. Rebuild it with `node tools/build-history.mjs` (it follows `previous_league_id` back to the league's first season).
- `data/trade-blog.json`: one post per trade. Every trade gets an **initial reaction** with a letter grade for each side, written only from what was known that day. A year later it gets a **1 year later review** written from how the players actually scored on their new teams.

**Start/sit accuracy** is the share of starting spots, in regular-season weeks, filled by a player who was in that week's best possible lineup. The best lineup fills the fixed slots first, then the flex spots from narrowest to widest. Ties count as correct.

### Writing new posts with Claude

`tools/write-trade-blog.mjs` writes the missing posts with the Claude API (model `claude-opus-5-5`). It writes an initial reaction for each new trade, and a review for each trade that turned a year old. Posts already in the file are kept.

```
npm install
ant auth login        # or set ANTHROPIC_API_KEY
node tools/build-history.mjs && node tools/write-trade-blog.mjs
```

Use `--dry-run` to see the prompts without calling the API, `--limit 5` to write only a few, and `--redo <tradeId>` to rewrite one trade. Server-side fallbacks are on: if Claude's safety checks decline a post, the API retries it on a fallback model in the same call. The first 64 posts were written from the same data (marked `"by":"seed"`). Edit any post by hand in `data/trade-blog.json`.

**Automatic updates:** `.github/workflows/history.yml` runs both scripts every morning and commits any changes. On GitHub, add your key under Settings → Secrets and variables → Actions as `ANTHROPIC_API_KEY`. Without the key, the history still updates; only new posts wait.

## Updating the app's code

If you change `app.js`, `styles.css` or `index.html`, bump `VERSION` in `sw.js` (for example `v2` → `v3`) so phones pick up the new version. Edits to `league.json` alone don't need this.
