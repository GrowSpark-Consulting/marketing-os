-- D48: a campaign's planned start that an Owner or Admin paused or cancelled is started again only by an Owner or Admin.

-- AlterEnum
ALTER TYPE "campaign_hold_kind" ADD VALUE 'start_stopped';

INSERT INTO "action_policies" ("id", "action_type", "label", "group", "recent_login", "position", "rules") VALUES
  ('01a2c200-0000-7d39-9a00-00000000001d', 'meta.campaign.restart_stopped', 'Start a campaign again after an Owner or Admin stopped its planned start', 'ads', false, 65,
   '{"manual": {"owner": "runs", "admin": "runs", "editor": "never", "ai": "never", "system": "never"}, "assist": {"owner": "runs", "admin": "runs", "editor": "never", "ai": "never", "system": "never"}, "autopilot": {"owner": "runs", "admin": "runs", "editor": "never", "ai": "never", "system": "never"}}')
ON CONFLICT ("action_type") DO NOTHING;
