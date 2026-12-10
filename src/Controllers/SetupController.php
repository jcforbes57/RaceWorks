<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Auth;
use RaceWorks\Core\Config;
use RaceWorks\Core\Migrator;
use RaceWorks\Core\Perm;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;
use RaceWorks\Core\Uuid;
use RaceWorks\Core\View;

/**
 * First-run setup and database updates.
 *
 * Setup is protected by a "setup code": the last 6 characters of app_key in
 * config.php. Only someone who can edit files on the server knows it, so a
 * stranger who finds the site before you finish setup can't claim it.
 */
final class SetupController {
	/** Shown until config/config.php exists and has an app key. */
	public static function noConfig(Request $request): Response {
		$html = View::render('setup/no_config', [
			'title' => 'Set up RaceWorks',
			'checks' => self::checks(),
			'key' => bin2hex(random_bytes(32)),
			'configExists' => Config::loaded(),
			'base' => base_path(),
		], 'layout_bare');
		return new Response($html, 503);
	}

	public static function dbError(Request $request, \PDOException $e): Response {
		$html = View::render('setup/db_error', [
			'title' => 'Database connection failed',
			'detail' => config('debug') ? $e->getMessage() : 'Error code ' . $e->getCode(),
			'checks' => self::checks(),
		], 'layout_bare');
		return new Response($html, 503);
	}

	/** Server requirements, each with a hint for fixing it in cPanel. */
	public static function checks(): array {
		$logs = RW_ROOT . '/storage/logs';
		return [
			['PHP 8.1 or newer', PHP_VERSION_ID >= 80100, 'This server runs PHP ' . PHP_VERSION . '. cPanel → MultiPHP Manager switches versions.'],
			['pdo_mysql extension', extension_loaded('pdo_mysql'), 'cPanel → Select PHP Version → Extensions: tick pdo_mysql (or nd_pdo_mysql).'],
			['openssl extension', extension_loaded('openssl'), 'Encrypts travel ID and loyalty numbers. cPanel → Select PHP Version → Extensions.'],
			['mbstring extension', extension_loaded('mbstring'), 'cPanel → Select PHP Version → Extensions: tick mbstring.'],
			['storage/logs is writable', is_dir($logs) && is_writable($logs), 'cPanel File Manager → storage/logs → Permissions 755.'],
		];
	}

	/** GET/POST /setup — create the first team and owner account. */
	public function install(Request $request, Migrator $migrator): Response {
		if ($request->path !== '/setup') {
			return redirect('/setup');
		}
		$errors = [];
		$values = [
			'team_name' => '',
			'timezone' => 'America/New_York',
			'distance_unit' => 'mi',
			'name' => '',
			'email' => '',
		];

		if ($request->isPost()) {
			if (!\RaceWorks\Core\Csrf::verify($request->post('_csrf'))) {
				$errors['_form'] = 'The form expired. Please try again.';
			}
			foreach ($values as $key => $_) {
				$values[$key] = $request->str($key);
			}
			$code = $request->str('setup_code');
			$password = (string) $request->post('password', '');

			if (!hash_equals(substr(app_key(), -6), $code)) {
				$errors['setup_code'] = 'That is not the last 6 characters of app_key in config/config.php.';
			}
			if ($values['team_name'] === '') {
				$errors['team_name'] = 'Team name is required.';
			}
			if (!isset(Time::zoneOptions()[$values['timezone']])) {
				$errors['timezone'] = 'Choose a time zone.';
			}
			if (!isset(Units::DISTANCE[$values['distance_unit']])) {
				$errors['distance_unit'] = 'Choose miles or kilometres.';
			}
			if ($values['name'] === '') {
				$errors['name'] = 'Your name is required.';
			}
			if (!filter_var($values['email'], FILTER_VALIDATE_EMAIL)) {
				$errors['email'] = 'Enter a valid email address.';
			}
			if (strlen($password) < 10) {
				$errors['password'] = 'Use at least 10 characters.';
			} elseif ($password !== $request->post('password_confirm')) {
				$errors['password_confirm'] = 'The passwords do not match.';
			}

			if (!$errors) {
				$migrator->migrate();
				$teamId = self::createTeam($values['team_name'], $values['timezone'], $values['distance_unit']);
				$userId = Uuid::v7();
				$now = gmdate('Y-m-d H:i:s');
				db()->insert('users', [
					'id' => $userId,
					'email' => strtolower($values['email']),
					'name' => $values['name'],
					'password_hash' => password_hash($password, PASSWORD_DEFAULT),
					'is_site_admin' => 1,   // whoever installs RaceWorks runs it: they can add more teams (/admin)
					'created_at' => $now,
					'updated_at' => $now,
				]);
				db()->insert('team_members', [
					'id' => Uuid::v7(),
					'team_id' => $teamId,
					'user_id' => $userId,
					'role' => 'owner',
					'created_at' => $now,
					'updated_at' => $now,
				]);
				Auth::startSession($request, $userId, $teamId);
				flash('Welcome to RaceWorks. Start by adding a track, a car and your crew.');
				return redirect('/');
			}
		}

		$html = View::render('setup/install', [
			'title' => 'Set up RaceWorks',
			'values' => $values,
			'errors' => $errors,
			'pending' => $migrator->pending(),
			'checks' => self::checks(),
		], 'layout_bare');
		return new Response($html);
	}

	/**
	 * Create a team with sensible starting data: the three standard part types
	 * and starter text blocks for the event doc.
	 */
	public static function createTeam(string $name, string $timezone, string $distanceUnit, ?string $teamId = null): string {
		$teamId ??= Uuid::v7();
		$now = gmdate('Y-m-d H:i:s');
		db()->insert('teams', [
			'id' => $teamId,
			'name' => $name,
			'timezone' => $timezone,
			'distance_unit' => $distanceUnit,
			'base_name' => 'Shop',
			'created_at' => $now,
			'updated_at' => $now,
		]);
		$types = [
			['Tire', 'tire', 10],
			['Brake disc', 'brake_disc', 20],
			['Brake pad', 'brake_pad', 30],
		];
		foreach ($types as [$typeName, $category, $order]) {
			db()->insert('part_types', [
				'id' => Uuid::v7(),
				'team_id' => $teamId,
				'name' => $typeName,
				'category' => $category,
				'positions' => 'FL,FR,RL,RR',
				'sort_order' => $order,
				'created_at' => $now,
				'updated_at' => $now,
			]);
		}
		$blocks = [
			['attire', 'Attire', "Describe team uniforms and what to wear in the paddock.\n\n**Long pants and closed-toe shoes are required in the pit lane for everyone.**", 10],
			['safety', 'Personal safety gear', "All drivers and any crew involved in fueling must wear the specified protective gear:\n\n- Helmet: full face with visor. Crew may substitute an open-face helmet where the rules allow.\n- Suit: fire-retardant suit rated FIA 8856-2000 (or later) or SFI 3.2A/5 or higher, in good condition.\n- Balaclava: SFI 3.3 or FIA 8856-2000 for fueling and fire-bottle crew.\n- Gloves and shoes: SFI 3.3/5 or FIA 8856-2000 for drivers and fueling crew.\n- Socks: SFI 3.3 or FIA 8856-2000 for drivers and fueling crew.\n- Drivers: FIA 8858 or SFI 38.1 head and neck restraint with in-date certification.\n\nCheck the series rule book for the current requirements.", 20],
			['food', 'Food & drinks', 'List the drinks and snacks you will have at the track, and ask the crew for requests.', 30],
		];
		foreach ($blocks as [$key, $title, $body, $order]) {
			db()->insert('text_blocks', [
				'id' => Uuid::v7(),
				'team_id' => $teamId,
				'block_key' => $key,
				'title' => $title,
				'body' => $body,
				'sort_order' => $order,
				'created_at' => $now,
				'updated_at' => $now,
			]);
		}
		return $teamId;
	}

	/** Shown to everyone while migrations are waiting to run. */
	public function maintenance(Request $request, array $pending): Response {
		$html = View::render('setup/maintenance', [
			'title' => 'Database update needed',
			'pending' => $pending,
			'canRun' => Auth::can('team.manage'),
		], 'layout_bare');
		return new Response($html, 503);
	}

	public function migrateForm(Request $request): string {
		$migrator = new Migrator(db(), RW_ROOT . '/migrations');
		return View::render('setup/maintenance', [
			'title' => 'Database updates',
			'pending' => $migrator->pending(),
			'applied' => $migrator->applied(),
			'canRun' => true,
		], 'layout_bare');
	}

	public function migrate(Request $request): Response {
		$migrator = new Migrator(db(), RW_ROOT . '/migrations');
		try {
			$done = $migrator->migrate();
		} catch (\RuntimeException $e) {
			flash($e->getMessage(), 'warn');
			return redirect('/');
		}
		flash($done ? 'Applied: ' . implode(', ', $done) : 'The database was already up to date.');
		return redirect('/');
	}

	/** Used by the members screen: role names for selects. */
	public static function roleOptions(): array {
		return Perm::ROLES;
	}
}
