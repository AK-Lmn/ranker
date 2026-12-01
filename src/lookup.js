// The lookup match for /api/lookup: which products answer a text query, best first. Pure, no I/O.
// rows: [{ slug, name, repo, tagline, topics: "a,b", stars, ... }] (the catalog, as ranked rows).
export const LOOKUP_LIMIT = 3;

// The words of q, lowercased, from at most its first 60 characters. Empty when q is shorter than 2 characters.
export function lookupWords(q) {
  const s = String(q ?? '').slice(0, 60).trim().toLowerCase();
  if (s.length < 2) return [];
  return s.split(/\s+/).filter(Boolean);
}

// A product matches when every word is a substring of one of its name, slug, repo, tagline or topics,
// or when any single word equals its name or slug exactly ("kiro amazon install" finds Kiro).
// Exact name/slug matches rank first, then by stars, then by slug.
export function lookup(q, rows, limit = LOOKUP_LIMIT) {
  const words = lookupWords(q);
  if (!words.length) return [];
  const hits = [];
  for (const r of rows) {
    const name = String(r.name || '').toLowerCase();
    const slug = String(r.slug || '').toLowerCase();
    const fields = [name, slug, String(r.repo || '').toLowerCase(), String(r.tagline || '').toLowerCase(),
      ...String(r.topics || '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean)];
    const everyWord = words.every((w) => fields.some((f) => f.includes(w)));
    const exactWord = words.some((w) => w === name || w === slug);
    if (!everyWord && !exactWord) continue;
    hits.push({ r, exact: exactWord || words.join(' ') === name || words.join(' ') === slug });
  }
  hits.sort((a, b) => (b.exact - a.exact) || ((b.r.stars | 0) - (a.r.stars | 0)) || (a.r.slug < b.r.slug ? -1 : a.r.slug > b.r.slug ? 1 : 0));
  return hits.slice(0, limit).map(({ r }) => r);
}

// The public shape of one match.
export const lookupRow = (r) => ({
  slug: r.slug,
  name: r.name,
  repo: r.repo,
  tagline: r.tagline || '',
  homepage: r.homepage || '',
  topics: String(r.topics || '').split(',').map((t) => t.trim()).filter(Boolean),
  stars: r.stars | 0,
  verified: !!r.verified,
});
