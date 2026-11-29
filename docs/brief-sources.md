# Where the brief numbers come from

Read on 2026-11-29 with the flisk-analytics `site_stats` tool, site `ranker.flisk.si`, range `30d`:

| Field | Value |
| --- | --- |
| visitors | 51 |
| visits | 82 |
| pageviews | 248 |
| viewsPerVisit | 3.02 |
| bounceRate | 50 |
| channels (visitors) | Direct 46, Referral 4, Organic Search 4, Social 2 |

How the six numbers in `brief.json` are derived:

- who: `visitors` = 51.
- why: `viewsPerVisit` = 3.02.
- where: visitors who did not arrive Direct = 4 + 4 + 2 = 10.
- when: `visits` / `visitors` = 82 / 51 = 1.61.
- what: the north star, `bench/north-star.json`.
- how: `bun test` at commit 1c34f00 ran 105 tests, 0 failed; CI run: https://github.com/flisk-sh/ranker/actions/runs/46306745299
