<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Auth;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;
use RaceWorks\Core\Uuid;

/**
 * RaceWorks admin: the level above the teams (users.is_site_admin, migration 059).
 *
 * Everything else in RaceWorks runs inside one team (scope()). These pages don't: they list every team and create
 * new ones, each with its first owner, who then runs the team from Settings like any owner. Being a RaceWorks admin
 * grants nothing inside a team; to work in one, the admin is a member of it like anyone else.
 */
final class AdminController {
	public function teams(Request $request): string {
		return view('admin/teams', [
			'title' => 'Teams',
			'nav' => 'admin',
			'teams' => db()->all(
				'SELECT t.id, t.name, t.short_name, t.created_at,
					(SELECT COUNT(*) FROM team_members m WHERE m.team_id = t.id) AS member_count,
					(SELECT GROUP_CONCAT(u.name ORDER BY u.name SEPARATOR \', \') FROM team_members m JOIN users u ON u.id = m.user_id
						WHERE m.team_id = t.id AND m.role = \'owner\') AS owners,
					(SELECT m.role FROM team_members m WHERE m.team_id = t.id AND m.user_id = :me) AS my_role,
					(SELECT MAX(s.last_seen_at) FROM user_sessions s WHERE s.team_id = t.id) AS last_seen_at
				 FROM teams t ORDER BY t.name',
				['me' => Auth::userId()],
			),
		]);
	}

	/** New team and its first owner. GET shows the form; POST makes them, then shows the owner's sign-in once. */
	public function newTeam(Request $request): Response|string {
		$values = [
			'team_name' => '',
			'short_name' => '',
			'timezone' => Auth::team()['timezone'] ?? 'America/New_York',
			'distance_unit' => Auth::team()['distance_unit'] ?? 'mi',
			'owner_email' => '',
			'owner_name' => '',
			'add_me' => '',
		];
		$errors = [];
		if ($request->isPost()) {
			foreach ($values as $key => $_) {
				$values[$key] = $request->str($key);
			}
			$values['owner_email'] = strtolower($values['owner_email']);
			$errors = self::validate($values);
			if (!$errors) {
				$made = self::create($values, (string) Auth::userId());
				if (is_string($made)) {
					$errors['_form'] = $made;
				} else {
					flash('Team ' . $values['team_name'] . ' created.');
					return view('admin/team_made', ['title' => 'Team created', 'nav' => 'admin', 'made' => $made]);
				}
			}
		}
		return view('admin/team_form', [
			'title' => 'New team',
			'nav' => 'admin',
			'values' => $values,
			'errors' => $errors,
		]);
	}

	/** @return array<string, string> field => message; empty when the form can be saved. */
	public static function validate(array $v): array {
		$errors = [];
		if ($v['team_name'] === '') {
			$errors['team_name'] = 'Team name is required.';
		} elseif (mb_strlen($v['team_name']) > 120) {
			$errors['team_name'] = 'Use at most 120 characters.';
		}
		if (mb_strlen($v['short_name']) > 20) {
			$errors['short_name'] = 'Use at most 20 characters.';
		}
		if (!isset(Time::zoneOptions()[$v['timezone']])) {
			$errors['timezone'] = 'Choose a time zone.';
		}
		if (!isset(Units::DISTANCE[$v['distance_unit']])) {
			$errors['distance_unit'] = 'Choose miles or kilometres.';
		}
		if (!filter_var($v['owner_email'], FILTER_VALIDATE_EMAIL) || strlen($v['owner_email']) > 190) {
			$errors['owner_email'] = 'Enter the owner\'s email address.';
		}
		if (mb_strlen($v['owner_name']) > 120) {
			$errors['owner_name'] = 'Use at most 120 characters.';
		}
		return $errors;
	}

	/**
	 * Make the team (with the same starting data as the first one: SetupController::createTeam) and its owner.
	 *
	 * The owner is the account with that email if there is one: it keeps its password and finds the team in its
	 * team switcher. Otherwise a new account is made with a temporary password to change at first sign-in. With
	 * add_me, the admin making it joins as Admin (unless they are the owner).
	 *
	 * @return array{team_id: string, team_name: string, email: string, password: ?string}|string
	 *   what was made (password only for a new account), or why nothing was
	 */
	public static function create(array $v, string $adminUserId): array|string {
		return db()->transaction(function () use ($v, $adminUserId) {
			$taken = db()->value('SELECT id FROM teams WHERE LOWER(name) = LOWER(:name) FOR UPDATE', ['name' => $v['team_name']]);
			if ($taken) {
				return 'There is already a team called ' . $v['team_name'] . '.';
			}
			$owner = db()->one('SELECT id, name FROM users WHERE email = :email FOR UPDATE', ['email' => $v['owner_email']]);
			if ($owner === null && $v['owner_name'] === '') {
				return 'No account uses ' . $v['owner_email'] . ' yet: enter the owner\'s name to make one.';
			}

			$now = gmdate('Y-m-d H:i:s');
			$teamId = SetupController::createTeam($v['team_name'], $v['timezone'], $v['distance_unit']);
			if ($v['short_name'] !== '') {
				db()->update('teams', ['short_name' => $v['short_name']], ['id' => $teamId]);
			}

			$password = null;
			if ($owner === null) {
				$password = SettingsController::tempPassword();
				$ownerId = Uuid::v7();
				db()->insert('users', [
					'id' => $ownerId,
					'email' => $v['owner_email'],
					'name' => $v['owner_name'],
					'password_hash' => password_hash($password, PASSWORD_DEFAULT),
					'force_password_change' => 1,
					'created_at' => $now,
					'updated_at' => $now,
				]);
			} else {
				$ownerId = $owner['id'];
			}

			// The new team's change log starts with who made it and who runs it.
			$scope = new Scope(db(), $teamId, $adminUserId);
			$scope->audit('teams', $teamId, 'create', ['name' => $v['team_name']]);
			$members = [[$ownerId, 'owner', $v['owner_email']]];
			if ($v['add_me'] !== '' && $adminUserId !== $ownerId) {
				$members[] = [$adminUserId, 'admin', null];
			}
			foreach ($members as [$userId, $role, $email]) {
				$memberId = Uuid::v7();
				db()->insert('team_members', [
					'id' => $memberId,
					'team_id' => $teamId,
					'user_id' => $userId,
					'role' => $role,
					'created_at' => $now,
					'updated_at' => $now,
				]);
				$scope->audit('team_members', $memberId, 'create', array_filter(['email' => $email, 'role' => $role]));
			}
			return ['team_id' => $teamId, 'team_name' => $v['team_name'], 'email' => $v['owner_email'], 'password' => $password];
		});
	}
}
