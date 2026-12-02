// Flisk Ranker Worker: routes plus the hourly snapshot job.
import { parseRepo, repoFromPath, resolveLink, slugOf, fetchRepo, hasBadge, fetchFacts, isSite, siteOf, fetchSite, hasSiteBadge } from './github.js';
import { trending, earned, withoutAwesome, PERIODS, dayOf } from './score.js';
import { lookup, lookupRow } from './lookup.js';
import { badgeSvg } from './badge.js';
import * as page from './page.js';
import { authRoute, userOf } from './auth.js';
import { fetchTrendshift } from './trendshift.js';
import { refreshMentions, pulse, phrasesOf } from './mentions.js';
import { withSecurityHeaders } from './security-headers.js';
import { OG_PNG } from './og.js';
import { appleTouchIcon } from './apple-touch-icon.js';

const mk = (s, status, who, lang = 'en') => new Response(s.replace('<!--USER-->', page.userBox(who, lang)), { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, max-age=0' } });
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const svg = (s) => new Response(s, { headers: { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'public, max-age=300' } });

async function cachedResponse(request, body, contentType, cacheControl) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body));
  const etag = '"' + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('') + '"';
  const headers = { 'content-type': contentType, 'cache-control': cacheControl, etag };
  const candidates = request.headers.get('if-none-match')?.split(',') ?? [];
  const matches = candidates.some((candidate) => {
    const tag = candidate.trim();
    return tag === '*' || tag.replace(/^W\//, '') === etag;
  });
  if (matches && (request.method === 'GET' || request.method === 'HEAD')) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === 'HEAD' ? null : body, { headers });
}

// The catalog only changes hourly (snapshot job) or on a submit. Reading it from its four tables costs about 12k rows
// (products, 400 days of snapshots, mentions, facts), and colos x hours x isolates did that hundreds of times a day:
// 4.96M of the 5M free D1 rows on 2026-11-28. So the built catalog is stored in D1 itself, in the `catalog` table,
// as a few large rows, and rebuilt at most once an hour (15 minutes after a submit or verify), by one isolate at a time.
// Each isolate keeps a copy for ten minutes, and so does the colo's shared Cache API.
const memo = new WeakMap();
const TTL = 10 * 60000;
const BUILD_TTL = 60 * 60000;
const DIRTY_AGE = 15 * 60000;
const PART = 400000; // characters per catalog row; a D1 row holds 2 MB at most
// Tests and local runs have no `caches`, and then only the isolate copy is used.
const SHARED = 'https://ranker.flisk.si/__catalog';
const shared = () => (typeof caches !== 'undefined' ? caches.default : null);
export const dropLoadCache = async (env) => {
  memo.delete(env.DB);
  shared()?.delete(SHARED).catch(() => {});
  try { await env.DB.prepare('UPDATE catalog SET dirty = 1 WHERE part = 0').run(); } catch {}
};
async function load(env, today, now = Date.now()) {
  const hit = memo.get(env.DB);
  if (hit && hit.today === today && now - hit.t < TTL) return hit.v;
  const cache = shared();
  const edge = cache && await cache.match(SHARED).then((r) => r && r.json()).catch(() => null);
  if (edge && edge.today === today) { memo.set(env.DB, { t: now, today, v: edge.v }); return edge.v; }
  const v = await stored(env, today, now);
  memo.set(env.DB, { t: now, today, v });
  if (cache) cache.put(SHARED, new Response(JSON.stringify({ today, v }), { headers: { 'cache-control': 'public, max-age=' + TTL / 1000 } })).catch(() => {});
  return v;
}
// The stored catalog when it is fresh enough, else a new build. Only the isolate that wins the `at` swap rebuilds; the rest use the old copy.
export async function stored(env, today, now = Date.now()) {
  let rows;
  try { rows = (await env.DB.prepare('SELECT part, day, at, dirty, data FROM catalog ORDER BY part').all()).results || []; }
  catch { return loadFresh(env, today); } // the catalog table is not created yet
  let s = null;
  if (rows.length) try { s = { ...rows[0], c: JSON.parse(rows.map((r) => r.data).join('')) }; } catch {}
  const age = s ? now - s.at : Infinity;
  if (s && s.day === today && age < BUILD_TTL && !(s.dirty && age >= DIRTY_AGE)) return s.c.v;
  if (s && !(await env.DB.prepare('UPDATE catalog SET at = ? WHERE part = 0 AND at = ?').bind(now, s.at).run()).meta?.changes) return s.c.v;
  const c = await build(env, today, s?.c);
  const text = JSON.stringify(c), parts = [];
  for (let i = 0; i < text.length; i += PART) parts.push(text.slice(i, i + PART));
  const put = env.DB.prepare('INSERT INTO catalog (part, day, at, dirty, data) VALUES (?,?,?,0,?)');
  await env.DB.batch([env.DB.prepare('DELETE FROM catalog'), ...parts.map((d, i) => put.bind(i, today, now, d))]).catch(() => {});
  return c.v;
}
// Snapshots of past days do not change, so a rebuild keeps the last build's copy and reads only the last three days again
// (today's rows change every hour, and the ingest writes a new product's baseline for yesterday).
// Once a week, or with no usable copy, all 400 days are read, which also picks up backfills.
async function build(env, today, prev) {
  const ago = (n) => dayOf(Date.parse(today + 'T00:00:00Z') - n * 864e5);
  const from = ago(400), keep = !!prev?.v && prev.base > ago(7), since = keep ? ago(2) : from;
  const v = await loadFresh(env, today, since);
  if (keep) v.snaps = [...prev.v.snaps.filter((x) => x.day >= from && x.day < since), ...v.snaps];
  return { base: keep ? prev.base : today, v };
}
async function loadFresh(env, today, since = dayOf(Date.parse(today + 'T00:00:00Z') - 400 * 864e5)) {
  const products = (await env.DB.prepare('SELECT * FROM products').all()).results || [];
  const snaps = (await env.DB.prepare('SELECT slug, day, stars, forks FROM snapshots WHERE day >= ?').bind(since).all()).results || [];
  const mentions = (await env.DB.prepare('SELECT m.url, m.slug, m.source, m.text, m.author, m.at FROM mentions m WHERE m.at > ? ORDER BY m.at DESC LIMIT 300').bind(Date.now() - 30 * 864e5).all()).results || [];
  const facts = Object.fromEntries(((await env.DB.prepare('SELECT slug, json FROM facts').all()).results || []).map((r) => { try { return [r.slug, JSON.parse(r.json)]; } catch { return [r.slug, null]; } }));
  return { products, snaps, mentions, facts };
}
// A product listed or verified after the catalog was built: read its own rows by primary key.
// `all` also re-reads a listed product that is not verified yet, so a page shows the badge check as soon as it passes.
async function withProduct(env, d, slug, all) {
  const have = d.products.find((x) => x.slug === slug);
  if (have && (!all || have.verified)) return d;
  const p = await env.DB.prepare('SELECT * FROM products WHERE slug = ?').bind(slug).first();
  if (!p) return d;
  if (have) return { ...d, products: d.products.map((x) => (x.slug === slug ? p : x)) };
  const snaps = (await env.DB.prepare('SELECT slug, day, stars, forks FROM snapshots WHERE slug = ?').bind(slug).all()).results || [];
  return { ...d, products: [...d.products, p], snaps: [...d.snaps, ...snaps] };
}
const ranked = (d, period, today) => trending(d.products, d.snaps, period, today);

// Yesterday's rank and the rank among products that share this one's first topic, this month.
async function rankExtras(d, p, today, ranks) {
  const y = dayOf(Date.parse(today + 'T00:00:00Z') - 864e5);
  const prev = trending(d.products, d.snaps.filter((s) => s.day <= y), 'daily', y).find((r) => r.slug === p.slug)?.rank;
  const topic = String(p.topics || '').split(',').filter(Boolean)[0];
  let cat;
  if (topic) {
    const mates = ranked(d, 'monthly', today).filter((r) => String(r.topics || '').split(',').includes(topic));
    const i = mates.findIndex((r) => r.slug === p.slug);
    if (i >= 0 && mates.length > 1) cat = { topic, rank: i + 1, of: mates.length };
  }
  return { ...ranks, prev, cat };
}

async function summary(env, slug, rank) {
  const p = await env.DB.prepare('SELECT * FROM products WHERE slug = ?').bind(slug).first();
  const sn = await env.DB.prepare('SELECT stars FROM snapshots WHERE slug = ? ORDER BY day DESC LIMIT 1').bind(slug).first();
  const terms = [...new Set([p.name, ...phrasesOf(p)].map((x) => String(x || '').toLowerCase()).filter(Boolean))];
  return { slug, url: `/${p.repo}`, product: { name: p.name, tagline: p.tagline, license: p.license, language: p.language, topics: p.topics, repo: p.repo, homepage: p.homepage, stars: sn?.stars || 0, verified: !!p.verified }, terms };
}

async function submitProduct(req, env, deps) {
  const body = await req.json().catch(() => ({}));
  let repo = await resolveLink(body.url, { fetch: deps.fetch });
  // No GitHub repo behind the link: a plain website is listed as a website-only product.
  const host = repo ? '' : siteOf(body.url);
  if (!repo && !host) return json({ error: 'No GitHub repo or website found at that link. Paste a GitHub, npm, PyPI or website link.' }, 400);
  if (host) repo = `site/${host}`;
  let slug = slugOf(repo);
  const old = await env.DB.prepare('SELECT slug FROM products WHERE slug = ?').bind(slug).first();
  if (old) return json(await summary(env, slug));
  const today = dayOf(deps.now());
  const cap = Number(env.SUBMITS_PER_DAY || 100);
  const used = (await env.DB.prepare('SELECT n FROM days WHERE day = ?').bind(today).first())?.n || 0;
  if (used >= cap) return json({ error: 'Many people submitted today. Try again tomorrow.' }, 429);
  let r = host ? await fetchSite(host, { fetch: deps.fetch }) : await fetchRepo(repo, { fetch: deps.fetch, env });
  // A website that only links to someone else's missing repo is still a website product.
  const fallback = !host && r.error && !parseRepo(body.url) ? siteOf(body.url) : '';
  if (fallback) { repo = `site/${fallback}`; slug = slugOf(repo); r = await fetchSite(fallback, { fetch: deps.fetch }); }
  if (r.error) return json({ error: r.error }, 422);
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO products (slug, repo, name, tagline, homepage, license, language, topics, verified, created) VALUES (?,?,?,?,?,?,?,?,0,?)').bind(slug, r.repo, r.name, r.tagline, r.homepage, r.license, r.language, r.topics, deps.now()),
    env.DB.prepare('INSERT OR REPLACE INTO snapshots (slug, day, stars, forks) VALUES (?,?,?,?)').bind(slug, today, r.stars, r.forks),
    env.DB.prepare('INSERT INTO days (day, n) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET n = n + 1').bind(today),
  ]);
  await dropLoadCache(env);
  return json(await summary(env, slug));
}

// Public, key-free reads for other Flisk apps (Voto reads both on its tick). Any origin, five minutes at the edge.
const open = (o, status = 200) => {
  const r = json(o, status);
  r.headers.set('access-control-allow-origin', '*');
  r.headers.set('cache-control', 'public, max-age=300');
  return r;
};

// GET /api/v1/stars?repo=<GitHub repo URL> -> {stars}: the latest snapshot of a tracked GitHub repo, 404 when Ranker has none.
// Two primary-key reads: the product by slug, then its newest snapshot. Website-only products ("site/...") never match.
async function starsOf(env, input) {
  const repo = parseRepo(input);
  if (!repo) return open({ error: 'repo must be a GitHub repo URL, like https://github.com/owner/name' }, 400);
  const p = isSite(repo) ? null : await env.DB.prepare('SELECT p.repo, (SELECT stars FROM snapshots s WHERE s.slug = p.slug ORDER BY s.day DESC LIMIT 1) AS stars FROM products p WHERE p.slug = ?').bind(slugOf(repo)).first();
  if (!p || isSite(p.repo) || p.repo.toLowerCase() !== repo.toLowerCase() || !Number.isInteger(p.stars)) return open({ error: 'Ranker does not track that repo.' }, 404);
  return open({ stars: p.stars });
}

// GET /api/v1/seed?limit=<1-50, default 20>&cursor=<c> -> {items, next_cursor}: website-only products ("site/<host>"), by slug.
// Their slugs all start "site-", so one primary-key range read of limit + 1 rows serves a page; the cursor is the last slug sent.
// Ranker stores no logo, so logo_url is always null; category is the product's first topic, when it has one.
async function seedPage(env, sp) {
  const raw = sp.get('limit'), limit = raw === null ? 20 : /^\d{1,2}$/.test(raw) ? Number(raw) : 0;
  if (limit < 1 || limit > 50) return open({ error: 'limit must be a whole number from 1 to 50' }, 400);
  const cursor = sp.get('cursor') || 'site-';
  if (!/^site-[a-z0-9-]{0,200}$/.test(cursor)) return open({ error: 'cursor must be a next_cursor value this endpoint gave' }, 400);
  const rows = (await env.DB.prepare("SELECT slug, repo, name, tagline, homepage, topics FROM products WHERE slug > ? AND slug < 'site.' AND repo LIKE 'site/%' ORDER BY slug LIMIT ?").bind(cursor, limit + 1).all()).results || [];
  const page = rows.slice(0, limit);
  return open({
    items: page.map((p) => ({
      name: p.name,
      tagline: p.tagline || null,
      website_url: p.homepage || `https://${p.repo.slice(5)}/`,
      logo_url: null,
      category: String(p.topics || '').split(',').filter(Boolean)[0] || null,
    })),
    next_cursor: rows.length > limit ? page[page.length - 1].slug : null,
  });
}

export async function handle(req, env, deps = {}) {
  deps = { fetch: deps.fetch || fetch, now: deps.now || Date.now };
  const u = new URL(req.url), origin = u.origin, today = dayOf(deps.now());
  // French lives under /fr/: only the pages that are translated (home and submit) answer there, as the same handler with lang = 'fr'.
  // Any other /fr/<x> is left alone, because it may be a GitHub owner called "fr".
  const frm = /^\/fr(\/|\/submit)?$/.exec(u.pathname), lang = frm ? 'fr' : 'en';
  const path = frm ? (frm[1] === '/submit' ? '/submit' : '/') : u.pathname;
  const asked = (u.searchParams.has('period') ? u.searchParams.get('period') : u.searchParams.get('type'))?.toLowerCase() ?? null;
  const known = asked !== null && Object.hasOwn(PERIODS, asked);
  const period = known ? asked : 'daily';

  const a = await authRoute(req, env, deps.now());
  if (a) return a;
  const who = await userOf(req, env);
  const html = (s, status = 200) => mk(s, status, who, lang);
  if (path === '/api/repos') {
    const results = (await load(env, today, deps.now())).products.map(({ slug, repo }) => ({ slug, repo }));
    // Public list of the repos Ranker tracks; Cilytics reads it from the browser to suggest what to scan.
    const r = json(results);
    r.headers.set('access-control-allow-origin', '*');
    r.headers.set('cache-control', 'public, max-age=300');
    return r;
  }
  if (path === '/api/v1/stars') return starsOf(env, u.searchParams.get('repo'));
  if (path === '/api/v1/seed') return seedPage(env, u.searchParams);
  if (req.method === 'POST' && path === '/api/ingest') {
    const key = env.INGEST_KEY;
    if (!key || req.headers.get('authorization') !== `Bearer ${key}`) return json({ error: 'No.' }, 401);
    const body = await req.json().catch(() => ({}));
    const rows = (Array.isArray(body.rows) ? body.rows : []).filter((r) => r && typeof r.slug === 'string' && Number.isFinite(r.stars)).slice(0, 500);
    // The first snapshot ever taken of a product is also its baseline for the day before, so gains show as soon as the next snapshot lands.
    const st = env.DB.prepare('INSERT OR REPLACE INTO snapshots (slug, day, stars, forks) VALUES (?,?,?,?)');
    const base = env.DB.prepare('INSERT INTO snapshots (slug, day, stars, forks) SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (SELECT 1 FROM snapshots WHERE slug = ?1 AND day < ?5)');
    // Hourly points go to Analytics Engine, only for products whose count changed (250 points per request at most).
    if (env.STARS) {
      const pts = rows.slice(0, 200), was = {};
      for (let i = 0; i < pts.length; i += 90) {
        const part = pts.slice(i, i + 90);
        for (const o of (await env.DB.prepare(`SELECT slug, stars FROM snapshots WHERE day = ? AND slug IN (${part.map(() => '?').join(',')})`).bind(today, ...part.map((r) => r.slug)).all()).results || []) was[o.slug] = o.stars;
      }
      for (const r of pts) if (was[r.slug] !== (r.stars | 0)) env.STARS.writeDataPoint({ indexes: [r.slug], blobs: [r.slug], doubles: [r.stars | 0, r.forks | 0] });
    }
    const yday = dayOf(deps.now() - 864e5);
    for (let i = 0; i < rows.length; i += 45) await env.DB.batch(rows.slice(i, i + 45).flatMap((r) => [base.bind(r.slug, yday, r.stars | 0, r.forks | 0, today), st.bind(r.slug, today, r.stars | 0, r.forks | 0)]));
    return json({ saved: rows.length, day: today });
  }
  if (req.method === 'POST' && path === '/api/ingest-facts') {
    const key = env.INGEST_KEY;
    if (!key || req.headers.get('authorization') !== `Bearer ${key}`) return json({ error: 'No.' }, 401);
    const body = await req.json().catch(() => ({}));
    const rows = (Array.isArray(body.rows) ? body.rows : []).filter((r) => r && typeof r.slug === 'string' && r.facts && typeof r.facts === 'object').slice(0, 200);
    const now = deps.now();
    for (let i = 0; i < rows.length; i += 45) {
      const old = (await env.DB.prepare(`SELECT slug, json FROM facts WHERE slug IN (${rows.slice(i, i + 45).map(() => '?').join(',')})`).bind(...rows.slice(i, i + 45).map((r) => r.slug)).all()).results || [];
      const prev = Object.fromEntries(old.map((o) => [o.slug, (() => { try { return JSON.parse(o.json); } catch { return {}; } })()]));
      const st = env.DB.prepare('INSERT OR REPLACE INTO facts (slug, json, at) VALUES (?,?,?)');
      await env.DB.batch(rows.slice(i, i + 45).map((r) => st.bind(r.slug, JSON.stringify({ ...prev[r.slug], ...r.facts }), now)));
    }
    return json({ saved: rows.length });
  }
  if (path === '/api/lookup') {
    // Public product lookup for agents: "kiro amazon install" finds Kiro. Reads the same catalog as /api/search.
    const q = u.searchParams.get('q') || '';
    const d = await load(env, today, deps.now());
    const matches = lookup(q, withoutAwesome(ranked(d, 'daily', today))).map(lookupRow);
    const r = json({ q, matches });
    r.headers.set('access-control-allow-origin', '*');
    r.headers.set('cache-control', 'public, max-age=300');
    return r;
  }
  if (path === '/api/search') {
    const sp = u.searchParams, qs = (sp.get('q') || '').trim().toLowerCase().slice(0, 60);
    const lang = sp.get('lang') || '', min = Number(sp.get('min')) || 0, cat = sp.get('cat') || '';
    const ver = sp.get('v') === '1', rising = sp.get('g') === '1';
    if (qs.length < 2 && !lang && !min && !cat && !ver && !rising) return json({ n: 0, total: 0, html: '' });
    const d = await load(env, today, deps.now());
    const all = withoutAwesome(ranked(d, period, today));
    // The page only renders the top 100 rows; filters and search look at the whole catalog here.
    const hit = all.filter((r) => (qs.length < 2 || [r.name, r.repo, r.tagline, r.slug].some((x) => String(x || '').toLowerCase().includes(qs)))
      && (!lang || r.language === lang) && (!min || r.stars >= min) && (!ver || r.verified) && (!rising || r.gain > 0)
      && (!cat || String(r.topics || '').split(',').includes(cat)));
    return json({ n: hit.length, total: all.length, html: hit.slice(0, 30).map((r) => page.rowHtml(r, d.snaps, d.mentions, period)).join('') });
  }
  const hm = /^\/api\/hourly\/([\w-]+)$/.exec(path);
  if (hm) {
    if (!env.CF_ACCOUNT_ID || !env.CF_API_TOKEN) return json({ error: 'Hourly history is not switched on yet.' }, 503);
    const sql = `SELECT intDiv(toUInt32(timestamp), 3600) * 3600 AS t, max(double1) AS stars FROM ranker_stars WHERE index1 = '${hm[1].replace(/[^\w-]/g, '')}' AND timestamp > NOW() - INTERVAL '7' DAY GROUP BY t ORDER BY t FORMAT JSON`;
    const f = deps.fetch, r = await f(`https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/analytics_engine/sql`, { method: 'POST', headers: { authorization: `Bearer ${env.CF_API_TOKEN}` }, body: sql }).catch(() => null);
    return json(r?.ok ? ((await r.json()).data || []) : { error: 'Hourly history did not answer.' }, r?.ok ? 200 : 502);
  }
  if (path === '/health') return json({ ok: true });
  if (path === '/robots.txt') return new Response('User-agent: *\nAllow: /\n', { headers: { 'content-type': 'text/plain', 'cache-control': 'public, max-age=86400' } });
  if (path === '/icon.svg') return svg(page.ICON);
  if (path === '/og.png') return new Response(OG_PNG, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=31536000, immutable' } });
  if (path === '/apple-touch-icon.png') return new Response(appleTouchIcon, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=31536000, immutable' } });
  if (path === '/favicon.ico') return new Response(null, { status: 308, headers: { location: '/icon.svg', 'cache-control': 'public, max-age=86400' } });
  if (path === '/llms.txt') return new Response('# Flisk Ranker\nProducts ranked by stars gained on GitHub, with live README badges.\n- /badge/<slug>.svg?period=daily|weekly|monthly|yearly&size=large|small\n- /api/trending?period=daily\n', { headers: { 'content-type': 'text/plain' } });

  if (req.method === 'POST' && path === '/api/submit') return submitProduct(req, env, deps);

  let m = /^\/api\/verify\/([a-z0-9-]+)$/.exec(path);
  if (req.method === 'POST' && m) {
    const p = await env.DB.prepare('SELECT slug, repo, homepage FROM products WHERE slug = ?').bind(m[1]).first();
    if (!p) return json({ error: 'Not listed.' }, 404);
    const ok = isSite(p.repo) ? await hasSiteBadge(p.homepage, p.slug, { fetch: deps.fetch, origin }) : await hasBadge(p.repo, p.slug, { fetch: deps.fetch, origin });
    if (ok) { await env.DB.prepare('UPDATE products SET verified = 1 WHERE slug = ?').bind(p.slug).run(); await dropLoadCache(env); }
    return json({ verified: ok });
  }

  if (path === '/api/trending') {
    if (asked !== null && !known) return json({ error: 'period must be daily, weekly, monthly or yearly' }, 400);
    const d = await load(env, today, deps.now());
    const rows = (u.searchParams.get('awesome') === '1' ? ranked(d, period, today) : withoutAwesome(ranked(d, period, today))).slice(0, 100);
    const body = JSON.stringify(rows.map(({ slug, name, repo, stars, gain, rank, verified }) => ({ rank, slug, name, repo, stars, gain, verified: !!verified, period })));
    return cachedResponse(req, body, 'application/json; charset=utf-8', 'public, max-age=300, stale-while-revalidate=600');
  }

  m = /^\/badge\/([a-z0-9-]+)\.svg$/.exec(path);
  if (m) {
    const size = u.searchParams.get('size') === 'small' ? 'small' : 'large';
    if (m[1] === 'sample') return svg(page.sampleBadge(size));
    let d = await load(env, today, deps.now());
    if (!d.products.some((x) => x.slug === m[1])) d = await withProduct(env, d, m[1]);
    const row = ranked(d, period, today).find((r) => r.slug === m[1]);
    if (!row) return svg(badgeSvg({ size, label: 'Not listed yet' }));
    if (u.searchParams.get('scope') === 'language' && row.language) {
      const peers = ranked(d, period, today).filter((r) => r.language === row.language);
      return svg(badgeSvg({ rank: peers.findIndex((r) => r.slug === row.slug) + 1, stars: row.stars, period, size, lang: row.language, day: today }));
    }
    return svg(badgeSvg({ rank: row.rank, stars: row.stars, period, size, day: today }));
  }

  // Old /p/<slug> links (badges already in READMEs) move to the GitHub-style /<owner>/<repo>.
  m = /^\/p\/([a-z0-9-]+)$/.exec(path);
  if (m) {
    const p = await env.DB.prepare('SELECT repo FROM products WHERE slug = ?').bind(m[1]).first();
    if (p?.repo) return new Response(null, { status: 301, headers: { location: '/' + p.repo, 'cache-control': 'public, max-age=86400' } });
  }
  // Prefix route (like citable.flisk.si/<address>): any GitHub address after the host opens that repo's page.
  // Listed -> 301 to its page; not listed -> the submit page with the link filled in (never auto-submits).
  const asked_repo = req.method === 'GET' || req.method === 'HEAD' ? repoFromPath(path) : '';
  if (asked_repo && !/^\/(compare|live|submit|badges)$/.test(path)) {
    const d = await withProduct(env, await load(env, today, deps.now()), slugOf(asked_repo), true);
    const have = d.products.find((x) => String(x.repo || '').toLowerCase() === asked_repo.toLowerCase());
    if (!have) return new Response(null, { status: 302, headers: { location: '/submit?url=' + encodeURIComponent('https://github.com/' + asked_repo), 'cache-control': 'no-store' } });
    if (path.toLowerCase() !== ('/' + have.repo).toLowerCase()) return new Response(null, { status: 301, headers: { location: '/' + have.repo, 'cache-control': 'public, max-age=86400' } });
  }
  m = /^\/p\/([a-z0-9-]+)$/.exec(path) || (!/^\/(api|badge|p)\//.test(path) && /^\/([\w.-]+\/[\w.-]+)$/.exec(path));
  if (m && !/^\/(compare|live|submit|badges)$/.test(path)) {
    let d = await load(env, today, deps.now());
    const want = m[1].toLowerCase(), is = (x) => x.slug === want || String(x.repo || '').toLowerCase() === want;
    d = await withProduct(env, d, d.products.find(is)?.slug || slugOf(want), true);
    const p = d.products.find(is);
    if (!p) return html(page.shell('Not found', '<h1>Not listed.</h1><p class="sub"><a href="/submit" style="text-decoration:underline">Submit it</a>.</p>'), 404);
    return html(page.product(p, ranked(d, 'daily', today).find((r) => r.slug === p.slug), origin, d.snaps, ranked(d, 'daily', today), await rankExtras(d, p, today, Object.fromEntries(Object.keys(PERIODS).map((k) => [k, ranked(d, k, today).find((r) => r.slug === p.slug)?.rank]))), d.mentions.filter((m) => m.slug === p.slug), d.facts[p.slug], earned(p, d.products, d.snaps, today)));
  }

  if (path === '/compare') {
    const d = await load(env, today, deps.now()), all = ranked(d, 'daily', today);
    const want = (u.searchParams.get('p') || '').split(',').filter(Boolean).slice(0, 4);
    return html(page.compare(want.map((s) => all.find((r) => r.slug === s)).filter(Boolean), d.snaps, all, d.facts, d.mentions));
  }
  if (path === '/api/mentions') {
    const n = Math.min(60, Math.max(1, Number(u.searchParams.get('limit')) || 10));
    const ms = (await env.DB.prepare('SELECT url, slug, source, text, author, at FROM mentions ORDER BY at DESC LIMIT ?').bind(n).all()).results || [];
    const sl = [...new Set(ms.map((x) => x.slug))];
    const ps = sl.length ? (await env.DB.prepare('SELECT * FROM products WHERE slug IN (' + sl.map(() => '?').join(',') + ')').bind(...sl).all()).results || [] : [];
    return json({ items: page.mentionItems(ms, ps) });
  }
  if (path === '/live') return (async () => { const d = await load(env, today, deps.now()); return html(page.live(ranked(d, 'daily', today), d.mentions)); })();
  if (path === '/submit') return html(page.submit(who, u.searchParams.get('url') || '', lang));
  if (path === '/badges') { const d = await load(env, today, deps.now()); return html(page.badges(ranked(d, 'daily', today), origin)); }
  if (path === '/') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    }
    const d = await load(env, today, deps.now());
    const includeAwesome = u.searchParams.get('awesome') === '1';
    const rows = ranked(d, period, today);
    const response = html(page.home(includeAwesome ? rows : withoutAwesome(rows), period, d.snaps, d.mentions, includeAwesome, lang));
    if (req.headers.has('cookie')) {
      response.headers.set('cache-control', 'private, no-store');
      response.headers.append('vary', 'Cookie');
      return req.method === 'HEAD' ? new Response(null, response) : response;
    }
    const cached = await cachedResponse(req, await response.text(), 'text/html; charset=utf-8', 'public, max-age=300');
    cached.headers.append('vary', 'Cookie');
    return cached;
  }
  return new Response(
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Not found | Ranker</title></head><body><main><h1>Not found.</h1><p><a href="/">Back to Ranker</a></p></main></body></html>',
    { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, max-age=0' } },
  );
}

// Hourly: at most 40 products a run (the free plan allows 50 outside calls), the ones without today's snapshot first.
export async function snapshot(env, deps = {}) {
  deps = { fetch: deps.fetch || fetch, now: deps.now || Date.now };
  const today = dayOf(deps.now());
  const todo = (await env.DB.prepare('SELECT p.slug, p.repo, p.verified FROM products p WHERE NOT EXISTS (SELECT 1 FROM snapshots s WHERE s.slug = p.slug AND s.day = ?) LIMIT 28').bind(today).all()).results || [];
  let done = 0;
  for (const p of todo) {
    if (isSite(p.repo)) { await env.DB.prepare('INSERT OR REPLACE INTO snapshots (slug, day, stars, forks) VALUES (?,?,0,0)').bind(p.slug, today).run(); continue; }
    const r = await fetchRepo(p.repo, { fetch: deps.fetch, env });
    if (r.error) continue;
    await env.DB.prepare('INSERT OR REPLACE INTO snapshots (slug, day, stars, forks) VALUES (?,?,?,?)').bind(p.slug, today, r.stars, r.forks).run();
    done++;
  }
  return done;
}

// Activity facts for the two products checked longest ago (4 outside calls each).
export async function refreshFacts(env, deps = {}, max = 2) {
  const f = deps.fetch || fetch, now = (deps.now || Date.now)();
  const rows = (await env.DB.prepare('SELECT p.slug, p.repo, x.at, x.json FROM products p LEFT JOIN facts x ON x.slug = p.slug WHERE p.repo NOT LIKE \'site/%\' ORDER BY (CASE WHEN x.json LIKE \'%"trendshift"%\' THEN 1 ELSE 0 END), COALESCE(x.at, 0) ASC LIMIT ?').bind(max).all()).results || [];
  let n = 0;
  for (const p of rows) {
    if (p.at && now - p.at < 6 * 36e5 && String(p.json).includes('"trendshift"')) continue;
    const j = await fetchFacts(p.repo, { fetch: f, env, now });
    j.trendshift = await fetchTrendshift(p.repo, { fetch: f }).catch(() => null);
    await env.DB.prepare('INSERT OR REPLACE INTO facts (slug, json, at) VALUES (?,?,?)').bind(p.slug, JSON.stringify(j), now).run();
    n++;
  }
  return n;
}

// The free plan has no spare cron triggers, so the first visit each hour runs the snapshot job.
export async function tick(env, deps = {}) {
  const hour = new Date((deps.now || Date.now)()).toISOString().slice(0, 13);
  const r = await env.DB.prepare('INSERT OR IGNORE INTO days (day, n) VALUES (?, 1)').bind('run-' + hour).run();
  if (!r.meta?.changes) return 0;
  const n = await snapshot(env, deps);
  await refreshMentions(env, deps, 6).catch(() => 0);
  await refreshFacts(env, deps).catch(() => 0);
  return n;
}

export default {
  fetch: async (req, env, ctx) => { ctx?.waitUntil?.(tick(env).catch(() => 0)); if (new URL(req.url).pathname === '/api/mentions') ctx?.waitUntil?.(pulse(env).catch(() => 0)); return withSecurityHeaders(await handle(req, env)); },
  scheduled: (_e, env, ctx) => ctx.waitUntil(snapshot(env)),
};
