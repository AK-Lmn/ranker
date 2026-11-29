# North Star: Flisk Ranker

Serves the org North Star: [docs/NORTH_STAR.md](https://github.com/flisk-sh/.github/blob/main/docs/NORTH_STAR.md).
Ranker does not run a Flisk stack, so it cannot count healthy projects. Its own promise is a ranking people can trust:
"products ranked by stars gained, counted the same way for everyone". A ranking is only as good as the star counts under it.

**Metric:** mean absolute error, in percent of GitHub's live star count, of the stars `ranker.flisk.si` shows for the repos on
Trendshift's front page (25 repos, public). Lower is better.

**Baseline:** the same error for the stars Trendshift shows for the same repos, read in the same minute. Trendshift is where
Ranker's hourly seed comes from, so it is the real alternative a visitor could open instead.

**Target:** Ranker's error is at most 1/1.5 of Trendshift's (`ratio` 1.5, `better` lower). Ranker reads GitHub directly, so it
should be more accurate than a mirror of it. This is a target to reach, not one already met.

**How it is measured:** `node bench/north-star.mjs --write` (or `gel north-star --measure`). It reads Trendshift's page,
the four `/api/trending?period=` lists of Ranker (100 products each), and `api.github.com/repos/<owner>/<repo>` for each repo
both sites show. No login, no dependencies. `GITHUB_TOKEN` is optional and only lifts GitHub's 60 calls an hour limit.
The per-repo numbers are in `bench/north-star.json` under `rows`.

**Limits:**
- Only repos both sites show are counted (`compared` in the result, 17 of 25 on the first run). The other 8 are not in any
  Ranker top-100 list, so their error is not measured here. Coverage is not part of this number.
- One run is one moment: a repo that gained stars in the last hour looks wrong for whoever is older. Both sources are compared
  at the same moment, but the sample changes every day.
- It measures star counts, not the "stars gained" figure itself: GitHub has no cheap public history for that.

**Brief numbers:** `docs/brief.json`. Visitors, visits, pages per visit and non-direct visitors come from the Flisk
analytics tool `site_stats` (30 days, read on 2026-11-29), recorded in `docs/brief-sources.md`. The test count is from `bun test`
at the commit whose CI run is linked.
