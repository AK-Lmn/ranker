#!/usr/bin/env node
// North star: how far the star counts Flisk Ranker shows are from GitHub's live count.
//   node bench/north-star.mjs            prints {"value", "baseline", ...} as JSON (GITHUB_TOKEN is optional, only for the rate limit)
//   node bench/north-star.mjs --write    also writes bench/north-star.json
// Sample: the 25 repos on Trendshift's front page right now (public, the same list Ranker seeds from).
// value    = mean absolute error, in percent of GitHub's live stars, of the stars ranker.flisk.si shows (all four /api/trending lists)
// baseline = the same error for the stars Trendshift shows for the same repos, read at the same moment
// Only repos both sites show are counted. Lower is better. No login, no secrets, no dependencies.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RANKER = process.env.RANKER || 'https://ranker.flisk.si';
const gh = { 'user-agent': 'flisk-ranker-bench', accept: 'application/vnd.github+json', ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) };

async function trendshift() {
  const html = await (await fetch('https://trendshift.io/')).text();
  const out = new Map();
  for (const m of html.matchAll(/\\?"full_name\\?":\\?"([^"\\]+)\\?"[\s\S]{0,2500}?\\?"repository_stars\\?":(\d+)/g)) out.set(m[1].toLowerCase(), { repo: m[1], stars: Number(m[2]) });
  return out;
}
async function ranker() {
  const out = new Map();
  for (const p of ['daily', 'weekly', 'monthly', 'yearly']) {
    const list = await (await fetch(`${RANKER}/api/trending?period=${p}`)).json();
    for (const x of list) out.set(x.repo.toLowerCase(), x.stars);
  }
  return out;
}

const ts = await trendshift();
if (ts.size < 10) throw new Error(`Trendshift gave ${ts.size} repos, expected about 25`);
const rk = await ranker();
const rows = [];
for (const [key, t] of ts) {
  if (!rk.has(key)) continue;
  const r = await fetch(`https://api.github.com/repos/${t.repo}`, { headers: gh });
  if (!r.ok) throw new Error(`GitHub ${r.status} for ${t.repo}${r.status === 403 ? ' (rate limit: set GITHUB_TOKEN)' : ''}`);
  const live = (await r.json()).stargazers_count;
  rows.push({ repo: t.repo, live, ranker: rk.get(key), trendshift: t.stars });
}
if (rows.length < 5) throw new Error(`only ${rows.length} repos are on both sites`);
const mae = (k) => rows.reduce((s, x) => s + Math.abs(x[k] - x.live) / x.live, 0) / rows.length * 100;
const round = (n) => Math.round(n * 1000) / 1000;
const result = { value: round(mae('ranker')), baseline: round(mae('trendshift')), unit: '% mean error vs GitHub live stars', sample: ts.size, compared: rows.length, measuredAt: new Date().toISOString(), run: 'local', rows };
console.log(JSON.stringify(result, null, 2));
if (process.argv.includes('--write')) writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'north-star.json'), JSON.stringify(result, null, 2) + '\n');
