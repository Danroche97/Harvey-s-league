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
- **Standings:** seeds with playoff, Toilet Bowl and league loser tags, both brackets, and draft lottery odds. Tap a team to see its contracts.
- **Cap:** every team's cap use against the 34-year limit, plus a **Sheet check** for the commish
- **Rules:** the by-laws as a searchable rulebook
- **Moves** (linked from Home): trades, waivers and free-agent pickups by week

## How the salary cap works in the app

The app reads the **contract sheet live**, one tab per owner. You keep managing contracts in Google Sheets exactly as before, and the app picks up changes when anyone opens it or taps refresh.

- It matches each sheet row to the player on that owner's Sleeper roster, and catches typos like "Bucky Irivng".
- **IR players count** against the cap.
- A waiver or free-agent pickup that isn't on the sheet yet counts as a **1-year deal**.
- A player who is on another owner's tab (traded, sheet not updated yet) still counts, and gets flagged.
- A player with no contract anywhere is flagged **No contract yet**.
- The app adds up the rows itself and doesn't rely on the sheet's **Total** cells.

**Sheet check** (bottom of the Cap tab) lists everything to tidy: pickups to add, dropped players to remove (flagging guaranteed years that would create a cap penalty), rows on the wrong tab, and spelling differences.

The sheet must stay shared as **"Anyone with the link can view"**, or the app can't read it.

**Settings in `league.json` → `cap`:**
- `limit`: 34
- `freeAgentYears`: default deal for pickups (1)
- `owners`: which sheet tab belongs to which Sleeper user (by user id), with the tab's `gid` (the number after `gid=` in the tab's URL). Update this if an owner changes or you add a tab.
- `contracts`: contracts for players who aren't on the sheet, e.g. `{ "player": "Isiah Pacheco", "years": { "2026": 2, "2027": 1 } }`
- `penalties`: dead cap from cutting guaranteed years, e.g. `{ "tab": "Shelly", "season": 2027, "years": 1, "note": "Cut X" }`

Data comes from Sleeper's public read-only API, which needs no login. Player names are cached on each phone for a day.

## Updating the app's code

If you change `app.js`, `styles.css` or `index.html`, bump `VERSION` in `sw.js` (for example `v2` → `v3`) so phones pick up the new version. Edits to `league.json` alone don't need this.
