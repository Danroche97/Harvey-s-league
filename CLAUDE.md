# Harvey's League app

A PWA (plain HTML/JS, no build step) for a 10-team dynasty superflex league on Sleeper, with a salary cap in contract years and homebrew rules. Hosted on GitHub Pages from `main`. See README.md for the full picture.

## Branches

`main` is the stable branch, and GitHub Pages serves the live app from it, so anything pushed to `main` goes live for the whole league.

- Build new features and tweaks on a feature branch (`feature/<short-name>`) cut from the latest `main`. Push the branch and open a pull request. Merge into `main` only when the commish says so.
- Exception: trade blog and history updates (below) are data-only and may go straight to `main`. So do the daily GitHub Action's commits to `data/`.
- Before merging, run `node tests/cap.test.js` and check the changed screens at phone size, in light and dark mode. Bump `VERSION` in `sw.js` whenever app code changes.

## "Update the trade blog"

When the commish asks to update the trade blog or the history, write the posts yourself (no API key needed):

1. `NODE_USE_ENV_PROXY=1 node tools/build-history.mjs` rebuilds `data/history.json` from Sleeper. Run `git pull` first, since a daily GitHub Action also commits this file.
2. Find what's missing: `node tools/write-trade-blog.mjs --dry-run` lists every post to write and prints its prompt, which holds the facts to use. A trade needs an `initial` post when it has none, and a `review` once `reviewDue` (one year after the trade) has passed.
3. Add each post to `data/trade-blog.json` under `posts[tradeId].initial` or `.review`:
   `{title, body, grades:[{uid, team, grade}], verdict, written:"YYYY-MM-DD", by:"claude-code"}`.
   - One grade per side, in the same order as `sides` in history.json. Grades run A+ to F. `team` is the owner's label: the cap tab name in `league.json`, else `formerOwners`.
   - Initial reactions use only what was known on the trade date. Reviews use the "after" numbers and say whether the first take held up.
   - Keep to the facts in the dossier. Don't make up injuries or name the players a pick became.
   - Tone: a sharp, funny fantasy columnist, 2 to 4 short paragraphs. Remember superflex (QBs are premium), dynasty (age and picks matter) and the cap.
   - Do not change existing posts unless asked.
4. Check that the grades' team names match the sides, then serve the folder (`python3 -m http.server`) and open `#trades` to confirm the posts show.
5. Bump `VERSION` in `sw.js` only if app code changed (data files don't need it). Commit and push to `main`.

## Other notes

- `node tests/cap.test.js` runs the cap engine tests.
- Draft pick order comes from the commish's draft board sheet, saved in `data/draft-boards.json`. Re-import it with `NODE_USE_ENV_PROXY=1 node tools/import-draft-boards.mjs` when the commish updates the sheet (e.g. after a new draft), then rebuild the history.
- Commish settings, rules and payouts live in `league.json`. The starting contracts are in `contracts.json`.
