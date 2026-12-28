-- Segments (D35) are planned from table statistics. PostgreSQL refreshes them after 10% of a table changed, which a
-- 50,000-contact import into a large shared table never reaches: a "without this tag" count then took 21 s instead of
-- 35 ms. 1% instead: fresh within about a minute of an import. Settings only, no data.
ALTER TABLE "contacts" SET (autovacuum_analyze_scale_factor = 0.01, autovacuum_analyze_threshold = 500);
ALTER TABLE "contact_touches" SET (autovacuum_analyze_scale_factor = 0.01, autovacuum_analyze_threshold = 500);
ALTER TABLE "contact_tag_links" SET (autovacuum_analyze_scale_factor = 0.01, autovacuum_analyze_threshold = 500);
