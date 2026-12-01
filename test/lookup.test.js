// /api/lookup: the pure matcher and the public route that reads the ranked catalog.
import { test, expect } from 'bun:test';
import { handle } from '../src/index.js';
import { lookup, lookupWords } from '../src/lookup.js';
import { fakeD1 } from './fake-d1.js';

const row = (slug, name, extra = {}) => ({ slug, name, repo: extra.repo ?? `acme/${slug}`, tagline: extra.tagline ?? '', topics: extra.topics ?? '', stars: extra.stars ?? 0, homepage: '', verified: 0 });

test('exact name beats a substring match, even with fewer stars', () => {
  const rows = [
    row('runner-pro', 'Runner Pro', { stars: 9000 }),
    row('run', 'Run', { stars: 10 }),
  ];
  const slugs = lookup('run', rows).map((r) => r.slug);
  expect(slugs[0]).toBe('run');
  expect(slugs).toContain('runner-pro');
});

test('"kiro amazon install" finds the product named Kiro through the single-word exact rule', () => {
  const rows = [
    row('kiro', 'Kiro', { stars: 500, repo: 'kirodotdev/kiro', tagline: 'agentic IDE' }),
    row('other', 'Other Tool', { stars: 900, tagline: 'unrelated' }),
  ];
  expect(lookup('kiro amazon install', rows).map((r) => r.slug)).toEqual(['kiro']);
});

test('every word must match when no word is an exact name or slug', () => {
  const rows = [row('alpha-cli', 'Alpha CLI', { tagline: 'fast deploys', topics: 'cli,devops' })];
  expect(lookup('fast deploys', rows).map((r) => r.slug)).toEqual(['alpha-cli']);
  expect(lookup('fast billing', rows)).toEqual([]);
});

test('no match gives []', () => {
  expect(lookup('zzzzqqq', [row('kiro', 'Kiro')])).toEqual([]);
});

test('q shorter than 2 characters gives []', () => {
  expect(lookupWords('k')).toEqual([]);
  expect(lookup('k', [row('kiro', 'Kiro')])).toEqual([]);
  expect(lookup('   ', [row('kiro', 'Kiro')])).toEqual([]);
});

test('at most 3 results, best first', () => {
  const rows = [1, 2, 3, 4, 5].map((i) => row(`tool-${i}`, `Tool ${i}`, { stars: i, topics: 'tools' }));
  const out = lookup('tools', rows);
  expect(out.length).toBe(3);
  expect(out.map((r) => r.slug)).toEqual(['tool-5', 'tool-4', 'tool-3']);
});

test('GET /api/lookup answers JSON with the CORS and cache headers', async () => {
  const env = { DB: fakeD1() };
  const NOW = Date.UTC(2026, 10, 30, 12);
  const day = new Date(NOW).toISOString().slice(0, 10);
  env.DB.raw.query('INSERT INTO products (slug, repo, name, tagline, homepage, topics, created) VALUES (?,?,?,?,?,?,?)').run('kiro', 'kirodotdev/kiro', 'Kiro', 'agentic IDE', '', 'ide', NOW);
  env.DB.raw.query('INSERT INTO snapshots (slug, day, stars) VALUES (?,?,?)').run('kiro', day, 42);
  const call = (path) => handle(new Request('https://ranker.flisk.si' + path), env, { fetch: async () => new Response('', { status: 404 }), now: () => NOW });

  const r = await call('/api/lookup?q=kiro%20amazon%20install');
  expect(r.status).toBe(200);
  expect(r.headers.get('content-type')).toContain('application/json');
  expect(r.headers.get('access-control-allow-origin')).toBe('*');
  expect(r.headers.get('cache-control')).toBe('public, max-age=300');
  const body = await r.json();
  expect(body.q).toBe('kiro amazon install');
  expect(body.matches).toEqual([{ slug: 'kiro', name: 'Kiro', repo: 'kirodotdev/kiro', tagline: 'agentic IDE', homepage: '', topics: ['ide'], stars: 42, verified: false }]);

  expect((await (await call('/api/lookup?q=x')).json()).matches).toEqual([]);
  expect((await (await call('/api/lookup')).json())).toEqual({ q: '', matches: [] });
});
