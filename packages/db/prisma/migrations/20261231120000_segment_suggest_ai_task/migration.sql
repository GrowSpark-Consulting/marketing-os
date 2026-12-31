-- A segment from a plain sentence (data, CLAUDE.md rule 7; D47): light, like the audience suggestions of the ad wizard.
INSERT INTO "ai_feature_tiers" ("id", "task", "label", "tier", "credits_per_unit", "unit", "max_units", "shows_heavy_notice", "revenue_critical") VALUES
  ('01a2cbec-ff4a-7cac-9e58-d5d72f030321', 'contacts.segment_suggest', 'Segment suggestions', 'light', 1, 'request', 1, false, false)
ON CONFLICT ("task") DO NOTHING;

INSERT INTO "ai_model_defaults" ("id", "task", "capability", "provider", "model") VALUES
  ('01a2cbec-ff4a-7cdf-b810-81816ff0b8bb', 'contacts.segment_suggest', 'text', 'openai', 'gpt-6.2-sol')
ON CONFLICT ("task") DO NOTHING;
