-- Explain on the main dashboard (data, CLAUDE.md rule 7; D46): medium, like Explain on the Meta Ads dashboard.
INSERT INTO "ai_feature_tiers" ("id", "task", "label", "tier", "credits_per_unit", "unit", "max_units", "shows_heavy_notice", "revenue_critical") VALUES
  ('01a2c6ee-c8fb-7b3e-8282-bfbc81bcc7db', 'dashboard.explain', 'Explain a number of the dashboard', 'medium', 10, 'request', 1, false, false)
ON CONFLICT ("task") DO NOTHING;

INSERT INTO "ai_model_defaults" ("id", "task", "capability", "provider", "model") VALUES
  ('01a2c6ee-c8fb-7e7d-9c23-40739e1d5bc7', 'dashboard.explain', 'text', 'openai', 'gpt-6.2-sol')
ON CONFLICT ("task") DO NOTHING;
