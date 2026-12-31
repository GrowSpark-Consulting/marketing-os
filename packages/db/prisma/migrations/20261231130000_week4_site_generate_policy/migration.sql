-- Week 4 day 24 (Developer B): the rule of the gateway action `site.generate` (D39). It only writes a draft, like
-- `brain.write_field`: everyone who may edit drafts runs it, the AI too. Publishing stays `site.publish`.
INSERT INTO "action_policies" ("id", "action_type", "label", "group", "recent_login", "position", "rules") VALUES
  ('01a2c200-0000-7d39-9a00-00000000001d', 'site.generate', 'Write a website draft with AI', 'website', false, 290,
   '{"manual": {"owner": "runs", "admin": "runs", "editor": "runs", "ai": "runs", "system": "runs"}, "assist": {"owner": "runs", "admin": "runs", "editor": "runs", "ai": "runs", "system": "runs"}, "autopilot": {"owner": "runs", "admin": "runs", "editor": "runs", "ai": "runs", "system": "runs"}}')
ON CONFLICT ("action_type") DO NOTHING;
