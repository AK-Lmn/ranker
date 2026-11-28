// D1's free plan allows 5M rows read a day for the whole account. These tests pin the shape of the queries that run
// on every request, every poll or every hour, so a full table scan there fails here instead of in production.
import { test, expect } from 'bun:test';
import { handle, stored } from '../src/index.js';
import { refreshMentions, pulse } from '../src/mentions.js';
import { fakeD1 } from './fake-d1.js';
import { fakeGithub } from './fixtures.js';

const NOW = Date.UTC(2026, 10, 16, 12), TODAY = '2026-11-16';

// Every SELECT the code sends, with SQLite's plan for it.
function spy(db) {
  const seen = [];
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => { seen.push(sql); return prepare(sql); };
  const plans = () => seen.filter((s) => /^\s*SELECT/i.test(s)).map((sql) => ({ sql, plan: db.raw.query('EXPLAIN QUERY PLAN ' + sql).all().map((r) => r.detail) }));
  return { seen, plans, reset: () => { seen.length = 0; } };
}
// A plain "SCAN <table>" reads every row of it; a temp B-tree sorts all of them first.
// The catalog table is read whole on purpose: it is a handful of large rows.
const scans = (plans) => plans.filter((p) => p.plan.some((d) => (/^SCAN \w+$/.test(d) && d !== 'SCAN catalog') || /TEMP B-TREE/.test(d)));

function seed(db, n = 30) {
  for (let i = 0; i < n; i++) {
    db.raw.run('INSERT INTO products (slug, repo, name, created, mentioned) VALUES (?,?,?,1,?)', [`p${i}`, `o/p${i}`, `p${i}`, i]);
    for (let k = 0; k < 20; k++) db.raw.run('INSERT INTO snapshots (slug, day, stars) VALUES (?,?,?)', [`p${i}`, new Date(NOW - k * 864e5).toISOString().slice(0, 10), 100 - k]);
  }
}

test('refreshMentions takes the due products from the products_mentioned index', async () => {
  const db = fakeD1(); seed(db);
  const s = spy(db);
  const fetch = async () => Response.json({ hits: [], posts: [] });
  await refreshMentions({ DB: db }, { fetch, now: () => NOW }, 3);
  const due = s.plans().find((p) => /FROM products/.test(p.sql));
  expect(due.plan.join(' ')).toContain('products_mentioned');
  expect(scans(s.plans())).toEqual([]);
  // The three checked longest ago went first, and are now the newest.
  expect(db.raw.query('SELECT slug FROM products WHERE mentioned = ? ORDER BY slug').all(NOW).map((r) => r.slug)).toEqual(['p0', 'p1', 'p2']);
  expect(s.seen.some((q) => /FROM days/.test(q) && /LIKE/.test(q))).toBe(false);
});

test('pulse never scans a table', async () => {
  const db = fakeD1(); seed(db);
  const s = spy(db);
  await pulse({ DB: db }, { fetch: async () => Response.json({}), now: () => NOW });
  expect(scans(s.plans())).toEqual([]);
});

test('after the first build, page views, badges, /api/repos and /api/mentions read no whole table', async () => {
  const db = fakeD1(); seed(db);
  const env = { DB: db }, deps = { fetch: fakeGithub({}), now: () => NOW };
  const call = (path) => handle(new Request('https://ranker.flisk.si' + path), env, deps);
  await call('/');
  // A second isolate: same database, no isolate copy.
  const cold = { DB: { ...db, prepare: db.prepare, batch: db.batch, raw: db.raw } };
  const s = spy(cold.DB);
  for (const p of ['/', '/o/p3', '/badge/p4.svg', '/badge/nobody.svg', '/api/repos', '/api/trending', '/api/mentions', '/live', '/badges']) {
    expect((await handle(new Request('https://ranker.flisk.si' + p), cold, deps)).status).toBeLessThan(500);
  }
  expect(scans(s.plans())).toEqual([]);
  // The catalog itself came from its stored rows, once.
  expect(s.seen.filter((q) => /FROM catalog/.test(q)).length).toBe(1);
  expect(s.seen.some((q) => /FROM snapshots WHERE day >=/.test(q))).toBe(false);
});

test('a rebuild keeps past snapshots and reads only the last three days again', async () => {
  const db = fakeD1(); seed(db);
  const env = { DB: db };
  const first = await stored(env, TODAY, NOW);
  expect(first.snaps.length).toBe(30 * 20);
  db.raw.run("UPDATE snapshots SET stars = 999 WHERE slug = 'p0' AND day = ?", [TODAY]);
  const s = spy(db);
  // Fresh: served from the stored rows, no rebuild.
  await stored(env, TODAY, NOW + 30 * 60000);
  expect(s.seen.some((q) => /FROM snapshots/.test(q))).toBe(false);
  // An hour later: rebuilt, reading snapshots from two days ago on.
  const next = await stored(env, TODAY, NOW + 61 * 60000);
  const read = s.seen.find((q) => /FROM snapshots WHERE day >=/.test(q));
  expect(read).toBeTruthy();
  expect(next.snaps.length).toBe(30 * 20);
  expect(next.snaps.find((x) => x.slug === 'p0' && x.day === TODAY).stars).toBe(999);
});

test('only one of two isolates that find the catalog stale rebuilds it', async () => {
  const db = fakeD1(); seed(db, 3);
  const env = { DB: db };
  await stored(env, TODAY, NOW);
  const s = spy(db);
  const later = NOW + 61 * 60000;
  // Both read the stale rows; the first one's claim moves `at`, so the second one's claim changes nothing.
  const { raw } = db;
  const prepare = db.prepare;
  let claimed = false;
  db.prepare = (sql) => {
    if (!claimed && /^UPDATE catalog SET at/.test(sql)) { claimed = true; raw.run('UPDATE catalog SET at = ? WHERE part = 0', [later]); }
    return prepare(sql);
  };
  const v = await stored(env, TODAY, later + 1);
  expect(v.products.length).toBe(3);
  expect(s.seen.some((q) => /FROM products/.test(q))).toBe(false);
});

test('a big catalog is split into rows D1 can hold', async () => {
  const db = fakeD1();
  db.raw.run("INSERT INTO products (slug, repo, name, tagline, created) VALUES ('big','o/big','big',?,1)", ['x'.repeat(900000)]);
  await stored({ DB: db }, TODAY, NOW);
  const parts = db.raw.query('SELECT part, length(data) AS n FROM catalog ORDER BY part').all();
  expect(parts.length).toBe(3);
  expect(Math.max(...parts.map((p) => p.n))).toBeLessThanOrEqual(400000);
  const again = await stored({ DB: db }, TODAY, NOW + 1);
  expect(again.products[0].tagline.length).toBe(900000);
});

test('without the catalog table the Worker still answers from the four tables', async () => {
  const db = fakeD1(); seed(db, 2);
  db.raw.run('DROP TABLE catalog');
  const v = await stored({ DB: db }, TODAY, NOW);
  expect(v.products.length).toBe(2);
});
