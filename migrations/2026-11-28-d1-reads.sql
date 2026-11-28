-- Run once on the live database before deploying the Worker that uses it:
--   bunx wrangler@4 d1 execute flisk-ranker --remote --file migrations/2026-11-28-d1-reads.sql
-- The UPDATE reads every product and its days row once (about 2 rows per product).
ALTER TABLE products ADD COLUMN mentioned INTEGER NOT NULL DEFAULT 0;
UPDATE products SET mentioned = (SELECT n FROM days WHERE day = 'm-' || products.slug)
  WHERE EXISTS (SELECT 1 FROM days WHERE day = 'm-' || products.slug);
CREATE INDEX IF NOT EXISTS products_mentioned ON products (mentioned);
CREATE TABLE IF NOT EXISTS catalog (part INTEGER PRIMARY KEY, day TEXT NOT NULL, at INTEGER NOT NULL, dirty INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL);
-- The 'm-<slug>' rows in days are no longer read or written.
DELETE FROM days WHERE day LIKE 'm-%';
