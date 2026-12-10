<?php
declare(strict_types=1);

namespace RaceWorks\Core;

/**
 * Roles and what each one may do.
 *
 * A user's role is per team (team_members.role), so the same person can be an
 * owner of their own team and a viewer on someone else's. Permissions live in
 * code rather than the database while the list is short; ShopWorks' admin
 * screen for editing permissions is a good model if that ever changes.
 */
final class Perm {
	public const ROLES = [
		'owner' => 'Owner',
		'admin' => 'Admin',
		'manager' => 'Team manager',
		'engineer' => 'Engineer',
		'crew' => 'Crew',
		'viewer' => 'Viewer',
	];

	public const DESCRIPTIONS = [
		'view' => 'See events, cars, parts, people and strategy',
		'core.edit' => 'Edit events, cars, tracks, series and people',
		'people.private' => 'See and edit private person data (allergies, travel ID and loyalty numbers)',
		'garage.edit' => 'Add parts, install and remove them, enter tread readings and sessions',
		'setups.edit' => 'Record setups and setup changes, edit setup sheet templates',
		'jobs.edit' => 'Create job lists, add jobs and check them off',
		'logistics.edit' => 'Edit rosters, travel, lodging, schedule, meals and the event doc',
		'strategy.edit' => 'Create strategy plans and take control of the live lap log',
		'notes.add' => 'Write event notes (issues, suggestions, things learned) and mark them reviewed',
		'import.run' => 'Import CSV files',
		'team.manage' => 'Manage team settings and user accounts',
	];

	private const GRANTS = [
		'owner' => ['*'],
		'admin' => ['*'],
		'manager' => ['view', 'core.edit', 'people.private', 'logistics.edit', 'garage.edit', 'jobs.edit', 'notes.add', 'import.run'],
		'engineer' => ['view', 'core.edit', 'garage.edit', 'setups.edit', 'jobs.edit', 'logistics.edit', 'strategy.edit', 'notes.add', 'import.run'],
		'crew' => ['view', 'garage.edit', 'setups.edit', 'jobs.edit', 'notes.add'],
		'viewer' => ['view'],
	];

	/** A role's rank, highest first in ROLES: viewer 0 up to owner 5. Null for a name that is no role. */
	public static function rank(?string $role): ?int {
		$i = array_search($role, array_keys(self::ROLES), true);
		return $i === false ? null : count(self::ROLES) - 1 - $i;
	}

	public static function roleCan(?string $role, string $permission): bool {
		$grants = self::GRANTS[$role ?? ''] ?? [];
		return in_array('*', $grants, true) || in_array($permission, $grants, true);
	}

	/** @return string[] permissions the role holds, for the members screen. */
	public static function forRole(string $role): array {
		$grants = self::GRANTS[$role] ?? [];
		return in_array('*', $grants, true) ? array_keys(self::DESCRIPTIONS) : $grants;
	}
}
