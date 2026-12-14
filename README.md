# NSW Walks

Forty of the best walks in New South Wales, with the current alert status of each one read from the National Parks (NPWS) alert pages every morning.

The public page is `docs/index.html`. It reads `docs/data/walks.json`, which the daily refresh rewrites.

## How it works

1. **Fetch.** A headless browser (Playwright) opens each walk's NPWS alert page. A real browser is needed because NPWS builds its alert lists with JavaScript.
2. **Read.** Claude reads the page text and returns structured alerts: which part of the walk each one names, how serious it is, its dates, and one supporting sentence. It does not decide the status.
3. **Judge.** `scripts/status.mjs` applies fixed rules and gives the status. The rules are tested (`npm test`).
4. **Publish.** The result is saved to `docs/data/walks.json` and GitHub Pages serves the page.

### Status rules

- An alert counts only if it names the walk, one of its sections, or its trailhead.
- Park-wide and nearby alerts are shown as context and never change the status.
- Alerts past their end date no longer count. A closure that is past its end date but still listed gives **Check**.
- Statuses: Closed, Part closed, Check, Open with notices, Open. **Could not read** means the page gave no usable text. It does not mean the walk is closed.
- A multi-day route takes the worst status of its sections.
- A walk that NPWS does not manage (for example Bondi to Coogee) is never shown as Open.
- If a run cannot read most pages, it keeps the last good data and fails, so the page never shows a wave of false results.
- If a page cannot be read on a given day, the last good reading is shown and marked.

## Files

| Path | What it is |
| --- | --- |
| `data/walks.seed.json` | The 40 walks, their alert page addresses and sections. Edit this to change the list. |
| `data/state.json` | What was read last time. Lets unchanged pages skip the Claude call. |
| `scripts/refresh.mjs` | The daily job. |
| `scripts/fetch.mjs` | Opens pages in the browser. |
| `scripts/extract.mjs` | The Claude call and its instructions. |
| `scripts/status.mjs` | The status rules. |
| `.github/workflows/refresh.yml` | Runs the job every day at about 6am Sydney time. |
| `docs/` | The public site. |

## Setup (once)

1. Add a repository secret called `ANTHROPIC_API_KEY` (Settings, Secrets and variables, Actions).
2. Turn on GitHub Pages: Settings, Pages, Source "Deploy from a branch", Branch `main`, folder `/docs`.
3. Run the job once by hand: Actions, Daily refresh, Run workflow.

## Testing

- `npm test` runs the status rule tests.
- `npm run refresh:mock` runs the whole pipeline on fake data with no network. It writes `docs/data/walks.json`, so delete that file before publishing.
- To try a few walks for real without publishing, run the workflow with "only" set to ids such as `grand-canyon,six-foot-track`. The result is saved as a downloadable file on the run.

## Cost

Claude is only called when a page's text has changed since the last run, and at most 80 times per run (`MAX_CALLS`). Each run reports its token use at the end of the log and in `meta.usage` in `walks.json`. Set a monthly spend limit on the API account as the hard stop.

## Known limits

- Some walks have no NPWS alert page of their own (Kanangra to Katoomba uses the two park pages). Some are managed by councils or others (Bondi to Coogee, parts of the Great North Walk, Cape Byron town sections, the Jenolan end of the Six Foot Track). The page says so on each walk.
- Page addresses came from the original TrackBeacon data and have not all been checked. The first runs will show which ones need fixing: look at the review queue in `walks.json` and the saved raw page text on each run.
- The list of walks, and which are called iconic, is a draft.

## Attribution

Alert text is from NSW National Parks and Wildlife Service pages. &copy; State Government of NSW and Department of Climate Change, Energy, the Environment and Water. This project is independent and is not affiliated with or endorsed by NPWS. Check the NPWS website terms before using the data beyond a personal project.
