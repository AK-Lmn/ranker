import { test, expect } from 'bun:test';
import { handle } from '../src/index.js';
import { fakeD1 } from './fake-d1.js';
import { fakeGithub } from './fixtures.js';

const NOW = Date.UTC(2026, 10, 16, 12);
const call = (path) => handle(new Request('https://ranker.flisk.si' + path), { DB: fakeD1() }, { fetch: fakeGithub({}, {}), now: () => NOW });
const text = async (path) => (await call(path)).text();

test('English stays the default, in English, with hreflang to French', async () => {
  const h = await text('/');
  expect(h).toContain('<html lang="en">');
  expect(h).toContain('Where products rise.');
  expect(h).toContain('<link rel="alternate" hreflang="en" href="https://ranker.flisk.si/">');
  expect(h).toContain('<link rel="alternate" hreflang="fr" href="https://ranker.flisk.si/fr/">');
  expect(h).toContain('<link rel="alternate" hreflang="x-default" href="https://ranker.flisk.si/">');
  expect(h).toContain('<link rel="canonical" href="https://ranker.flisk.si/">');
});

test('/fr/ is the French home, with the same hreflang set and French links', async () => {
  for (const path of ['/fr', '/fr/']) {
    const res = await call(path);
    expect(res.status).toBe(200);
    const h = await res.text();
    expect(h).toContain('<html lang="fr">');
    expect(h).toContain('Là où les produits montent.');
    expect(h).not.toContain('Where products rise.');
    expect(h).toContain('<link rel="alternate" hreflang="en" href="https://ranker.flisk.si/">');
    expect(h).toContain('<link rel="alternate" hreflang="fr" href="https://ranker.flisk.si/fr/">');
    expect(h).toContain('<link rel="canonical" href="https://ranker.flisk.si/fr/">');
    expect(h).toContain('href="/fr/submit"');
    expect(h).toContain('href="/fr/?period=weekly"');
  }
});

test('/fr/submit is the French submit page and /submit stays English', async () => {
  const fr = await text('/fr/submit');
  expect(fr).toContain('<html lang="fr">');
  expect(fr).toContain('Soyez listé, soyez classé, affichez le badge.');
  expect(fr).toContain('<link rel="alternate" hreflang="fr" href="https://ranker.flisk.si/fr/submit">');
  expect(fr).toContain('<link rel="canonical" href="https://ranker.flisk.si/fr/submit">');
  const en = await text('/submit');
  expect(en).toContain('Get listed, get ranked, wear the badge.');
  expect(en).toContain('hreflang="fr" href="https://ranker.flisk.si/fr/submit"');
});

test('other /fr/<x> paths are not captured: they stay GitHub owner paths', async () => {
  const res = await call('/fr/compare');
  expect(await res.text()).not.toContain('<html lang="fr">');
});
