// The public reads Voto uses: /api/v1/stars and /api/v1/seed.
import { test, expect } from 'bun:test';
import { handle } from '../src/index.js';
import { fakeD1 } from './fake-d1.js';

const NOW = Date.UTC(2026, 10, 30, 12);
const setup = () => {
  const env = { DB: fakeD1() };
  const add = (slug, repo, name, extra = {}) => env.DB.raw.query('INSERT INTO products (slug, repo, name, tagline, homepage, topics, created) VALUES (?,?,?,?,?,?,?)').run(slug, repo, name, extra.tagline ?? '', extra.homepage ?? '', extra.topics ?? '', NOW);
  const snap = (slug, day, stars) => env.DB.raw.query('INSERT INTO snapshots (slug, day, stars) VALUES (?,?,?)').run(slug, day, stars);
  const call = (path) => handle(new Request('https://ranker.flisk.si' + path), env, { fetch: async () => new Response('', { status: 404 }), now: () => NOW });
  return { env, add, snap, call };
};
const stars = (t, repo) => t.call('/api/v1/stars?repo=' + encodeURIComponent(repo));

test('stars: a tracked repo answers its latest snapshot, open to any origin', async () => {
  const t = setup();
  t.add('flisk-sh-ranker', 'flisk-sh/ranker', 'ranker');
  t.snap('flisk-sh-ranker', '2026-11-28', 120);
  t.snap('flisk-sh-ranker', '2026-11-30', 131);
  t.snap('flisk-sh-ranker', '2026-11-29', 125);
  for (const url of ['https://github.com/flisk-sh/ranker', 'https://github.com/Flisk-Sh/Ranker.git', 'https://www.github.com/flisk-sh/ranker/tree/main']) {
    const r = await stars(t, url);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ stars: 131 });
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
    expect(r.headers.get('cache-control')).toBe('public, max-age=300');
  }
});

test('stars: an untracked repo, or a tracked one with no snapshot yet, is 404', async () => {
  const t = setup();
  t.add('a-b', 'a/b', 'b');
  for (const url of ['https://github.com/nobody/nothing', 'https://github.com/a/b']) {
    const r = await stars(t, url);
    expect(r.status).toBe(404);
    expect(typeof (await r.json()).error).toBe('string');
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
  }
  // Same slug, different repo ("a.b/c" and "a-b/c" both slug to "a-b-c"): not a match.
  t.add('a-b-c', 'a.b/c', 'c');
  t.snap('a-b-c', '2026-11-30', 5);
  expect((await stars(t, 'https://github.com/a-b/c')).status).toBe(404);
  expect((await stars(t, 'https://github.com/a.b/c')).status).toBe(200);
});

test('stars: a website-only product is never a match', async () => {
  const t = setup();
  t.add('site-getaiatlas-com', 'site/getaiatlas.com', 'AI-Atlas', { homepage: 'https://getaiatlas.com/' });
  t.snap('site-getaiatlas-com', '2026-11-30', 0);
  expect((await stars(t, 'https://github.com/site/getaiatlas.com')).status).toBe(404);
  expect((await stars(t, 'site/getaiatlas.com')).status).toBe(400);
});

test('stars: a missing or non-GitHub repo is 400', async () => {
  const t = setup();
  for (const path of ['/api/v1/stars', '/api/v1/stars?repo=', '/api/v1/stars?repo=https%3A%2F%2Fgitlab.com%2Fa%2Fb', '/api/v1/stars?repo=owner']) {
    const r = await t.call(path);
    expect(r.status).toBe(400);
    expect(typeof (await r.json()).error).toBe('string');
  }
});

const seed = async (t, q) => { const r = await t.call('/api/v1/seed' + q); return { r, j: await r.json() }; };

test('seed: pages through only the website-only products, ending with a null cursor', async () => {
  const t = setup();
  t.add('site-getaiatlas-com', 'site/getaiatlas.com', 'AI-Atlas', { tagline: 'AI-Atlas builds a map of AI skills.', homepage: 'https://getaiatlas.com/' });
  t.add('site-alpha-io', 'site/alpha.io', 'Alpha', { homepage: 'https://alpha.io/', topics: 'devtools,cli' });
  t.add('site-beta-dev', 'site/beta.dev', 'Beta');
  t.add('site-zeta-app', 'site/zeta.app', 'Zeta', { homepage: 'https://zeta.app/' });
  t.add('site-tools-x', 'site-tools/x', 'x'); // a GitHub repo whose slug also starts "site-"
  t.add('flisk-sh-ranker', 'flisk-sh/ranker', 'ranker', { homepage: 'https://ranker.flisk.si/' });
  t.add('zzz-last', 'zzz/last', 'last');

  const names = [];
  let cursor = null, pages = 0;
  do {
    const { r, j } = await seed(t, '?limit=3' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    expect(r.status).toBe(200);
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
    expect(r.headers.get('cache-control')).toBe('public, max-age=300');
    expect(j.items.length).toBeLessThanOrEqual(3);
    names.push(...j.items.map((i) => i.name));
    cursor = j.next_cursor;
    pages++;
  } while (cursor !== null && pages < 10);
  expect(pages).toBe(2);
  expect(names).toEqual(['Alpha', 'Beta', 'AI-Atlas', 'Zeta']);

  const { j } = await seed(t, '?limit=2');
  expect(j).toEqual({
    items: [
      { name: 'Alpha', tagline: null, website_url: 'https://alpha.io/', logo_url: null, category: 'devtools' },
      { name: 'Beta', tagline: null, website_url: 'https://beta.dev/', logo_url: null, category: null },
    ],
    next_cursor: 'site-beta-dev',
  });
  const last = await seed(t, '?limit=2&cursor=site-beta-dev');
  expect(last.j).toEqual({
    items: [
      { name: 'AI-Atlas', tagline: 'AI-Atlas builds a map of AI skills.', website_url: 'https://getaiatlas.com/', logo_url: null, category: null },
      { name: 'Zeta', tagline: null, website_url: 'https://zeta.app/', logo_url: null, category: null },
    ],
    next_cursor: null,
  });
});

test('seed: default limit is 20, and an empty catalog is one empty page', async () => {
  const t = setup();
  expect((await seed(t, '')).j).toEqual({ items: [], next_cursor: null });
  for (let i = 0; i < 25; i++) t.add(`site-p${String(i).padStart(2, '0')}-com`, `site/p${String(i).padStart(2, '0')}.com`, 'P' + i);
  const { j } = await seed(t, '');
  expect(j.items.length).toBe(20);
  expect(j.next_cursor).toBe('site-p19-com');
});

test('seed: a bad limit or cursor is 400', async () => {
  const t = setup();
  for (const q of ['?limit=0', '?limit=51', '?limit=-1', '?limit=abc', '?limit=2.5', '?limit=', '?limit=10&cursor=flisk-sh-ranker', '?cursor=site-%27%3B']) {
    const { r, j } = await seed(t, q);
    expect(r.status).toBe(400);
    expect(typeof j.error).toBe('string');
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
  }
  expect((await seed(t, '?limit=1')).r.status).toBe(200);
  expect((await seed(t, '?limit=50')).r.status).toBe(200);
});
