<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Bridge;
use RaceWorks\Core\Auth;
use RaceWorks\Core\Crypto;
use RaceWorks\Core\Form;
use RaceWorks\Core\HttpException;
use RaceWorks\Core\Perm;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;
use RaceWorks\Core\Uuid;
use RaceWorks\Lookup;
use RaceWorks\Members;
use RaceWorks\Resources;
use RaceWorks\Telemetry;

final class SettingsController {
	private const ENTITY_LABELS = [
		'tracks' => 'track', 'track_layouts' => 'layout', 'people' => 'person', 'person_private' => 'private details',
		'person_loyalty' => 'loyalty number', 'assets' => 'vehicle', 'series' => 'series', 'events' => 'event',
		'event_entries' => 'car entry', 'event_assignments' => 'roster spot', 'track_sessions' => 'session',
		'part_types' => 'part type', 'parts' => 'part', 'part_sets' => 'set', 'part_set_members' => 'set member',
		'installations' => 'installation', 'wear_readings' => 'wear reading', 'event_links' => 'link',
		'text_blocks' => 'text block', 'travel_legs' => 'travel leg', 'lodgings' => 'lodging',
		'lodging_guests' => 'room assignment', 'event_days' => 'day', 'schedule_items' => 'schedule item',
		'meals' => 'meal', 'strategy_plans' => 'run sheet', 'strategy_laps' => 'lap', 'teams' => 'team settings', 'telemetry_keys' => 'telemetry key', 'car_streams' => 'car stream',
	];

	// ── Team settings ─────────────────────────────────────────────────────────

	private function teamFields(): array {
		return [
			'name' => ['label' => 'Team name', 'required' => true, 'max' => 120],
			'short_name' => ['label' => 'Short name', 'max' => 20, 'help' => 'Shown in the top bar, e.g. BFR'],
			'timezone' => ['label' => 'Home time zone', 'type' => 'select', 'options' => Time::zoneOptions(), 'required' => true],
			'distance_unit' => ['label' => 'Distances in', 'type' => 'select', 'options' => Units::DISTANCE],
			'tread_unit' => ['label' => 'Tread and thickness in', 'type' => 'select', 'options' => Units::TREAD],
			'fuel_unit' => ['label' => 'Fuel in', 'type' => 'select', 'options' => Units::FUEL],
			'weight_unit' => ['label' => 'Weights in', 'type' => 'select', 'options' => Units::WEIGHT,
				'help' => 'Fuel jug weights. Pounds also shows jug sizes in gallons and density in lb/gal.'],
			'pressure_unit' => ['label' => 'Tire pressures in', 'type' => 'select', 'options' => Units::PRESSURE],
			'temp_unit' => ['label' => 'Tire temperatures in', 'type' => 'select', 'options' => Units::TEMPERATURE],
			'fuel_density_kg_l' => ['label' => 'Fuel density', 'type' => 'density', 'decimals' => 3, 'required' => true,
				'help' => 'Turns jug weights into fuel. Each event can override it.'],
			'base_name' => ['label' => 'Home base name', 'max' => 120, 'placeholder' => 'Shop'],
			'base_address' => ['label' => 'Home base address', 'max' => 255],
			'logo_url' => ['label' => 'Team logo', 'type' => 'upload', 'wide' => true, 'help' => 'Shown on the team doc and the pit clock.'],
		];
	}

	public function team(Request $request): string {
		$fields = $this->teamFields();
		return view('settings/team', [
			'title' => 'Team settings',
			'fields' => $fields,
			'values' => Form::fromRow($fields, team(), form_ctx()),
			'errors' => [],
		]);
	}

	public function saveTeam(Request $request): Response|string {
		$fields = $this->teamFields();
		$errors = [];
		$data = Form::parse($fields, $request->allPost(), form_ctx(), $errors);
		if ($errors) {
			return view('settings/team', ['title' => 'Team settings', 'fields' => $fields, 'values' => $request->allPost(), 'errors' => $errors]);
		}
		$before = team();
		$changes = [];
		foreach ($data as $key => $value) {
			if ((string) ($before[$key] ?? '') !== (string) ($value ?? '')) {
				$changes[$key] = [$before[$key] ?? null, $value];
			}
		}
		if ($changes) {
			$data['updated_at'] = gmdate('Y-m-d H:i:s');
			db()->update('teams', $data, ['id' => Auth::teamId()]);
			scope()->audit('teams', Auth::teamId(), 'update', $changes);
		}
		flash('Team settings saved.');
		return redirect('/settings');
	}

	// ── Members ───────────────────────────────────────────────────────────────

	public function members(Request $request, ?array $notice = null): string {
		$members = db()->all(
			"SELECT m.*, u.email, u.name, u.last_login_at, u.is_active, p.first_name, p.last_name
			 FROM team_members m
			 JOIN users u ON u.id = m.user_id
			 LEFT JOIN people p ON p.id = m.person_id
			 WHERE m.team_id = :team ORDER BY u.name",
			['team' => Auth::teamId()],
		);
		usort($members, fn ($x, $y) => Perm::rank($y['role']) <=> Perm::rank($x['role']));   // highest role first, by name within one
		$elsewhere = array_column(db()->all(
			'SELECT user_id, COUNT(*) AS n FROM team_members WHERE team_id <> :team AND user_id IN (SELECT user_id FROM team_members WHERE team_id = :team2) GROUP BY user_id',
			['team' => Auth::teamId(), 'team2' => Auth::teamId()],
		), 'n', 'user_id');
		foreach ($members as &$m) {
			$m['can_change'] = Members::canManage(Auth::role(), $m['role']);
			$m['can_reset'] = Members::canManage(Auth::role(), $m['role'], ($elsewhere[$m['user_id']] ?? 0) > 0, true);
		}
		unset($m);
		return view('settings/members', [
			'title' => 'Members',
			'members' => $members,
			'people' => Lookup::people(),
			'roles' => $this->assignableRoles(),
			'notice' => $notice,
		]);
	}

	public function addMember(Request $request): Response|string {
		$email = strtolower($request->str('email'));
		$name = $request->str('name');
		$role = $request->str('role');
		$personId = $request->str('person_id');
		if (!filter_var($email, FILTER_VALIDATE_EMAIL) || !isset($this->assignableRoles()[$role])) {
			flash('Enter an email address and choose a role.', 'error');
			return redirect('/settings/members');
		}
		if ($personId !== '' && scope()->find('people', $personId) === null) {
			$personId = '';
		}

		$user = null;
		$tempPassword = null;
		$early = db()->transaction(function () use ($email, $name, $role, $personId, &$user, &$tempPassword) {
			$user = db()->one('SELECT * FROM users WHERE email = :email FOR UPDATE', ['email' => $email]);
			$now = gmdate('Y-m-d H:i:s');
			if ($user === null) {
				if ($name === '') {
					flash('Enter a name for the new account.', 'error');
					return redirect('/settings/members');
				}
				$tempPassword = self::tempPassword();
				$userId = Uuid::v7();
				db()->insert('users', [
					'id' => $userId,
					'email' => $email,
					'name' => $name,
					'password_hash' => password_hash($tempPassword, PASSWORD_DEFAULT),
					'force_password_change' => 1,
					'created_at' => $now,
					'updated_at' => $now,
				]);
			} else {
				$userId = $user['id'];
				$already = db()->value('SELECT id FROM team_members WHERE team_id = :team AND user_id = :user', ['team' => Auth::teamId(), 'user' => $userId]);
				if ($already) {
					flash($email . ' is already a member.', 'warn');
					return redirect('/settings/members');
				}
				// An account on another team is theirs to bring across, not ours to attach.
				if ($this->otherTeams($userId) > 0) {
					flash('That person already has an account. Ask them to join.', 'error');
					return redirect('/settings/members');
				}
				// An account on no team may still be known to the admin who last held it: it comes over with a new
				// password, as if it were created now, and its devices are signed out.
				$tempPassword = self::tempPassword();
				db()->update('users', [
					'password_hash' => password_hash($tempPassword, PASSWORD_DEFAULT),
					'force_password_change' => 1,
					'updated_at' => $now,
				], ['id' => $userId]);
				db()->run('UPDATE user_sessions SET revoked_at = :now WHERE user_id = :user AND revoked_at IS NULL', ['now' => $now, 'user' => $userId]);
			}
			$memberId = Uuid::v7();
			db()->insert('team_members', [
				'id' => $memberId,
				'team_id' => Auth::teamId(),
				'user_id' => $userId,
				'role' => $role,
				'person_id' => $personId !== '' ? $personId : null,
				'created_at' => $now,
				'updated_at' => $now,
			]);
			scope()->audit('team_members', $memberId, 'create', ['email' => $email, 'role' => $role] + ($user === null ? [] : ['password' => 'reset']));
			return null;
		});
		if ($early !== null) {
			return $early;
		}
		// Shown once, on this page, never stored in plain text or sent in a cookie.
		return $this->members($request, [
			'email' => $email,
			'password' => $tempPassword,
			'text' => ($user === null ? 'Account created.' : 'Account added with a new password; its old one no longer works.') . ' Give them this temporary password; they must change it when they first sign in.',
		]);
	}

	public function updateMember(Request $request, string $id): Response {
		$member = $this->manageable($id);
		$role = $request->str('role');
		$personId = $request->str('person_id');
		if (!isset($this->assignableRoles()[$role])) {
			throw new HttpException(403, 'You cannot give that role.');
		}
		if ($member['role'] === 'owner' && $role !== 'owner' && $this->ownerCount() <= 1) {
			flash('A team needs at least one owner.', 'error');
			return redirect('/settings/members');
		}
		if ($personId !== '' && scope()->find('people', $personId) === null) {
			$personId = '';
		}
		db()->update('team_members', [
			'role' => $role,
			'person_id' => $personId !== '' ? $personId : null,
			'updated_at' => gmdate('Y-m-d H:i:s'),
		], ['id' => $id, 'team_id' => Auth::teamId()]);
		scope()->audit('team_members', $id, 'update', ['role' => [$member['role'], $role]]);
		flash('Member updated.');
		return redirect('/settings/members');
	}

	public function resetPassword(Request $request, string $id): Response|string {
		$member = $this->manageable($id, true);
		$temp = self::tempPassword();
		db()->update('users', [
			'password_hash' => password_hash($temp, PASSWORD_DEFAULT),
			'force_password_change' => 1,
			'updated_at' => gmdate('Y-m-d H:i:s'),
		], ['id' => $member['user_id']]);
		db()->run('UPDATE user_sessions SET revoked_at = :now WHERE user_id = :user AND revoked_at IS NULL', ['now' => gmdate('Y-m-d H:i:s'), 'user' => $member['user_id']]);
		scope()->audit('team_members', $id, 'update', ['password' => 'reset']);
		return $this->members($request, [
			'email' => $member['email'],
			'password' => $temp,
			'text' => 'Password reset and their devices signed out. Give them this temporary password.',
		]);
	}

	public function removeMember(Request $request, string $id): Response {
		$member = $this->manageable($id);
		if ($member['user_id'] === Auth::userId()) {
			flash('You can\'t remove yourself.', 'error');
			return redirect('/settings/members');
		}
		if ($member['role'] === 'owner' && $this->ownerCount() <= 1) {
			flash('A team needs at least one owner.', 'error');
			return redirect('/settings/members');
		}
		db()->delete('team_members', ['id' => $id, 'team_id' => Auth::teamId()]);
		scope()->audit('team_members', $id, 'delete', ['email' => $member['email'], 'role' => $member['role']]);
		flash($member['email'] . ' removed from the team.');
		return redirect('/settings/members');
	}

	private function member(string $id): array {
		$member = db()->one(
			'SELECT m.*, u.email FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.id = :id AND m.team_id = :team',
			['id' => $id, 'team' => Auth::teamId()],
		);
		if ($member === null) {
			throw new HttpException(404);
		}
		return $member;
	}

	/**
	 * A member of this team the caller may change, remove or (reset) reset the password of (Members::canManage), else a 403.
	 * Strict rank means nobody resets their own password here: that is the account page, which asks for the current one.
	 */
	private function manageable(string $id, bool $reset = false): array {
		$member = $this->member($id);
		$elsewhere = $reset && $this->otherTeams($member['user_id']) > 0;
		if (!Members::canManage(Auth::role(), $member['role'], $elsewhere, $reset)) {
			throw new HttpException(403, 'You can\'t manage this member.');
		}
		return $member;
	}

	/** How many other teams an account belongs to. */
	private function otherTeams(string $userId): int {
		return (int) db()->value('SELECT COUNT(*) FROM team_members WHERE user_id = :user AND team_id <> :team', ['user' => $userId, 'team' => Auth::teamId()]);
	}

	private function ownerCount(): int {
		return (int) db()->value("SELECT COUNT(*) FROM team_members WHERE team_id = :team AND role = 'owner'", ['team' => Auth::teamId()]);
	}

	/** Only owners can make more owners. */
	private function assignableRoles(): array {
		$roles = Perm::ROLES;
		if (Auth::role() !== 'owner') {
			unset($roles['owner']);
		}
		return $roles;
	}

	/** Readable temporary password, e.g. "kite-7392-rally". */
	public static function tempPassword(): string {
		$words = ['apex', 'brake', 'chicane', 'draft', 'esses', 'flag', 'grid', 'hairpin', 'kerb', 'lap', 'pit', 'rally', 'slick', 'stint', 'tow', 'wing'];
		return $words[random_int(0, count($words) - 1)] . '-' . random_int(1000, 9999) . '-' . $words[random_int(0, count($words) - 1)];
	}

	// ── Doc text defaults ─────────────────────────────────────────────────────

	public function blocks(Request $request): string {
		$blocks = scope()->all('SELECT * FROM text_blocks WHERE team_id = :team_id AND event_id IS NULL AND series_id IS NULL ORDER BY sort_order, title');
		return view('settings/blocks', [
			'title' => 'Doc text',
			'blocks' => $blocks,
			'keys' => Resources::blockKeys(),
		]);
	}

	// ── Telemetry keys ────────────────────────────────────────────────────────

	private const NEW_KEY_COOKIE = 'rw_new_tkey';

	/** Keys the podium-tap bridge uses to send telemetry. See Telemetry.php. */
	public function telemetryKeys(Request $request): string {
		$bridge = new Bridge(scope());
		return view('settings/telemetry', [
			'title' => 'Telemetry keys',
			'keys' => scope()->all('SELECT id, name, last_used_at, revoked_at, created_at FROM telemetry_keys WHERE team_id = :team_id ORDER BY revoked_at IS NOT NULL, created_at DESC'),
			'notice' => $this->takeNewKey(),
			'baseUrl' => rtrim(DocController::absoluteUrl('/'), '/'),
			'reports' => $bridge->reports(),
			'cookiePastedAt' => $bridge->pendingCookiePastedAt(),
			'bridgeChoice' => Bridge::active(scope()),
		]);
	}

	public function addTelemetryKey(Request $request): Response {
		$name = mb_substr($request->str('name'), 0, 80);
		if ($name === '') {
			flash('Name the key after where it will be used, e.g. "Telemetry server".', 'error');
			return redirect('/settings/telemetry');
		}
		$raw = Telemetry::newKey();
		$id = scope()->insert('telemetry_keys', ['name' => $name, 'key_hash' => Telemetry::keyHash($raw)], false);
		scope()->audit('telemetry_keys', $id, 'create', ['name' => $name]);
		// The raw key rides to the next page once, encrypted, so a refresh of
		// that page can't make another key. Only its hash is stored.
		if (!headers_sent() && PHP_SAPI !== 'cli') {
			setcookie(self::NEW_KEY_COOKIE, (string) Crypto::encrypt((string) json_encode(['name' => $name, 'key' => $raw])), [
				'expires' => time() + 60,
				'path' => cookie_path(),
				'secure' => is_https(),
				'httponly' => true,
				'samesite' => 'Strict',
			]);
		}
		return redirect('/settings/telemetry');
	}

	/** The key made by the POST just before, once; null on any later view. */
	private function takeNewKey(): ?array {
		$raw = $_COOKIE[self::NEW_KEY_COOKIE] ?? null;
		if (!is_string($raw)) {
			return null;
		}
		if (!headers_sent() && PHP_SAPI !== 'cli') {
			setcookie(self::NEW_KEY_COOKIE, '', ['expires' => time() - 3600, 'path' => cookie_path()]);
		}
		$data = json_decode((string) Crypto::decrypt($raw), true);
		return is_array($data) && isset($data['key'], $data['name']) ? $data : null;
	}

	/** The Podium sign-in (podium_refresh_token) for the bridge to collect on its next poll. */
	public function podiumCookie(Request $request): Response {
		// Tolerate the whole "podium_refresh_token=…;" pair as copied from a Cookie header.
		$value = trim(preg_replace('/^\s*podium_refresh_token=/', '', $request->str('cookie')), " \t\n\r;\"");
		if ($value === '' || strlen($value) > 4000 || preg_match('/[\s;]/', $value)) {
			flash('Paste just the value after podium_refresh_token= from the cookie header.', 'error');
			return redirect('/settings/telemetry');
		}
		(new Bridge(scope()))->setCookie($value);
		flash('Podium sign-in saved. The bridge picks it up on its next check (within a minute) and it is deleted from here once it has.');
		return redirect('/settings/telemetry');
	}

	public function pickBridge(Request $request): Response {
		$id = $request->str('bridge_id');
		$known = $id === '' ? true : scope()->value('SELECT COUNT(*) FROM bridge_reports WHERE team_id = :team_id AND bridge_id = :b', ['b' => $id]) > 0;
		if (!$known) {
			flash('That bridge has not reported to this team.', 'error');
			return redirect('/settings/telemetry');
		}
		(new Bridge(scope()))->pick($id === '' ? null : $id);
		scope()->audit('teams', Auth::teamId(), 'update', ['preferred_bridge_id' => $id === '' ? null : $id]);
		flash($id === '' ? 'Bridge: automatic. Every install works.' : 'Bridge picked. The others stand by.');
		return redirect('/settings/telemetry');
	}

	public function revokeTelemetryKey(Request $request, string $id): Response {
		$key = scope()->findOrFail('telemetry_keys', $id);
		if ($key['revoked_at'] === null) {
			scope()->update('telemetry_keys', $id, ['revoked_at' => gmdate('Y-m-d H:i:s')]);
		}
		flash('Key revoked. Anything still sending with it is refused from now on.');
		return redirect('/settings/telemetry');
	}

	// ── Change log ────────────────────────────────────────────────────────────

	public function history(Request $request): string {
		$type = $request->str('type');
		$params = [];
		$where = '';
		if ($type !== '' && isset(self::ENTITY_LABELS[$type])) {
			$where = ' AND a.entity_type = :type';
			$params['type'] = $type;
		}
		$rows = scope()->all(
			"SELECT a.*, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
			 WHERE a.team_id = :team_id {$where} ORDER BY a.created_at DESC LIMIT 300",
			$params,
		);
		return view('settings/history', [
			'title' => 'Change log',
			'rows' => $rows,
			'type' => $type,
			'types' => self::ENTITY_LABELS,
		]);
	}

	/** "added track VIR", "changed event: status, notes" */
	public static function describe(array $audit): string {
		$label = self::ENTITY_LABELS[$audit['entity_type']] ?? $audit['entity_type'];
		$changes = json_decode((string) $audit['changes'], true) ?: [];
		$name = '';
		foreach (['name', 'title', 'serial', 'nickname', 'label', 'email', 'first_name'] as $key) {
			$value = $changes[$key] ?? null;
			if (is_string($value) && $value !== '' && $value !== '[private]') {
				$name = $value;
				if ($key === 'first_name' && !empty($changes['last_name']) && is_string($changes['last_name'])) {
					$name .= ' ' . $changes['last_name'];
				}
				break;
			}
		}
		return match ($audit['action']) {
			'create' => 'added ' . $label . ($name !== '' ? ' ' . $name : ''),
			'delete' => 'deleted ' . $label . ($name !== '' ? ' ' . $name : ''),
			default => 'changed ' . $label . ($changes ? ': ' . implode(', ', array_map(fn ($k) => str_replace('_', ' ', (string) $k), array_slice(array_keys($changes), 0, 4))) : ''),
		};
	}
}
