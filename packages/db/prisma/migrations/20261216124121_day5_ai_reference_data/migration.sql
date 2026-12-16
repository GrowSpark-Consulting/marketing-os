-- Day 5 (hand-written): database checks and AI reference data.

-- Counts and credits are never negative (D14).
ALTER TABLE "ai_feature_tiers" ADD CONSTRAINT "ai_feature_tiers_numbers_check"
  CHECK ("credits_per_unit" >= 0 AND "max_units" >= 1);
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_numbers_check"
  CHECK ("input_tokens" >= 0 AND "cached_input_tokens" >= 0 AND "output_tokens" >= 0
     AND "images" >= 0 AND "audio_seconds" >= 0 AND "units" >= 1
     AND "estimated_cost_micros" >= 0 AND "credits" >= 0);

-- Reference data (CLAUDE.md rule 7: data, not code). Model IDs copied from OpenAI's models page on
-- 16 Dec 2026 (developers.openai.com/api/docs/models): gpt-6.2-sol, gpt-6.2-astra, gpt-6-luna,
-- gpt-image-2.6-flare, gpt-image-2.6-sunburst, text-embedding-3-small, gpt-transcribe. Tiers and
-- credits follow V1 plan 9.8 and D14; the week-1 quality test refines them (change the rows, no
-- deploy). ON CONFLICT DO NOTHING: rows the team changed later are never overwritten.

INSERT INTO "ai_feature_tiers" ("id", "task", "label", "tier", "credits_per_unit", "unit", "max_units", "shows_heavy_notice", "revenue_critical") VALUES
  ('01a27ede-f4b9-7bb8-8c23-323565cd784a', 'ai.test', 'AI test', 'light', 1, 'request', 1, false, false),
  ('01a27ede-f4ba-74f4-bd25-4bf3b56e2c10', 'tasks.small', 'Tagging and summaries', 'light', 1, 'request', 1, false, false),
  ('01a27ede-f4ba-75fc-a57c-b10e2e3e6486', 'leads.instant_reply', 'Instant lead replies', 'light', 1, 'request', 1, false, true),
  ('01a27ede-f4ba-7c82-bd49-b5c01ffc95cb', 'messaging.reply', 'Message replies', 'light', 1, 'request', 1, false, false),
  ('01a27ede-f4ba-7c18-9925-2f6954f4d140', 'content.everyday', 'Posts, ads and messages', 'medium', 10, 'request', 1, false, false),
  ('01a27ede-f4ba-7ab1-9056-1dbd466fdaa5', 'content.blog', 'Blog drafts', 'medium', 10, 'post', 1, false, false),
  ('01a27ede-f4ba-70df-8db8-9879dd772660', 'content.blog_bulk', 'Bulk blog posts', 'heavy', 100, 'post', 20, true, false),
  ('01a27ede-f4ba-7b2a-aa03-5fa78f266821', 'content.complex', 'Plans and campaign strategy', 'heavy', 100, 'request', 1, true, false),
  ('01a27ede-f4ba-73e2-a15a-ff95853c6dea', 'content.website', 'Website builder', 'heavy', 100, 'page', 30, true, false),
  ('01a27ede-f4ba-7305-9fb8-b5ee0100b0f4', 'images.everyday', 'Images', 'heavy', 50, 'image', 10, true, false),
  ('01a27ede-f4ba-7f31-aa7a-c821ca76d9a3', 'images.hero', 'Hero images', 'heavy', 50, 'image', 4, true, false),
  ('01a27ede-f4ba-7ed6-aad2-d3320104125b', 'memory.embed', 'Search memory', 'light', 1, 'request', 1, false, false),
  ('01a27ede-f4ba-7951-9d75-93adde58ff8d', 'speech.transcribe', 'Voice notes', 'light', 1, 'request', 1, false, false)
ON CONFLICT ("task") DO NOTHING;

INSERT INTO "ai_model_defaults" ("id", "task", "capability", "provider", "model") VALUES
  ('01a27ede-f4ba-76ce-a27f-23db5a7c84b7', 'ai.test', 'text', 'openai', 'gpt-6-luna'),
  ('01a27ede-f4ba-7651-ba75-a1de8a58c2d8', 'tasks.small', 'text', 'openai', 'gpt-6-luna'),
  ('01a27ede-f4ba-7a15-bc49-28db544c54e8', 'leads.instant_reply', 'text', 'openai', 'gpt-6-luna'),
  ('01a27ede-f4ba-7181-a41e-e16d2a74b788', 'messaging.reply', 'text', 'openai', 'gpt-6.2-sol'),
  ('01a27ede-f4ba-758c-a77d-4ad061b37cdc', 'content.everyday', 'text', 'openai', 'gpt-6.2-sol'),
  ('01a27ede-f4ba-7991-bca4-e09f8df2b7ea', 'content.blog', 'text', 'openai', 'gpt-6.2-sol'),
  ('01a27ede-f4ba-7b63-bfa7-af3926ae80e9', 'content.blog_bulk', 'text', 'openai', 'gpt-6.2-sol'),
  ('01a27ede-f4bb-7223-92a9-93540381f875', 'content.complex', 'text', 'openai', 'gpt-6.2-astra'),
  ('01a27ede-f4bb-7c24-bb4c-a390e6e34437', 'content.website', 'text', 'openai', 'gpt-6.2-astra'),
  ('01a27ede-f4bb-7911-b0b3-e728db5ea915', 'images.everyday', 'image', 'openai', 'gpt-image-2.6-flare'),
  ('01a27ede-f4bb-7c81-b74e-6633647855e5', 'images.hero', 'image', 'openai', 'gpt-image-2.6-sunburst'),
  ('01a27ede-f4bb-7fb9-8a0b-c71dc9ceb8e4', 'memory.embed', 'embedding', 'openai', 'text-embedding-3-small'),
  ('01a27ede-f4bb-76b6-a165-5464d978ec36', 'speech.transcribe', 'transcription', 'openai', 'gpt-transcribe')
ON CONFLICT ("task") DO NOTHING;

-- Platform settings: our cost per credit (1 credit = $0.001), the default monthly allowance
-- (100,000 credits), the per-user AI rate limit, and model prices in micro-USD (D14) from OpenAI's
-- pricing page, 16 Dec 2026 (standard tier; image models: text input and image output tokens).
INSERT INTO "platform_settings" ("id", "key", "value") VALUES
  ('01a27ede-f4bb-794c-baeb-693cbf60c982', 'ai.credit_value', '{"amountMicros": 1000, "currency": "USD"}'),
  ('01a27ede-f4bb-75d2-9100-b772c0e8a3e5', 'ai.default_monthly_allowance_credits', '100000'),
  ('01a27ede-f4bb-7ddd-bf9e-c7a9830b4143', 'ai.user_rate_limit', '{"max": 60, "windowSeconds": 600}'),
  ('01a27ede-f4bb-7bc7-87b2-61163be7c08b', 'ai.model_prices', '{"gpt-6.2-sol": {"inputPerMillion": 2000000, "cachedInputPerMillion": 100000, "outputPerMillion": 10000000}, "gpt-6.2-astra": {"inputPerMillion": 8000000, "cachedInputPerMillion": 400000, "outputPerMillion": 40000000}, "gpt-6-luna": {"inputPerMillion": 100000, "cachedInputPerMillion": 10000, "outputPerMillion": 500000}, "gpt-image-2.6-flare": {"inputPerMillion": 5000000, "cachedInputPerMillion": 1250000, "outputPerMillion": 30000000}, "gpt-image-2.6-sunburst": {"inputPerMillion": 5000000, "cachedInputPerMillion": 1250000, "outputPerMillion": 30000000}, "text-embedding-3-small": {"inputPerMillion": 20000}, "gpt-transcribe": {"perMinute": 4500}}')
ON CONFLICT ("key") DO NOTHING;
