CREATE TABLE IF NOT EXISTS products (
  slug TEXT PRIMARY KEY,
  repo TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  tagline TEXT NOT NULL DEFAULT '',
  homepage TEXT NOT NULL DEFAULT '',
  license TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT '',
  topics TEXT NOT NULL DEFAULT '',
  verified INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL,
  mentioned INTEGER NOT NULL DEFAULT 0
);
-- refreshMentions takes the products searched longest ago straight from this index.
CREATE INDEX IF NOT EXISTS products_mentioned ON products (mentioned);
CREATE TABLE IF NOT EXISTS snapshots (
  slug TEXT NOT NULL,
  day TEXT NOT NULL,
  stars INTEGER NOT NULL,
  forks INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (slug, day)
);
CREATE INDEX IF NOT EXISTS snapshots_day ON snapshots (day);
CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS mentions (
  url TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  source TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mentions_slug ON mentions (slug, at);
CREATE TABLE IF NOT EXISTS facts (slug TEXT PRIMARY KEY, json TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS mentions_at ON mentions (at);
-- The built catalog (products, snapshots, mentions, facts as JSON), cut into rows of at most 400k characters.
-- A page that needs the catalog reads these few rows instead of four whole tables.
CREATE TABLE IF NOT EXISTS catalog (part INTEGER PRIMARY KEY, day TEXT NOT NULL, at INTEGER NOT NULL, dirty INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL);
