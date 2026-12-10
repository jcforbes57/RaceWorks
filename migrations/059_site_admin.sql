-- 059_site_admin.sql — RaceWorks admins: a level above the teams.
--
-- Roles (team_members.role) are per team. A site admin is a property of the
-- account instead: it may see every team and create new ones with their first
-- owner (/admin), whether or not it belongs to them. It grants nothing inside
-- a team; to work in one, the admin is a member like anyone else.
--
-- Until now an install held one team, so its owners are the site admins.

ALTER TABLE users ADD COLUMN is_site_admin TINYINT(1) NOT NULL DEFAULT 0 AFTER is_active;

UPDATE users u
	JOIN team_members m ON m.user_id = u.id AND m.role = 'owner'
	JOIN (SELECT id FROM teams ORDER BY created_at, id LIMIT 1) first_team ON first_team.id = m.team_id
SET u.is_site_admin = 1;
