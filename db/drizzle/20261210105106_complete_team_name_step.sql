-- Teams that exist before the team-name onboarding step was added already have
-- a name, so the step is completed for them, recorded under their first member.
INSERT INTO "completed_onboarding_steps" ("user_id", "team_id", "step_id")
SELECT DISTINCT ON ("team_id") "user_id", "team_id", 'core.team-name'
FROM "team_members"
ORDER BY "team_id", "created_at"
ON CONFLICT DO NOTHING;
