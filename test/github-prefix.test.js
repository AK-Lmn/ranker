import { test, expect } from 'bun:test';
import { handle } from '../src/index.js';
import { repoFromPath } from '../src/github.js';
import { fakeD1 } from './fake-d1.js';
import { fakeGithub } from './fixtures.js';

const NOW = Date.UTC(2026, 10, 16, 12);
const setup = async () => {
  const env = { DB: fakeD1() };
  const deps = { fetch: fakeGithub({ 'acme/run': { stars: 10 } }, {}), now: () => NOW };
  const call = (path, init) => handle(new Request('https://ranker.flisk.si' + path, init), env, deps);
  await call('/api/submit', { method: 'POST', body: JSON.stringify({ url: 'https://github.com/acme/run' }) });
  return { call };
};

const LISTED = ['/acme/run', '/Acme/Run', '/acme/run/', '/acme/run.git', '/github.com/acme/run', '/www.github.com/acme/run',
  '/https://github.com/acme/run', '/http://github.com/acme/run', '/https://www.github.com/acme/run', '/https:/github.com/acme/run',
  '/github.com/acme/run.git', '/github.com/acme/run/', '/https://github.com/acme/run/tree/main', '/github.com/acme/run/issues/1'];

test('repoFromPath reads owner/repo from every address form', () => {
  for (const p of LISTED) expect(repoFromPath(p).toLowerCase()).toBe('acme/run');
  for (const p of ['/', '/acme', '/p/x', '/badge/x.svg', '/api/trending', '/site/x.com', '/acme/run/tree/main', '/https://example.com/acme/run', '/gitlab.com/acme/run', '/github.com/sponsors/x', '/github.com/acme']) expect(repoFromPath(p)).toBe('');
});

test('a listed repo at any address form: 301 to its page (the exact page serves directly)', async () => {
  const t = await setup();
  for (const p of LISTED) {
    const r = await t.call(p);
    if (p.toLowerCase() === '/acme/run') { expect(r.status).toBe(200); continue; }
    expect([p, r.status, r.headers.get('location')]).toEqual([p, 301, '/acme/run']);
  }
});

test('an unlisted repo goes to the submit page with the link filled in, never auto-submitted', async () => {
  const t = await setup();
  for (const p of ['/nobody/here', '/nobody/here.git', '/github.com/nobody/here', '/https://www.github.com/nobody/here/tree/main', '/http://github.com/nobody/here/']) {
    const r = await t.call(p);
    expect([p, r.status, r.headers.get('location')]).toEqual([p, 302, '/submit?url=' + encodeURIComponent('https://github.com/nobody/here')]);
  }
  const page = await (await t.call('/submit?url=' + encodeURIComponent('https://github.com/nobody/here'))).text();
  expect(page).toContain('id="u" value="https://github.com/nobody/here"');
  const evil = await (await t.call('/submit?url=' + encodeURIComponent('"><script>x</script>'))).text();
  expect(evil).not.toContain('"><script>x</script>');
  expect(await (await t.call('/submit')).text()).not.toContain('id="u" value=');
  expect((await t.call('/products-api-check')).status).toBe(404);
  expect((await (await t.call('/api/trending')).json()).map((r) => r.slug)).toEqual(['acme-run']);
});

test('other paths behave as before', async () => {
  const t = await setup();
  for (const p of ['/https://example.com/acme/run', '/gitlab.com/acme/run', '/p/ghost', '/badge/x', '/api/x', '/site/x.com', '/nope', '/acme/run/extra/deep']) expect([p, (await t.call(p)).status]).toEqual([p, 404]);
  expect((await t.call('/p/acme-run')).headers.get('location')).toBe('/acme/run');
  expect((await t.call('/badge/acme-run.svg')).headers.get('content-type')).toContain('image/svg+xml');
  expect((await t.call('/badge/ghost.svg')).status).toBe(200);
  for (const p of ['/', '/submit', '/badges', '/compare', '/live', '/health', '/api/repos', '/login']) expect([p, (await t.call(p)).status < 400 || p === '/login']).toEqual([p, true]);
});
