import { expect, test } from 'bun:test';
import { handle } from '../src/index.js';
import { LANG_LIST } from '../src/i18n.js';
import { LANG_JS, product } from '../src/page.js';
import { fakeD1 } from './fake-d1.js';
import { fakeGithub } from './fixtures.js';

const NOW = Date.UTC(2026, 10, 16, 12);
const call = (path, headers = {}) => handle(new Request('https://ranker.flisk.si' + path, { headers }), { DB: fakeD1() }, { fetch: fakeGithub({}, {}), now: () => NOW });
const page = async (path, headers) => (await call(path, headers)).text();

// The <details class="lang"> block in the header, and its rows.
const picker = (html) => {
  const m = /<details class="lang">[\s\S]*?<\/details>/.exec(html);
  expect(m).not.toBeNull();
  return m[0];
};
const rows = (html) => [...picker(html).matchAll(/<a href="([^"]*)" hreflang="([^"]*)" lang="([^"]*)"( aria-current="true")?>/g)]
  .map((r) => ({ href: r[1], hreflang: r[2], lang: r[3], current: !!r[4] }));
const labels = (html) => [...picker(html).matchAll(/<a [^>]*>\s*<span>([^<]*)<\/span>/g)].map((r) => r[1]);

test('the header lists exactly the languages this site serves, English first, in their own names', async () => {
  const h = await page('/');
  expect(LANG_LIST.map((l) => l.code)).toEqual(['en', 'fr']);
  expect(rows(h).map((r) => r.lang)).toEqual(['en', 'fr']);
  expect(labels(h)).toEqual(['English', 'Français']);
  expect(rows(h).map((r) => r.hreflang)).toEqual(['en', 'fr']);
});

test('the picker is a real details/summary in the header, labelled Language, with one picker only', async () => {
  const h = await page('/');
  expect(picker(h)).toContain('<summary aria-label="Language">');
  expect(h.match(/class="lang"/g).length).toBe(1);
  expect(h).toMatch(/<nav>[\s\S]*<details class="lang">[\s\S]*<\/nav>/);
  // Exactly one icon in the summary, and it is the globe: no caret or chevron glyph.
  const summary = /<summary[\s\S]*?<\/summary>/.exec(picker(h))[0];
  expect(summary.match(/<svg/g).length).toBe(1);
  expect(summary).toContain('<circle');
  expect(summary).not.toMatch(/chevron|polyline|caret/i);
});

test('the current language is marked with aria-current; the pill shows its short label', async () => {
  const en = await page('/');
  expect(rows(en).find((r) => r.lang === 'en').current).toBe(true);
  expect(rows(en).find((r) => r.lang === 'fr').current).toBe(false);
  expect(picker(en)).toContain('<span>EN</span></summary>');

  const fr = await page('/fr/');
  expect(rows(fr).find((r) => r.lang === 'fr').current).toBe(true);
  expect(rows(fr).find((r) => r.lang === 'en').current).toBe(false);
  expect(picker(fr)).toContain('<span>FR</span></summary>');
});

test('a translated page links each row to the same page in that language', async () => {
  const en = rows(await page('/submit'));
  expect(en.find((r) => r.lang === 'en').href).toBe('/submit');
  expect(en.find((r) => r.lang === 'fr').href).toBe('/fr/submit');

  const fr = rows(await page('/fr/submit'));
  expect(fr.find((r) => r.lang === 'en').href).toBe('/submit');
  expect(fr.find((r) => r.lang === 'fr').href).toBe('/fr/submit');

  const home = rows(await page('/fr/'));
  expect(home.find((r) => r.lang === 'en').href).toBe('/');
  expect(home.find((r) => r.lang === 'fr').href).toBe('/fr/');
});

test('a page with no translation keeps English on itself and sends French to the French home', async () => {
  for (const [path, own] of [['/compare', '/compare'], ['/live', '/live'], ['/badges', '/badges']]) {
    const r = rows(await page(path));
    expect(r.find((x) => x.lang === 'en').href).toBe(own);
    expect(r.find((x) => x.lang === 'fr').href).toBe('/fr/');
  }
});

test('the picker never redirects by browser language', async () => {
  const res = await call('/', { 'Accept-Language': 'fr-FR,fr;q=0.9', 'Accept': 'text/html' });
  expect(res.status).toBe(200);
  expect(res.headers.get('location')).toBeNull();
  const h = await res.text();
  expect(h).toContain('<html lang="en">');
  expect(h).not.toContain('navigator.language');
  expect(h).not.toContain('Accept-Language');
});

// LANG_JS is the page's own script. Run it against a tiny fake DOM and check what it does.
const runLangJs = () => {
  const listeners = {};
  const details = [];
  const fake = (open) => {
    const inner = { focused: false, focus() { this.focused = true; } };
    return { open, inner, contains: (n) => n === inner, querySelector: () => inner };
  };
  const doc = {
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    querySelectorAll: () => details.filter((d) => d.open),
  };
  // The page's script looks up `document` when an event fires, so the fake is installed around each dispatch.
  const withDoc = (fn) => { const prev = globalThis.document; globalThis.document = doc; try { return fn(); } finally { globalThis.document = prev; } };
  withDoc(() => new Function(LANG_JS)());
  const fire = (type, ev) => withDoc(() => (listeners[type] || []).forEach((fn) => fn(ev)));
  return { details, fake, fire };
};

test('a click outside closes the open picker, a click inside keeps it open', () => {
  const { details, fake, fire } = runLangJs();
  const d = fake(true);
  details.push(d);
  fire('click', { target: {} });
  expect(d.open).toBe(false);

  d.open = true;
  fire('click', { target: d.inner });
  expect(d.open).toBe(true);
});

test('Escape closes the open picker and returns focus to its summary; other keys do nothing', () => {
  const { details, fake, fire } = runLangJs();
  const d = fake(true);
  details.push(d);
  fire('keydown', { key: 'Enter' });
  expect(d.open).toBe(true);
  expect(d.inner.focused).toBe(false);

  fire('keydown', { key: 'Escape' });
  expect(d.open).toBe(false);
  expect(d.inner.focused).toBe(true);
});

// The header must keep every item on the bar at 420, 720, 1100 and 1568 px. This is checked by its CSS rules, reasoned as follows:
// the .w content box is viewport - 80px up to 1360px (max-width 1280px beyond); the logo, the pill and the sign-in control are flex:none,
// so they always keep their width; .nav-links takes the rest and wraps its links inside itself, so nothing is clipped or pushed off the bar.
test('the header keeps every item on the bar: the links wrap, nothing is clipped, the pill never wraps', async () => {
  const h = await page('/');
  const css = /<style>([\s\S]*?)<\/style>/.exec(h)[1];
  const navLinks = /nav \.nav-links\{([^}]*)\}/.exec(css)[1];
  expect(navLinks).toContain('flex-wrap:wrap');
  expect(navLinks).toContain('min-width:0');
  expect(navLinks).not.toContain('overflow');
  expect(css).not.toMatch(/scrollbar-width:none[^}]*\}nav \.nav-links/);
  expect(/nav \.l,nav \.lang,nav \.cta,nav \.me\{([^}]*)\}/.exec(css)[1]).toContain('flex:none');
  expect(/\.lang>summary\{([^}]*)\}/.exec(css)[1]).toContain('white-space:nowrap');
});

test('a product page links English to its canonical /<owner>/<repo> address, not to /p/<slug>', () => {
  const html = product({ slug: 'a-b', repo: 'a/b', name: 'b', tagline: 'x', language: 'Go', topics: '', license: 'MIT' }, null, 'https://ranker.flisk.si');
  const r = rows(html);
  expect(r.find((x) => x.lang === 'en').href).toBe('/a/b');
  expect(r.find((x) => x.lang === 'fr').href).toBe('/fr/');
});
