-- AI tasks of day 18 (data, CLAUDE.md rule 7; D28): the campaign wizard's ad texts (medium), audience
-- suggestions and ad policy check (light). None shows a cost notice.
INSERT INTO "ai_feature_tiers" ("id", "task", "label", "tier", "credits_per_unit", "unit", "max_units", "shows_heavy_notice", "revenue_critical") VALUES
  ('01a2b755-e237-76bd-8b35-c88639efa3ee', 'meta.ad_copy', 'Ad texts', 'medium', 10, 'request', 1, false, false),
  ('01a2b755-e237-776c-9870-66a0c3103d40', 'meta.audience_suggest', 'Audience suggestions', 'light', 1, 'request', 1, false, false),
  ('01a2b755-e237-725d-9cf8-d4e331027b55', 'meta.ad_policy_check', 'Ad policy check', 'light', 1, 'request', 1, false, false)
ON CONFLICT ("task") DO NOTHING;

INSERT INTO "ai_model_defaults" ("id", "task", "capability", "provider", "model") VALUES
  ('01a2b755-e237-7c79-a08b-82b6a0a4f676', 'meta.ad_copy', 'text', 'openai', 'gpt-6.2-sol'),
  ('01a2b755-e237-748d-a85b-5b8c045386ae', 'meta.audience_suggest', 'text', 'openai', 'gpt-6.2-sol'),
  ('01a2b755-e237-79ee-9b2f-d3b7abcb9752', 'meta.ad_policy_check', 'text', 'openai', 'gpt-6.2-sol')
ON CONFLICT ("task") DO NOTHING;
