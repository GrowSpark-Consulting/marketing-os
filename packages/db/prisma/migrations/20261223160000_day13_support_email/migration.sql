-- Day 13 (D23): the support address shown on Meta's data-deletion status page
-- (contracts SUPPORT_EMAIL_SETTING). Proposed address, pending confirmation by Raja; change it with
-- a later migration, never by editing this one.
INSERT INTO "platform_settings" ("id", "key", "value") VALUES
  ('01a2b0c4-5e00-7d13-9a00-5c0b2e1d4a11', 'support.email', '"mccarthylabs.sg@gmail.com"')
ON CONFLICT ("key") DO NOTHING;
