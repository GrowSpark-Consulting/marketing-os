-- AI tasks of the onboarding (data, CLAUDE.md rule 7; D42): the suggested choice with its reason (light) and
-- Write with AI on the user's own draft (medium). Neither shows a cost notice.
INSERT INTO "ai_feature_tiers" ("id", "task", "label", "tier", "credits_per_unit", "unit", "max_units", "shows_heavy_notice", "revenue_critical") VALUES
  ('01a2c676-e3a1-7967-b362-9b39f33ec74c', 'onboarding.choice', 'Onboarding suggested choice', 'light', 1, 'request', 1, false, false),
  ('01a2c676-e3a1-7210-a02a-5a158d3cc2b4', 'onboarding.write', 'Onboarding Write with AI', 'medium', 10, 'request', 1, false, false)
ON CONFLICT ("task") DO NOTHING;

INSERT INTO "ai_model_defaults" ("id", "task", "capability", "provider", "model") VALUES
  ('01a2c676-e3a1-769d-a50e-470e56943976', 'onboarding.choice', 'text', 'openai', 'gpt-6.2-sol'),
  ('01a2c676-e3a1-7aa2-a72c-ffe490ae1074', 'onboarding.write', 'text', 'openai', 'gpt-6.2-sol')
ON CONFLICT ("task") DO NOTHING;
