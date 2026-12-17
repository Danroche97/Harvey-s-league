# Pick 'Em app

A phone app for our NFL pick 'em, served at `https://danroche97.github.io/Harvey-s-league/pickem/`. Like Harvey's League, it installs to the home screen (Safari → Share → Add to Home Screen, or Chrome → Install app).

The Google Sheet stays the official record. The commish still types the lines into each "Week N" tab on Wednesday. The app reads those lines, saves each person's picks into their own column (bold = mortal lock), and scores everything from ESPN's final scores.

## Screens

- **Picks:** this week's games. Make or change your pick and your mortal lock until each game kicks off. Once a game starts you see everyone's pick on it, with points live.
- **Weeks:** any week as a grid, coloured like the sheet (red = underdog won, blue = covered, yellow = favorite won, 🔒 = lock), with totals.
- **Standings:** the leaderboard, the season in thirds, week by week, bragging rights, the preseason playoff picks (scored live from ESPN's seeds), and a **Sheet check** listing every week where the sheet's total differs from the app's.
- **Preseason:** everyone's division-winner and wild-card picks (from the Standings tab), each with its live chance from ESPN's Football Power Index, plus each person's expected bonus points. Super Bowl picks go in `config.json` → `superBowlPicks` (`{"DR": "SF", ...}`) and show with title odds.
- **Survivor:** the survivor pool, worked out from ESPN results.
- **Rules:** scoring and how picks work.

## Setup (once, about 10 minutes)

1. **Connect the sheet.** Open the pick 'em sheet → Extensions → Apps Script. Paste in `apps-script.gs`, change `ADMIN_CODE`, then Deploy → New deployment → Web app (Execute as: Me, Who has access: Anyone). Copy the URL into `config.json` → `appsScriptUrl`.
2. **Everyone picks their name** (👤 in the app) and chooses a 4 to 8 digit PIN. The PIN is what stops someone else from changing your picks. Forgotten PINs: the commish resets them on that same screen with `ADMIN_CODE`.
3. Optional: once everyone's using the app, set the sheet back to private (Share → Restricted). The script still reads and writes it. Leave link-viewing on if you want to keep running `tools/import-sheet.mjs` and `tools/audit.mjs`.

Until step 1 is done, the app is read-only and shows the saved copy in `data/2026.json`.

## What the script enforces

- Only you can change your picks (name + PIN).
- No picking, changing or clearing a pick once that game kicks off (ESPN's kickoff time).
- One mortal lock a week (one per round in the playoffs). You can move it until the game it's on kicks off.
- Nobody sees anyone else's pick (or lock) on a game until it kicks off.
- No pick by kickoff is an automatic L (0 points, no lock penalty).

## Scoring

| | Pick | 🔒 Lock |
|---|---|---|
| Underdog wins straight up (ML) | 3 | 6 |
| Covers the spread | 2 | 4 |
| Favorite wins straight up (ML) | 1 | 2 |
| Wrong / no pick | 0 | -3 |

A pick is "TEAM -3.5" / "TEAM +3.5" (against the spread) or "TEAM ML" / just "TEAM" (straight up). Preseason playoff picks: 3 points for the right team in the right spot, 1 for a playoff team in the wrong spot. They count once Week 18 is over.

## Commish

- `adjustments` in `config.json` changes a week's total by hand, e.g. to keep the sheet's call on a disputed pick:
  `{"week": 8, "name": "Jerry", "pts": -4, "note": "Kept the sheet's score"}`
- `NODE_USE_ENV_PROXY=1 node pickem/tools/import-sheet.mjs` refreshes `data/2026.json` from the sheet and ESPN (the archive and the read-only fallback). It never saves a pick for a game that hasn't kicked off.
- `node pickem/tools/audit.mjs [--colors]` checks the sheet's hand scoring against the app's: mistyped results, picks with the wrong sign, more than one bold pick in a week, and every total that differs.
- `node pickem/tests/scoring.test.js` runs the scoring tests.
- Bump `VERSION` in `pickem/sw.js` whenever the app's code changes.
