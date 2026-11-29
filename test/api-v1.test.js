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
