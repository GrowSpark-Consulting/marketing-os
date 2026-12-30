-- Broadcasts (D39, 30 Dec 2026): an Owner or Admin confirms a summary first; an Editor's always waits; the AI's waits, on
-- Autopilot it runs within its limits. Budgets keep their row: raises and cuts are told apart by the spend guardrails (D27).
UPDATE "action_policies"
  SET "rules" = '{"manual": {"owner": "confirm", "admin": "confirm", "editor": "approval", "ai": "approval", "system": "approval"}, "assist": {"owner": "confirm", "admin": "confirm", "editor": "approval", "ai": "approval", "system": "approval"}, "autopilot": {"owner": "confirm", "admin": "confirm", "editor": "approval", "ai": "within_limits", "system": "approval"}}',
      "updated_at" = CURRENT_TIMESTAMP
  WHERE "action_type" IN ('whatsapp.broadcast', 'email.broadcast');
