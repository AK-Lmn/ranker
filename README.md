# Flisk Ranker

Products ranked by stars gained on GitHub, each with a live README badge.

- Submit with one GitHub link. Name, description, license and stars are imported.
- Open any GitHub repo at `ranker.flisk.si/<address>`: `/owner/repo`, `/github.com/owner/repo` or `/https://github.com/owner/repo` (also `www.`, `http://`, `.git`, a trailing slash or extra path) goes to its page, or to the submit form with the link filled in when it is not listed yet.
- Rank = stars gained over today, this week, this month or this year, counted the same way for everyone.
- Every product gets an animated SVG badge: 250x55 (default) or 20 px high (`?size=small`).
- The badge look is one of 625: the body (25, from total stars) times the navy rank (25, from rank position).
- A product is "verified" when its README contains the badge.

## Languages

English is the default. French lives under `/fr/` (`/fr/` and `/fr/submit`); every language of a page links to the others with `hreflang` (and `x-default` points to English). Strings live in `src/i18n.js`; a missing key falls back to English. Other pages, the product rows and the live search messages are English for now. Any other `/fr/<x>` path is still a GitHub `owner/repo` path.

## Badge

```md
[![Flisk Ranker](https://ranker.flisk.si/badge/<slug>.svg)](https://ranker.flisk.si/p/<slug>)
```

Options: `?period=daily|weekly|monthly|yearly` (case-insensitive, default: `daily`; the badge falls back to `daily` for any other value), `?size=small`, `?scope=language` (rank among products in the same language, "#1 in Starlark today").

## Logos and seeding

Each product shows its GitHub owner's avatar (letter tile if it fails to load). The `seed-trendshift` workflow runs hourly and submits every repo listed on trendshift.io (`bun scripts/trendshift.mjs`); repos already listed are skipped. It also runs `scripts/languages.mjs`, which adds the top repos in unusual languages (Starlark, Lobster, Zig, Gleam, ...) plus `aaif-goose/goose`, one slice of the language list per hour.

## Develop

```bash
bun test
bun scripts/dev.mjs   # http://localhost:8820, sample data, fake GitHub
```

## Deploy

Cloudflare Worker with D1. Create the database, put its id in `wrangler.toml`, apply `schema.sql`, then `bunx wrangler@4 deploy`. An existing database also needs each file in `migrations/` once, before the deploy that uses it.
The hourly cron snapshots at most 40 products per run (Workers Free allows 50 outside calls).
Set `GITHUB_TOKEN` as a secret for a higher GitHub rate limit.

## Routes

`/`, `/p/:slug`, `/submit`, `/badges`, `POST /api/submit`, `POST /api/verify/:slug`, `/api/trending?period=daily|weekly|monthly|yearly`, `/badge/:slug.svg`, `/health`, `/llms.txt`, `/api/repos` (every tracked repo as `{slug, repo}`, open to any origin so Cilytics can suggest repos to scan).

`GET /api/v1/stars?repo=<GitHub repo URL>` answers `{"stars": <whole number>}`, the latest snapshot of a tracked GitHub repo, `404 {"error"}` when Ranker does not track it (website-only products never match), and `400 {"error"}` when `repo` is not a GitHub repo URL. Open to any origin, cached five minutes; Voto reads it once per launch day.

`GET /api/v1/seed?limit=<1-50, default 20>&cursor=<c>` answers `{"items":[{"name","tagline","website_url","logo_url","category"}],"next_cursor":<string or null>}`: the website-only products (`site/<host>`), ordered by slug. Pass `next_cursor` back as `cursor` for the next page; it is `null` on the last page. `tagline` and `category` (the first topic) are `null` when Ranker has none, and `logo_url` is always `null` (Ranker stores no logo). A bad `limit` or `cursor` is `400 {"error"}`. Open to any origin, cached five minutes; Voto imports these as unclaimed listings.

`GET /api/trending` uses `daily` when `period` (or the legacy `type`) is missing, answers `400 {"error":"period must be daily, weekly, monthly or yearly"}` for an unknown value, and repeats the `period` it ranked by on every row.
