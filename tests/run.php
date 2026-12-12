<?php
/**
 * tests/run.php — the PHP tests: pure rules first, then integration tests against a real MySQL/MariaDB database.
 *
 *     RW_TEST_STRICT=1 php tests/run.php
 *
 * tests/php/unit/*.php run first and need no database. Then, like ShopWorks' tests, it creates a scratch
 * database, runs every migration into it, exercises the code, and drops it. It never touches the app's own
 * database. Connection details come from RW_TEST_DB_HOST / RW_TEST_DB_USER / RW_TEST_DB_PASS (defaults:
 * 127.0.0.1, root, no password). The scratch database has a random name, so runs at the same time don't
 * collide.
 *
 * - No server reachable: SKIP and exit 0, or FAIL and exit 1 under RW_TEST_STRICT=1 (gate runs set it).
 * - A server that is reachable but won't create the scratch database: FAIL.
 * - Past RW_TEST_TIMEOUT_S (default 480) the run is killed and fails; the scratch database is dropped
 *   whichever way the run ends.
 * - The last line is "N passed, M failed".
 *
 * What it guards, most important first:
 *   - one team can never read or attach another team's records
 *   - part mileage is derived correctly from installs x sessions
 *   - private data is encrypted and tamper-evident
 *   - time zone, unit and duration conversions round-trip
 */

declare(strict_types=1);

require __DIR__ . '/../src/bootstrap.php';

use RaceWorks\Controllers\AdminController;
use RaceWorks\Controllers\ImportController;
use RaceWorks\Controllers\SetupController;
use RaceWorks\Core\Auth;
use RaceWorks\Core\Config;
use RaceWorks\Core\Crypto;
use RaceWorks\Core\Form;
use RaceWorks\Core\HttpException;
use RaceWorks\Core\Migrator;
use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;
use RaceWorks\Core\Uuid;
use RaceWorks\Bridge;
use RaceWorks\FuelCommands;
use RaceWorks\DashBackfill;
use RaceWorks\Debrief;
use RaceWorks\Garage;
use RaceWorks\Flags;
use RaceWorks\LapFlags;
use RaceWorks\Members;
use RaceWorks\PartNaming;
use RaceWorks\RaceMonitorFinder;
use RaceWorks\StartGate;
use RaceWorks\Telemetry;
use RaceWorks\Telemetry\Convert;
use RaceWorks\Telemetry\Fill;
use RaceWorks\Telemetry\Keys;
use RaceWorks\Telemetry\LapRows;
use RaceWorks\Telemetry\PitStops;
use RaceWorks\Telemetry\Status;
use RaceWorks\LapDriver;
use RaceWorks\PlannedNotes;
use RaceWorks\Timing;

require __DIR__ . '/php/_check.php';

$host = getenv('RW_TEST_DB_HOST') ?: '127.0.0.1';
$user = getenv('RW_TEST_DB_USER') ?: 'root';
$pass = getenv('RW_TEST_DB_PASS') ?: '';
$strict = getenv('RW_TEST_STRICT') === '1';

// The watchdog: this process names the scratch database, runs the tests in a child, kills the child
// past RW_TEST_TIMEOUT_S, and drops the database however the child ended.
if (getenv('RW_TEST_CHILD') !== '1') {
	// Not the pid: in Docker every run is pid 1, so two runs at once would share one database.
	$name = 'rw_test_' . bin2hex(random_bytes(4));
	$limit = (int) (getenv('RW_TEST_TIMEOUT_S') ?: 480);
	$env = getenv();
	$env['RW_TEST_CHILD'] = '1';
	$env['RW_TEST_DB_NAME'] = $name;
	$proc = proc_open([PHP_BINARY, __FILE__], [0 => STDIN, 1 => STDOUT, 2 => STDERR], $pipes, null, $env);
	$deadline = microtime(true) + $limit;
	$code = 1;
	while (true) {
		$st = proc_get_status($proc);
		if (!$st['running']) {
			$code = $st['exitcode'];
			break;
		}
		if (microtime(true) > $deadline) {
			proc_terminate($proc, 9);
			echo "FAIL: tests/run.php timed out after {$limit} s (RW_TEST_TIMEOUT_S)\n";
			break;
		}
		usleep(100000);
	}
	try {
		(new PDO("mysql:host={$host}", $user, $pass, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]))->exec("DROP DATABASE IF EXISTS `{$name}`");
	} catch (PDOException) {
		// No server reachable: nothing was created.
	}
	exit($code);
}
$name = (string) getenv('RW_TEST_DB_NAME');

Config::set([
	'db' => ['host' => $host, 'port' => 3306, 'name' => $name, 'user' => $user, 'pass' => $pass],
	'app_key' => str_repeat('ab', 32),
	'base_path' => '',
]);

// ── Pure rules: tests/php/unit, no database ──────────────────────────────────
foreach (glob(__DIR__ . '/php/unit/*.php') as $unitFile) {
	require $unitFile;
}

try {
	$server = new PDO("mysql:host={$host}", $user, $pass, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
} catch (PDOException $e) {
	echo ($strict ? 'FAIL' : 'SKIP') . ": no test database reachable ({$host} as {$user}): {$e->getMessage()}\n";
	echo "{$passed} passed, " . ($failed + ($strict ? 1 : 0)) . " failed (database tests not run)\n";
	exit($strict || $failed > 0 ? 1 : 0);
}
try {
	$server->exec("CREATE DATABASE `{$name}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
} catch (PDOException $e) {
	echo "FAIL: the server at {$host} is reachable but won't create the scratch database {$name}: {$e->getMessage()}\n";
	exit(1);
}
register_shutdown_function(fn () => $server->exec("DROP DATABASE IF EXISTS `{$name}`"));

// ── Schema ───────────────────────────────────────────────────────────────────
$migrator = new Migrator(db(), RW_ROOT . '/migrations');
$applied = $migrator->migrate();
check(count($applied) >= 4, 'all migrations apply to an empty database');
check($migrator->pending() === [], 'nothing pending after migrating');
check($migrator->migrate() === [], 'running migrations again does nothing');

// ── Two teams ────────────────────────────────────────────────────────────────
$teamA = SetupController::createTeam('Team A', 'America/New_York', 'mi');
$teamB = SetupController::createTeam('Team B', 'Europe/London', 'km');
$a = new Scope(db(), $teamA, null);
$b = new Scope(db(), $teamB, null);
Auth::useTeamForDisplay(db()->one('SELECT * FROM teams WHERE id = :id', ['id' => $teamA]));

check(count($a->all('SELECT * FROM part_types WHERE team_id = :team_id')) === 3, 'new team gets three standard part types');

// ── Isolation ────────────────────────────────────────────────────────────────
$trackB = $b->insert('tracks', ['name' => 'Team B secret track', 'timezone' => 'Europe/London']);
check($a->find('tracks', $trackB) === null, 'team A cannot find team B\'s track by id');
check(throws(fn () => $a->findOrFail('tracks', $trackB)), 'findOrFail on another team\'s id is a 404');
check(throws(fn () => $a->update('tracks', $trackB, ['name' => 'hijacked'])), 'team A cannot update team B\'s track');
check(throws(fn () => $a->delete('tracks', $trackB)), 'team A cannot delete team B\'s track');
check($b->find('tracks', $trackB)['name'] === 'Team B secret track', 'team B\'s track is untouched');
check(throws(fn () => $a->all('SELECT * FROM tracks')), 'scope refuses SQL without :team_id');
check(count($a->all('SELECT * FROM tracks WHERE team_id = :team_id', ['team_id' => $teamB])) === 0, 'a passed-in team_id is overwritten with the scope\'s own');

// Forms only accept offered options, and options come from team-scoped queries.
$errors = [];
$fields = ['track_id' => ['label' => 'Track', 'type' => 'select', 'options' => options($a->all('SELECT id, name FROM tracks WHERE team_id = :team_id'), 'name')]];
Form::parse($fields, ['track_id' => $trackB], form_ctx(), $errors);
check(isset($errors['track_id']), 'a form rejects another team\'s id in a select');

// ── Audit log ────────────────────────────────────────────────────────────────
$trackA = $a->insert('tracks', ['name' => 'VIR', 'timezone' => 'America/New_York']);
$a->update('tracks', $trackA, ['city' => 'Alton']);
$a->update('tracks', $trackA, ['city' => 'Alton']);   // no change → no log line
$log = $a->all("SELECT action, changes FROM audit_log WHERE team_id = :team_id AND entity_id = :id ORDER BY created_at, id", ['id' => $trackA]);
// Ids are time-ordered only to the millisecond, so a create and an update in
// the same millisecond can sort either way: look rows up by action, not position.
$byAction = array_column($log, null, 'action');
check(count($log) === 2 && isset($byAction['create'], $byAction['update']), 'create and one real update are logged; a no-op update is not');
check(str_contains((string) ($byAction['update']['changes'] ?? ''), 'Alton'), 'the update log holds old and new values');

// ── Garage: usage derived from installs x sessions ───────────────────────────
$layout = $a->insert('track_layouts', ['track_id' => $trackA, 'name' => 'Full course', 'length_km' => 5.2627, 'is_default' => 1]);
$car = $a->insert('assets', ['kind' => 'car', 'nickname' => '979', 'base_km' => 0]);
$tireType = $a->value("SELECT id FROM part_types WHERE team_id = :team_id AND category = 'tire'");
$padType = $a->value("SELECT id FROM part_types WHERE team_id = :team_id AND category = 'brake_pad'");
$tire = $a->insert('parts', ['part_type_id' => $tireType, 'serial' => 'T-1', 'initial_km' => 10]);
$pad = $a->insert('parts', ['part_type_id' => $padType, 'serial' => 'P-1', 'initial_km' => 0]);

$a->insert('track_sessions', ['asset_id' => $car, 'layout_id' => $layout, 'starts_at' => '2026-06-01 14:00:00', 'laps' => 5]);       // before install
$a->insert('installations', ['part_id' => $tire, 'asset_id' => $car, 'position' => 'FL', 'installed_at' => '2026-06-02 12:00:00']);
$a->insert('installations', ['part_id' => $pad, 'asset_id' => $car, 'position' => 'FL', 'installed_at' => '2026-06-02 12:00:00']);
$a->insert('track_sessions', ['asset_id' => $car, 'layout_id' => $layout, 'starts_at' => '2026-06-03 14:00:00', 'laps' => 10]);
$a->insert('track_sessions', ['asset_id' => $car, 'layout_id' => $layout, 'starts_at' => '2026-06-04 14:00:00', 'laps' => 20, 'distance_km_override' => 100]);

$garage = new Garage($a);
$usage = $garage->usage([$tire, $pad]);
check($usage[$tire]['sessions'] === 2, 'sessions before the install don\'t count');
check(abs($usage[$tire]['km'] - (10 * 5.2627 + 100)) < 0.001, 'distance = laps x layout length, or the manual override');
check($usage[$pad]['sessions'] === 2, 'a pad and a tire can share a position');

$a->execute("UPDATE installations SET removed_at = '2026-06-03 20:00:00' WHERE team_id = :team_id AND part_id = :part", ['part' => $tire]);
$usage = $garage->usage([$tire]);
check($usage[$tire]['sessions'] === 1, 'sessions after removal don\'t count');
$decorated = $garage->parts('AND p.id = :id', ['id' => $tire])[0];
check(abs($decorated['total_km'] - (10 + 10 * 5.2627)) < 0.001, 'total includes distance the part had when entered');
check($decorated['status'] === 'spare', 'a removed part is a spare');

// Correcting a layout length fixes every total, because nothing is stored.
$a->update('track_layouts', $layout, ['length_km' => 5.0]);
check(abs($garage->usage([$tire])[$tire]['km'] - 50.0) < 0.001, 'changing a layout length updates derived mileage');

// Team B's sessions on a car id they don't own can't leak into team A's usage.
$b->insert('assets', ['kind' => 'car', 'nickname' => 'B car', 'base_km' => 0]);
check($garage->usage([$tire])[$tire]['sessions'] === 1, 'usage is unaffected by another team\'s data');

// ── Run sheet tires: laps per tire, and no double counting in Garage ─────────
// The car has tire $t1 installed through the garage. A run sheet logged as a
// session starts on $t1 at FL and swaps to $t2 at a pit stop on lap 3.
$t1 = $a->insert('parts', ['part_type_id' => $tireType, 'serial' => 'RS-1', 'initial_km' => 0]);
$t2 = $a->insert('parts', ['part_type_id' => $tireType, 'serial' => 'RS-2', 'initial_km' => 0]);
$a->insert('installations', ['part_id' => $t1, 'asset_id' => $car, 'position' => 'FL', 'installed_at' => '2026-07-01 00:00:00']);
$ev = $a->insert('events', ['name' => 'Test day', 'start_date' => '2026-07-02', 'end_date' => '2026-07-02', 'layout_id' => $layout]);
$sess = $a->insert('track_sessions', ['asset_id' => $car, 'layout_id' => $layout, 'starts_at' => '2026-07-02 15:00:00', 'laps' => 5, 'kind' => 'practice']);
$sheet = $a->insert('strategy_plans', ['event_id' => $ev, 'name' => 'FP1', 'mode' => 'practice', 'race_length_ms' => 3600000, 'tank_capacity_l' => 80,
	'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 95000, 'session_id' => $sess, 'start_tires' => json_encode(['set_id' => null, 'tires' => ['FL' => $t1]])]);
foreach ([1, 2, 3, 4, 5] as $n) {
	$a->insert('strategy_laps', ['plan_id' => $sheet, 'seq' => $n, 'flag' => 'G', 'lap_ms' => 95000, 'is_pit' => $n === 3 ? 1 : 0,
		'stop_data' => $n === 3 ? json_encode(['tires' => ['FL' => $t2]]) : null]);
}
\RaceWorks\RunSheetTires::rebuild($a, $sheet);
$u = $garage->usage([$t1, $t2]);
check($u[$t1]['laps'] === 3, 'run sheet: the old tire gets laps 1-3 (the in-lap included), not the whole session');
check($u[$t2]['laps'] === 2, 'run sheet: the new tire counts from the lap after the stop');
check(abs($u[$t2]['km'] - 2 * 5.0) < 0.001, 'run sheet tire distance uses the session layout length');

// The parts list and the part page read a part's life and sessions the same way. $t3 sits on the car at RR through
// the sheet's session, but the sheet logged only FL tires: the session is not $t3's, on either page.
$t3 = $a->insert('parts', ['part_type_id' => $tireType, 'serial' => 'RS-3', 'initial_km' => 0, 'life_km' => 10]);
$a->insert('installations', ['part_id' => $t3, 'asset_id' => $car, 'position' => 'RR', 'installed_at' => '2026-07-01 00:00:00']);
$gaPart = fn (string $id) => (new \RaceWorks\Controllers\GarageController())->part(new \RaceWorks\Core\Request('GET', '/parts/' . $id), $id);
$gaList = fn () => (new \RaceWorks\Controllers\GarageController())->index(new \RaceWorks\Core\Request('GET', '/garage'));
$gaBar = function (string $html, string $serial): string {
	$at = strpos($html, '>' . $serial . '<');
	return $at !== false && preg_match('/class="pct-bar([^"]*)"/', substr($html, $at), $m) ? trim($m[1]) : '?';
};
$gaFigure = fn (string $html) => preg_match('/<div class="figure([^"]*)"><span class="val">\d+<small>%/', $html, $m) ? trim($m[1]) : '?';
foreach ([[8.9, ''], [9.0, 'warn'], [10.0, 'over'], [12.0, 'over']] as [$km, $want]) {
	$a->update('parts', $t3, ['initial_km' => $km]);
	$gaSeen = [$gaBar($gaList(), 'RS-3'), $gaFigure($gaPart($t3))];
	check($gaSeen === [$want, $want], 'part life at ' . ($km * 10) . '%: list and part page both "' . $want . '" (list "' . $gaSeen[0] . '", part page "' . $gaSeen[1] . '")');
}
foreach ([$t1, $t3] as $gaId) {
	$gaUsage = $garage->usage([$gaId])[$gaId]['sessions'];
	check(str_contains($gaPart($gaId), '<span class="sub">' . e(plural($gaUsage, 'session')) . '</span>'),
		'part page: an install\'s sessions are the part\'s usage (' . plural($gaUsage, 'session') . '), a sheet that logged other tires left out');
}

// Odometer readings are the truth: a test drive between sessions counts.
$padType2 = $a->insert('part_types', ['name' => 'Pad (odo)', 'category' => 'brake_pad']);
$odoPad = $a->insert('parts', ['part_type_id' => $padType2, 'serial' => 'OD-1', 'initial_km' => 0]);
$a->insert('installations', ['part_id' => $odoPad, 'asset_id' => $car, 'position' => 'FL', 'installed_at' => '2026-08-01 00:00:00']);
$a->insert('odometer_readings', ['asset_id' => $car, 'read_at' => '2026-08-01 01:00:00', 'odometer_km' => 5000]);
$a->insert('track_sessions', ['asset_id' => $car, 'layout_id' => $layout, 'starts_at' => '2026-08-02 15:00:00', 'laps' => 4, 'kind' => 'test']);
$a->insert('odometer_readings', ['asset_id' => $car, 'read_at' => '2026-08-03 12:00:00', 'odometer_km' => 5045]);
check(abs($garage->usage([$odoPad])[$odoPad]['km'] - 45.0) < 0.001, 'odometer: a pad gets the 20 km session and the 25 km test drive the session list never saw');
check(abs($garage->usage([$odoPad], '2026-08-02 16:00:00')[$odoPad]['km'] - 45.0) < 0.001 && abs($garage->usage([$odoPad], '2026-08-02 12:00:00')[$odoPad]['km']) < 0.001, 'odometer: distance up to a moment (for the wear chart)');
check(\RaceWorks\Odometer::check($a, $car, $a->insert('odometer_readings', ['asset_id' => $car, 'read_at' => '2026-08-04 00:00:00', 'odometer_km' => 4990])) !== null, 'odometer: a reading lower than an earlier one is flagged');

// A car's dash switched from km to miles: each reading keeps the unit it was typed in.
$mPure = fn (array $rows) => \RaceWorks\Odometer::misfits(array_map(fn ($r) => ['id' => $r[0], 'read_at' => $r[1], 'odometer_km' => $r[2], 'entered_unit' => $r[3] ?? null], $rows));
check($mPure([['a', '2026-01-01', 1000], ['b', '2026-02-01', 1100], ['c', '2026-03-01', 1200]]) === [], 'odometer misfits: readings in order are left alone');
$mRun = fn (array $mid) => $mPure([['a', '2026-01-01', 900], ['b', '2026-01-15', 1000], $mid, ['d', '2026-03-01', 1200], ['e', '2026-04-01', 1300]]);
check($mRun(['c', '2026-02-01', 700]) === ['c' => 'mi'], 'odometer misfits: too low but fits as miles (700 mi = 1127 km) is flagged as miles');
check($mRun(['c', '2026-02-01', 1770]) === ['c' => 'km'], 'odometer misfits: too high but fits as km (1770 km read as miles = 1100 km) is flagged as km');
check($mRun(['c', '2026-02-01', 700, 'mi']) === ['a' => null, 'b' => null, 'c' => null], 'odometer misfits: never suggests the unit a reading already says (still out of order, so the person decides)');
check($mRun(['c', '2026-02-01', 10]) === ['a' => null, 'b' => null, 'c' => null], 'odometer misfits: a plain typo fits neither unit: out of order, no suggested unit');
check($mPure([['a', '2026-01-01', 1000], ['b', '2026-02-01', 700], ['c', '2026-03-01', 1200]]) === ['a' => 'km', 'b' => 'mi'], 'odometer misfits: with too few readings to tell which is wrong, both fixes are offered');
$mSwitch = [['a', '2026-01-01', 11000], ['b', '2026-02-01', 11800], ['c', '2026-03-01', 7400], ['d', '2026-04-01', 7600], ['e', '2026-05-01', 7700]];
check($mPure($mSwitch) === ['a' => null, 'b' => null, 'c' => null, 'd' => null, 'e' => null], 'odometer misfits: a dash switch leaves two runs: no guess which side was wrong, all flagged for the person to say');
check($mPure([['a', '2026-01-01', 1000], ['b', '2026-02-01', 1100], ['c', '2026-03-01', 1200]]) === [] && $mPure([]) === [], 'odometer misfits: nothing to flag');

$uCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Unit swap car', 'base_km' => 0, 'odometer_unit' => 'mi']);
(new RaceWorks\Controllers\AssetsController())->addReading(new \RaceWorks\Core\Request('POST', '/garage/x/odometer', [], ['odometer' => '1,000', 'unit' => 'km', 'read_at' => '2026-01-01T09:00']), $uCar);
(new RaceWorks\Controllers\AssetsController())->addReading(new \RaceWorks\Core\Request('POST', '/garage/x/odometer', [], ['odometer' => '700', 'read_at' => '2026-02-01T09:00']), $uCar);
$uRows = $a->all('SELECT * FROM odometer_readings WHERE team_id = :team_id AND asset_id = :c ORDER BY read_at', ['c' => $uCar]);
check(count($uRows) === 2 && abs((float) $uRows[0]['odometer_km'] - 1000) < 0.001 && $uRows[0]['entered_unit'] === 'km' && (float) $uRows[0]['entered_value'] === 1000.0,
	'odometer: a reading typed in km on a miles car is stored as km, and remembers it was km');
check(abs((float) $uRows[1]['odometer_km'] - 700 * \RaceWorks\Core\Units::KM_PER_MILE) < 0.001 && $uRows[1]['entered_unit'] === 'mi',
	'odometer: no unit picked means the car\'s unit (miles here)');

// A legacy reading (no unit known) saved as km that was really miles, and one saved as miles that was really km.
$lowId = $a->insert('odometer_readings', ['asset_id' => $uCar, 'read_at' => '2026-01-15 00:00:00', 'odometer_km' => 650]);
check(\RaceWorks\Odometer::retype($a, $lowId, 'mi') && abs((float) $a->find('odometer_readings', $lowId)['odometer_km'] - 650 * \RaceWorks\Core\Units::KM_PER_MILE) < 0.001,
	'odometer retype: a legacy reading saved as km becomes miles (650 mi = 1046 km)');
check(!\RaceWorks\Odometer::retype($a, $lowId, 'mi'), 'odometer retype: already miles, nothing to do');
check(\RaceWorks\Odometer::retype($a, $lowId, 'km') && abs((float) $a->find('odometer_readings', $lowId)['odometer_km'] - 650) < 0.001,
	'odometer retype: a known typed number stays the same number when its unit is corrected back');
$highId = $a->insert('odometer_readings', ['asset_id' => $uCar, 'read_at' => '2026-01-20 00:00:00', 'odometer_km' => round(1050 * \RaceWorks\Core\Units::KM_PER_MILE, 3)]);
check(\RaceWorks\Odometer::retype($a, $highId, 'km') && abs((float) $a->find('odometer_readings', $highId)['odometer_km'] - 1050) < 0.01 && abs((float) $a->find('odometer_readings', $highId)['entered_value'] - 1050) < 0.01,
	'odometer retype: a legacy reading saved as miles becomes km, its typed number worked back');
$a->delete('odometer_readings', $lowId);
$a->delete('odometer_readings', $highId);
$uBad = $a->insert('odometer_readings', ['asset_id' => $uCar, 'read_at' => '2026-03-01 00:00:00', 'odometer_km' => 720]);
$a->insert('odometer_readings', ['asset_id' => $uCar, 'read_at' => '2026-04-01 00:00:00', 'odometer_km' => 1300]);
$a->insert('odometer_readings', ['asset_id' => $uCar, 'read_at' => '2026-05-01 00:00:00', 'odometer_km' => 1400]);
$uPage = (new RaceWorks\Controllers\AssetsController())->show(new \RaceWorks\Core\Request('GET', '/garage/x'), $uCar);
check(str_contains($uPage, 'typed 1,000 km') && substr_count($uPage, '>Out of order<') === 1 && str_contains($uPage, 'it fits if it was typed in miles'),
	'car page: the reading typed in km shows as typed on a miles car; the one out-of-order reading is flagged as likely miles');
$a->delete('odometer_readings', $uBad);

// ── Run sheet tire changes move the Garage's "installed on car" tires ────────
// Car S starts the race on S-1 (mounted on wheel W-1) at FL and pits on lap 3
// for S-2 (mounted on W-2).
$sCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Sync car', 'base_km' => 0]);
$wheelType = $a->insert('part_types', ['name' => 'Sync wheel', 'category' => 'wheel']);
[$s1, $s2] = [$a->insert('parts', ['part_type_id' => $tireType, 'serial' => 'S-1', 'initial_km' => 0]), $a->insert('parts', ['part_type_id' => $tireType, 'serial' => 'S-2', 'initial_km' => 0])];
[$w1, $w2] = [$a->insert('parts', ['part_type_id' => $wheelType, 'serial' => 'W-1', 'initial_km' => 0]), $a->insert('parts', ['part_type_id' => $wheelType, 'serial' => 'W-2', 'initial_km' => 0])];
$a->insert('tire_mounts', ['tire_part_id' => $s1, 'wheel_part_id' => $w1, 'mounted_at' => '2026-09-01 00:00:00']);
$a->insert('tire_mounts', ['tire_part_id' => $s2, 'wheel_part_id' => $w2, 'mounted_at' => '2026-09-01 00:00:00']);
$sEv = $a->insert('events', ['name' => 'Sync race', 'start_date' => '2026-09-05', 'end_date' => '2026-09-05', 'layout_id' => $layout]);
$sEntry = $a->insert('event_entries', ['event_id' => $sEv, 'asset_id' => $sCar]);
$sheetOf = fn ($name, $start) => $a->insert('strategy_plans', ['event_id' => $sEv, 'entry_id' => $sEntry, 'name' => $name, 'mode' => 'race', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 80, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 95000, 'race_start_at' => $start, 'start_tires' => json_encode(['set_id' => null, 'tires' => ['FL' => $s1]])]);
$onCar = fn ($cat) => $a->value("SELECT p.serial FROM installations i JOIN parts p ON p.id = i.part_id JOIN part_types t ON t.id = p.part_type_id
	WHERE i.team_id = :team_id AND i.asset_id = :car AND i.position = 'FL' AND i.removed_at IS NULL AND t.category = :cat", ['car' => $sCar, 'cat' => $cat]);
$race = $sheetOf('Race2', '2026-09-05 14:00:00');
check(\RaceWorks\RunSheetTires::syncInstalled($a, $race) === 0 && $onCar('tire') === null, 'tire sync: a sheet with no laps yet changes nothing');
$lapAt = fn ($n) => (strtotime('2026-09-05 14:00:00') + $n * 95) * 1000;
foreach ([1, 2, 3, 4] as $n) {
	$a->insert('strategy_laps', ['plan_id' => $race, 'seq' => $n, 'flag' => 'G', 'lap_ms' => 95000, 'entered_ms' => $lapAt($n), 'is_pit' => $n === 3 ? 1 : 0,
		'stop_data' => $n === 3 ? json_encode(['tires' => ['FL' => $s2]]) : null]);
}
\RaceWorks\RunSheetTires::syncInstalled($a, $race);
check($onCar('tire') === 'S-2' && $onCar('wheel') === 'W-2', 'tire sync: the pit stop\'s tire (and its wheel) is on the car');
$s1Install = $a->one('SELECT * FROM installations WHERE team_id = :team_id AND part_id = :p', ['p' => $s1]);
check($s1Install['installed_at'] === '2026-09-05 14:00:00' && $s1Install['removed_at'] === gmdate('Y-m-d H:i:s', intdiv($lapAt(3), 1000)), 'tire sync: the start tire ran from the green flag to the stop lap');
check($a->value('SELECT install_note FROM installations WHERE team_id = :team_id AND part_id = :p', ['p' => $s2]) === 'Run sheet Race2, stop on lap 3', 'tire sync: the install says which sheet and lap');
$count = fn () => (int) $a->value('SELECT COUNT(*) FROM installations WHERE team_id = :team_id AND asset_id = :car', ['car' => $sCar]);
$before = $count();
\RaceWorks\RunSheetTires::syncInstalled($a, $race);
check($count() === $before, 'tire sync: saving again adds nothing');

// An older sheet edited later doesn't rewind the car; a planned sheet without laps doesn't count.
$old = $sheetOf('Race1', '2026-09-04 14:00:00');
$a->insert('strategy_laps', ['plan_id' => $old, 'seq' => 1, 'flag' => 'G', 'lap_ms' => 95000, 'entered_ms' => $lapAt(-90000)]);
$sheetOf('Race3', '2026-09-06 14:00:00');
check(\RaceWorks\RunSheetTires::syncInstalled($a, $old) === 0 && $onCar('tire') === 'S-2', 'tire sync: an older sheet leaves the car alone');

// Undoing the stop puts S-1/W-1 back as if the stop never happened.
$a->execute("UPDATE strategy_laps SET is_pit = 0, stop_data = NULL WHERE team_id = :team_id AND plan_id = :p AND seq = 3", ['p' => $race]);
\RaceWorks\RunSheetTires::syncInstalled($a, $race);
check($onCar('tire') === 'S-1' && $onCar('wheel') === 'W-1', 'tire sync: undoing the stop puts the start tire and wheel back');
check((int) $a->value('SELECT COUNT(*) FROM installations WHERE team_id = :team_id AND part_id IN (:a, :b)', ['a' => $s2, 'b' => $w2]) === 0
	&& $a->value('SELECT removed_at FROM installations WHERE team_id = :team_id AND part_id = :p', ['p' => $s1]) === null, 'tire sync: undo leaves no trace of the stop (one open stint, not three)');

// Two stops (S-2 on lap 2, S-3 on lap 4); undoing only the second leaves S-2 on.
$s3 = $a->insert('parts', ['part_type_id' => $tireType, 'serial' => 'S-3', 'initial_km' => 0]);
$a->execute("UPDATE strategy_laps SET is_pit = 1, stop_data = :d WHERE team_id = :team_id AND plan_id = :p AND seq = 2", ['p' => $race, 'd' => json_encode(['tires' => ['FL' => $s2]])]);
$a->execute("UPDATE strategy_laps SET is_pit = 1, stop_data = :d WHERE team_id = :team_id AND plan_id = :p AND seq = 4", ['p' => $race, 'd' => json_encode(['tires' => ['FL' => $s3]])]);
\RaceWorks\RunSheetTires::syncInstalled($a, $race);
check($onCar('tire') === 'S-3' && $a->value('SELECT removed_at FROM installations WHERE team_id = :team_id AND part_id = :p', ['p' => $s2]) !== null, 'tire sync: two stops in a row, each tire gets its stint');
$a->execute("UPDATE strategy_laps SET is_pit = 0, stop_data = NULL WHERE team_id = :team_id AND plan_id = :p AND seq = 4", ['p' => $race]);
\RaceWorks\RunSheetTires::syncInstalled($a, $race);
check($onCar('tire') === 'S-2' && $onCar('wheel') === 'W-2', 'tire sync: undoing the second stop leaves the first stop\'s tire on');

// ── Jug weights: a pit lap on the run sheet gets its stop without "New stop" ─
$stopsOf = fn ($plan) => array_map('intval', $a->column('SELECT stop_no FROM fuel_stops WHERE team_id = :team_id AND plan_id = :p ORDER BY stop_no', ['p' => $plan]));
$hadJugs = (bool) $a->value('SELECT 1 FROM fuel_jugs WHERE team_id = :team_id AND is_active = 1 LIMIT 1');
check($hadJugs || (\RaceWorks\FuelJugs::ensureStops($a, $race) === 0 && $stopsOf($race) === []), 'jug stops: nothing for a team with no jugs');
$a->insert('fuel_jugs', ['label' => 'J1', 'capacity_l' => 20, 'empty_kg' => 2.5]);
// $race has one pit lap now (lap 2, from the tire tests above).
check(\RaceWorks\FuelJugs::ensureStops($a, $race) === 1 && $stopsOf($race) === [1], 'jug stops: one pit lap, one stop');
check(\RaceWorks\FuelJugs::ensureStops($a, $race) === 0, 'jug stops: running again adds nothing');
$a->execute("UPDATE strategy_laps SET is_pit = 1 WHERE team_id = :team_id AND plan_id = :p AND seq = 4", ['p' => $race]);
\RaceWorks\FuelJugs::ensureStops($a, $race);
check($stopsOf($race) === [1, 2], 'jug stops: a second pit lap adds stop 2');
$a->insert('fuel_stops', ['plan_id' => $race, 'stop_no' => 3]);  // tapped New stop before the car came in
$a->execute("UPDATE strategy_laps SET is_pit = 1 WHERE team_id = :team_id AND plan_id = :p AND seq = 1", ['p' => $race]);
\RaceWorks\FuelJugs::ensureStops($a, $race);
check($stopsOf($race) === [1, 2, 3], 'jug stops: a stop made early with New stop counts for the next pit lap');
$a->execute("UPDATE strategy_laps SET is_pit = 0 WHERE team_id = :team_id AND plan_id = :p AND seq IN (1, 4)", ['p' => $race]);
\RaceWorks\FuelJugs::ensureStops($a, $race);
check($stopsOf($race) === [1, 2, 3], 'jug stops: un-ticking a pit lap never deletes a stop (it may hold weights)');

// Sub-jobs: "-" lines nest under the heading above; a heading follows its sub-jobs.
$jl = $a->insert('job_lists', ['title' => 'Unpack & Setup']);
foreach (['Unpack Trailer - Items to Garage:', '-Tire carts', '-Tool box', 'Unpack Trailer - Items to Pit Lane:', '-Timing stand', '-Fire extinguisher', 'Fuel up'] as $n => $t) {
	$a->insert('jobs', ['list_id' => $jl, 'title' => $t, 'sort_order' => ($n + 1) * 10]);
}
check(\RaceWorks\Jobs::nestDashes($a, $jl) === 4, 'sub-jobs: four "-" lines nest under their headings');
$garage = $a->value("SELECT id FROM jobs WHERE team_id = :team_id AND list_id = :l AND title LIKE 'Unpack Trailer - Items to Garage%'", ['l' => $jl]);
$subs = $a->all('SELECT * FROM jobs WHERE team_id = :team_id AND parent_id = :p ORDER BY sort_order', ['p' => $garage]);
check(array_column($subs, 'title') === ['Tire carts', 'Tool box'], 'sub-jobs: dashes dropped, order kept');
$counts = fn () => $a->one('SELECT ' . \RaceWorks\Jobs::countsSql() . ' FROM job_lists l WHERE l.team_id = :team_id AND l.id = :l', ['l' => $jl]);
check((int) $counts()['total'] === 5, 'sub-jobs: progress counts work items (4 sub-jobs + 1 plain job), not headings');
\RaceWorks\Jobs::setDone($a, $subs[0], true);
check($a->value('SELECT status FROM jobs WHERE team_id = :team_id AND id = :id', ['id' => $garage]) === 'todo', 'sub-jobs: one of two done, heading still open');
\RaceWorks\Jobs::setDone($a, $a->find('jobs', $subs[1]['id']), true);
check($a->value('SELECT status FROM jobs WHERE team_id = :team_id AND id = :id', ['id' => $garage]) === 'done', 'sub-jobs: all done ticks the heading');
$a->insert('jobs', ['list_id' => $jl, 'parent_id' => $garage, 'title' => 'Car', 'sort_order' => 30]);
\RaceWorks\Jobs::syncParent($a, $garage);
check($a->value('SELECT status FROM jobs WHERE team_id = :team_id AND id = :id', ['id' => $garage]) === 'todo', 'sub-jobs: a new open sub-job reopens the heading');
\RaceWorks\Jobs::setDone($a, $a->find('jobs', $garage), true);
check((int) $a->value("SELECT COUNT(*) FROM jobs WHERE team_id = :team_id AND parent_id = :p AND status = 'done'", ['p' => $garage]) === 3 && (int) $counts()['done'] === 3, 'sub-jobs: ticking the heading ticks all its sub-jobs');
check($u[$t1]['sessions'] === 1, 'the logged session is not counted again through the installation');

// Bulk naming: "18-R08-{S}{P}" in sets of four gives 18-R08-11..14, 21..24.
[$names, $groups] = \RaceWorks\Controllers\GarageController::fromPattern('18-R08-{S}{P}', 2, 1, true, ['FL', 'FR', 'RL', 'RR']);
check($names === ['18-R08-11', '18-R08-12', '18-R08-13', '18-R08-14', '18-R08-21', '18-R08-22', '18-R08-23', '18-R08-24'], 'tire names from a set/position pattern');
check($groups['18-R08-23'] === [2, 2], 'each name knows its set and position');
[$names] = \RaceWorks\Controllers\GarageController::fromPattern('P-{NNN}', 3, 9, false, ['FL']);
check($names === ['P-009', 'P-010', 'P-011'], 'running numbers pad to the number of Ns');

// Suggested names: the next in the series the team already uses (PartNaming).
check(PartNaming::next('979-T24', ['979-T24']) === '979-T25', 'naming: 979-T24 is followed by 979-T25');
check(PartNaming::next('S09', ['S09']) === 'S10' && PartNaming::next('S099', ['S099']) === 'S100', 'naming: zero padding is kept, and grows when it has to');
check(PartNaming::next('979-T20', ['979-T20', '979-T24', '979-T25', 'Set 3']) === '979-T26', 'naming: one past the highest in the series, not past the newest');
check(PartNaming::next('Set 2', ['Set 2', '979-T40']) === 'Set 3', 'naming: another series doesn\'t count');
check(PartNaming::next('A1', ['A1', 'a2']) === 'A3', 'naming: a name already used (any case) is skipped');
check(PartNaming::next('Slicks', ['Slicks']) === null, 'naming: no number, no suggestion');
check(PartNaming::joiner('979-T24', ['FL' => '979-T24-FL', 'FR' => '979-T24-FR']) === '-', 'naming: corners joined with a dash');
check(PartNaming::joiner('979-T24', ['FL' => '979-T24FL']) === '', 'naming: corners straight after the set name');
check(PartNaming::joiner('979-T24', ['FL' => '979-T24-FL', 'FR' => '979-T24FR']) === null, 'naming: members that disagree say nothing');
check(PartNaming::joiner('979-T24', ['FL' => 'MICH-88213']) === null, 'naming: serials not named after the set say nothing');
check(PartNaming::cornerSerials('979-T25', '-', ['FL', 'FR', 'RL', 'RR']) === ['979-T25-FL', '979-T25-FR', '979-T25-RL', '979-T25-RR'], 'naming: a set\'s corner serials');

$nTire = $a->insert('part_types', ['name' => 'Naming tire', 'category' => 'tire', 'positions' => 'FL,FR,RL,RR', 'sort_order' => 90]);
$nSet = $a->insert('part_sets', ['part_type_id' => $nTire, 'name' => '979-T24']);
foreach (['FL', 'FR', 'RL', 'RR'] as $pos) {
	$nPart = $a->insert('parts', ['part_type_id' => $nTire, 'serial' => '979-T24-' . $pos, 'initial_km' => 0]);
	$a->insert('part_set_members', ['set_id' => $nSet, 'part_id' => $nPart, 'slot' => $pos, 'joined_at' => Time::nowUtc()]);
}
$nPad = $a->insert('part_types', ['name' => 'Naming pad', 'category' => 'brake_pad', 'positions' => 'FL,FR,RL,RR', 'sort_order' => 91]);
$a->insert('part_sets', ['part_type_id' => $nPad, 'axle' => 'front', 'name' => 'PF-3']);
$a->insert('part_sets', ['part_type_id' => $nPad, 'axle' => 'rear', 'name' => 'PR-07']);
$sugg = PartNaming::suggestions($a);
check(($sugg[$nTire]['sets'][''] ?? null) === '979-T25' && $sugg[$nTire]['joiner'] === '-', 'naming: the next tire set is 979-T25, its corners joined like 979-T24\'s');
check(($sugg[$nPad]['sets']['front'] ?? null) === 'PF-4' && ($sugg[$nPad]['sets']['rear'] ?? null) === 'PR-08', 'naming: pads count up per axle');
check(PartNaming::nextSerial($a, $nTire) === null, 'naming: a set\'s corners don\'t make a series for single parts');
$a->insert('parts', ['part_type_id' => $nPad, 'serial' => 'P-09', 'initial_km' => 0]);
check(PartNaming::nextSerial($a, $nPad) === 'P-10', 'naming: a single part takes the next serial after the type\'s newest loose part');
check(!isset(PartNaming::suggestions($b)[$nTire]) && !str_contains(json_encode(PartNaming::suggestions($b)), '979-T'), 'naming: another team never sees these names');

// ── Checklist templates ─────────────────────────────────────────────────────
$ck = \RaceWorks\Checklist::parse("# comment\n## After\nClean car\nPads | input: mm | fields: FA 1, FA 2\nPump out fuel | link: pumpout | note: litres\nTires off | choice: Save, Discard\nNotes | text\nOdd | link: nonsense");
check(count($ck) === 6 && $ck[0]['section'] === 'After' && $ck[0]['spec'] === [], 'checklist: sections and plain items');
check($ck[1]['spec'] === ['input' => 'mm', 'fields' => ['FA 1', 'FA 2']], 'checklist: several numbers with a unit');
check($ck[2]['spec'] === ['link' => 'pumpout', 'note' => 'litres'], 'checklist: run sheet links and notes');
check($ck[3]['spec']['choice'] === ['Save', 'Discard'] && $ck[4]['spec'] === ['text' => true], 'checklist: choices and text');
check(!isset($ck[5]['spec']['link']), 'checklist: unknown links are ignored');
check(count(\RaceWorks\Checklist::parse(\RaceWorks\Checklist::WORK_LIST_718)) === 22, 'the 718 work list template parses to 22 items');
$pads = \RaceWorks\Controllers\ChecklistsController::padsByCorner(['FA 1' => 14, 'FA 2' => 13.5, 'FA 3' => 13, 'FA 4' => 12.5, 'RA 2' => 11, 'RA 4' => 'x']);
check($pads['FL'] === ['inside_mm' => 13.5, 'center_mm' => null, 'outside_mm' => 14.0] && $pads['FR'] === ['inside_mm' => 13.0, 'center_mm' => null, 'outside_mm' => 12.5], 'pads: FA 1-4 read LF outer, LF inner, RF inner, RF outer');
check(array_keys($pads) === ['FL', 'FR', 'RL'] && $pads['RL']['inside_mm'] === 11.0 && $pads['RL']['outside_mm'] === null, 'pads: rear the same way, blank and bad corners left out');

// ── Odometer ────────────────────────────────────────────────────────────────
$sess = ['s1' => ['2026-05-01 10:00:00', 10.0], 's2' => ['2026-05-02 10:00:00', 10.0], 's3' => ['2026-05-10 10:00:00', 10.0]];
$plain = \RaceWorks\Odometer::fromArrays('car', 100.0, [], $sess);
check(abs($plain->at('car', '2026-05-03 00:00:00') - 120.0) < 1e-9, 'odometer: no readings = base + sessions, as before');
$odo = \RaceWorks\Odometer::fromArrays('car', 100.0, [['2026-05-01 09:00:00', 1000.0], ['2026-05-03 00:00:00', 1050.0]], $sess);
check(abs($odo->sessionKm('car', 's1') - 25.0) < 1e-9 && abs($odo->sessionKm('car', 's2') - 25.0) < 1e-9, 'odometer: 50 km between readings shared over two 10 km sessions = 25 each');
check(abs($odo->at('car', '2026-05-01 12:00:00') - 1025.0) < 1e-9, 'odometer: after the first session, 1000 + 25');
check(abs($odo->at('car', '2026-05-11 00:00:00') - 1060.0) < 1e-9, 'odometer: after the last reading, sessions add on top (1050 + 10)');
check(abs($odo->at('car', '2026-04-30 00:00:00') - 1000.0) < 1e-9, 'odometer: before the first reading, counting back over sessions');
$show = \RaceWorks\Odometer::fromArrays('car', 0.0, [['2026-06-01 00:00:00', 2000.0], ['2026-06-03 00:00:00', 2040.0]], []);
check(abs($show->at('car', '2026-06-02 00:00:00') - 2020.0) < 1e-9, 'odometer: no sessions between readings (a car show), spread by time');

// ── Garage: axle sets ─────────────────────────────────────────────────────────
$pad = ['category' => 'brake_pad', 'positions' => 'FL,FR,RL,RR'];
check(\RaceWorks\Garage::setPositions($pad, 'front') === ['FL', 'FR'] && \RaceWorks\Garage::setPositions($pad, 'rear') === ['RL', 'RR'], 'brake pad sets cover one axle');
check(\RaceWorks\Garage::setPositions(['category' => 'tire', 'positions' => 'FL,FR,RL,RR'], 'front') === ['FL', 'FR', 'RL', 'RR'], 'tire sets cover every corner, whatever axle says');
check(\RaceWorks\Garage::setPositions($pad, null) === ['FL', 'FR', 'RL', 'RR'], 'a pad set with no axle yet still lists every corner (flagged on the Sets page)');

// ── Weather ──────────────────────────────────────────────────────────────────
check(\RaceWorks\Weather::compass(200) === 'SSW' && \RaceWorks\Weather::compass(359) === 'N' && \RaceWorks\Weather::compass(90) === 'E', 'weather: wind direction as a compass point');
$fc = ['hourly' => ['time' => [0, 3600, 7200, 10800, 14400], 'precipitation_probability' => [10, 60, 80, 20, 50], 'precipitation' => [0, 0, 1.2, 0, 0],
	'weather_code' => [0, 61, 63, 3, 80], 'temperature_2m' => [20, 19, 18, 18, 17], 'wind_speed_10m' => [10, 12, 14, 9, 8], 'wind_gusts_10m' => [20, 25, 30, 15, 12],
	'wind_direction_10m' => [180, 190, 200, 210, 220], 'is_day' => [1, 1, 1, 1, 0]]];
check(\RaceWorks\Weather::spells($fc, 0, 18000) === [['from' => 3600, 'to' => 10800], ['from' => 14400, 'to' => 18000]], 'weather: wet hours make rain spells, start to end');
$h = \RaceWorks\Weather::hour($fc, 15000);
check($h['icon'] === 'rain' && $h['label'] === 'Rain showers' && \RaceWorks\Weather::hour($fc, 99999) === null, 'weather: the hour for a time, and nothing past the forecast');

// ── Race control sheet ───────────────────────────────────────────────────────
use RaceWorks\RaceControl;
check(RaceControl::sheetId('https://docs.google.com/spreadsheets/d/1teBnLDWmf4Gu7GTAPcXRQJUKCFXaVDCPEAg3ci1boq0/edit?usp=drivesdk') === '1teBnLDWmf4Gu7GTAPcXRQJUKCFXaVDCPEAg3ci1boq0'
	&& RaceControl::gidFromUrl('https://docs.google.com/spreadsheets/d/x/edit#gid=1923638711') === '1923638711', 'race control: sheet id and tab id from links');
// A made-up tab in WRL's layout (the first heading is a paragraph ending in "Time", with a line break).
$rcCsv = "\"TEST TRACK SATURDAY Penalties will be assessed by corner call\nTime\",\"Corner\",\"Car #\",\"Car #\",\"Note\",\"Status\",\"Penalty / Action\",\"Status Key Penalty/Action Key \",\"Final 1 Lap \",\"OverTurned Warning \"\n"
	. "\"7:59 AM\",\"\",\"\",\"\",\"GREEN FLAG\",\"\",\"\",\"\",\"\",\"\"\n"
	. "\"8:03 AM\",\"7\",\"62\",\"\",\"TRACK LIMITS\",\"FINAL\",\"WARNING\",\"\",\"\",\"\"\n"
	. "\"8:20 AM\",\"\",\"62\",\"\",\"PIT INFRACTION\",\"FINAL\",\"DRIVE THRU\",\"CAR RUNNING WHILE FUELING\",\"\",\"\"\n"
	. "\"8:31 AM\",\"11\",\"424\",\"45\",\"CONTACT\",\"FINAL\",\"1 LAP\",\"\",\"\",\"\"\n"
	. "\"8:40 AM\",\"3\",\"18\",\"\",\"4 OFF - CONTINUED\",\"FINAL\",\"NO ACTION REQUIRED\",\"\",\"\",\"\"\n"
	. "\"8:45 AM\",\"\",\"53\",\"\",\"TRACK LIMITS\",\"\",\"WARNING\",\"\",\"\",\"YES\"\n"
	. "\"\",\"\",\"\",\"\",\"\",\"\",\"\",\"\",\"\",\"\"\n";
$rc = RaceControl::parse($rcCsv);
check(count($rc) === 6 && array_column($rc, 'kind') === ['session', 'warning', 'penalty', 'penalty', 'incident', 'incident'], 'race control: rows read past a multi-line heading; session, warning, penalty, no action, overturned');
check($rc[3]['cars'] === ['424', '45'] && $rc[2]['notes'] === 'CAR RUNNING WHILE FUELING' && $rc[2]['penalty'] === 'DRIVE THRU', 'race control: both cars of a contact, notes and the penalty');
$rcTabs = [['gid' => '1', 'name' => 'WGI SATURDAY 2025'], ['gid' => '2', 'name' => 'Copy of WGI SATURDAY 2026'], ['gid' => '3', 'name' => 'WGI SATURDAY 2026'],
	['gid' => '4', 'name' => 'Road ATL-Saturday'], ['gid' => '5', 'name' => 'UMC SATURDAY '], ['gid' => '6', 'name' => 'COTA 24 FRIDAY']];
check(RaceControl::pickTab($rcTabs, '2026-08-15', ['Watkins', 'Glen', 'WGI'])['gid'] === '3', 'race control: the tab for the weekday, year and track (not last year\'s, not a copy)');
check(RaceControl::pickTab($rcTabs, '2026-06-06', ['Utah', 'Motorsports', 'Campus', 'UMC'])['gid'] === '5' && RaceControl::pickTab($rcTabs, '2024-11-01', ['Circuit', 'Americas', 'COTA'])['gid'] === '6', 'race control: short names and two-digit years');
check(RaceControl::pickTab($rcTabs, '2026-08-15', ['Sebring']) === null, 'race control: a weekday alone is not a match');

// ── Uploads ──────────────────────────────────────────────────────────────────
check(\RaceWorks\Uploads::isLocal('/f/' . str_repeat('a1', 16)) && !\RaceWorks\Uploads::isLocal('https://example.com/logo.png') && !\RaceWorks\Uploads::isLocal('/f/../config'), 'uploads: our files are told apart from links elsewhere (and odd paths)');

// ── Pit clock ────────────────────────────────────────────────────────────────
$entries = [['id' => 'e1', 'race_number' => '979', 'nickname' => 'Cayman'], ['id' => 'e2', 'race_number' => '980', 'nickname' => 'Cayman 2']];
$items = [
	['starts_at' => '2026-12-05 09:00:00', 'ends_at' => null, 'title' => 'Driver meeting', 'entry_id' => null, 'is_internal' => 0],
	['starts_at' => '2026-12-05 14:30:00', 'ends_at' => null, 'title' => '#979 R1 grid closed', 'entry_id' => 'e1', 'is_internal' => 1],
	['starts_at' => '2026-12-05 15:00:00', 'ends_at' => '2026-12-05 15:40:00', 'title' => '#979 R1', 'entry_id' => 'e1', 'is_internal' => 0],
	['starts_at' => '2026-12-05 15:00:00', 'ends_at' => '2026-12-05 15:40:00', 'title' => '#980 R1', 'entry_id' => 'e2', 'is_internal' => 0],
];
$cars = \RaceWorks\Controllers\ClockController::cars($items, $entries);
check(array_column($cars[0]['items'], 'label') === ['Driver meeting', 'R1 grid closed', 'R1 start', 'R1 end'], 'pit clock: a car gets all-car items and its own, in order, with start and end, its number left off');
check(array_column($cars[1]['items'], 'label') === ['Driver meeting', 'R1 start', 'R1 end'] && $cars[1]['label'] === '#980', "pit clock: another car doesn't get the first car's items");
check(count(\RaceWorks\Controllers\ClockController::cars($items, [])) === 1, 'pit clock: no cars entered, one countdown with everything');
check(array_column($cars[0]['items'], 'side') === ['series', 'team', 'series', 'series'], "pit clock: the series schedule and the team's own items are told apart");

// ── Logger CSV ───────────────────────────────────────────────────────────────
$lg = \RaceWorks\LoggerImport::parse("Lap number;Laps;Oil (°C);Lap time;Lap number\n;1 (Out Lap);88,5;02:54.368;1\n;2;94;02:12.821;2\n;6 (In Lap);98;00:43.598;6\n;0 (Prac 2);89;04:21.452;0\n;1;90;02:10.000;1");
check($lg['lapColumn'] === 'Laps' && $lg['columns'] === ['Oil (°C)', 'Lap time'], 'logger: lap column found, repeated lap columns skipped, semicolons');
check(count($lg['blocks']) === 2 && $lg['blocks'][0][0]['lap'] === 1 && $lg['blocks'][1][0]['lap'] === 0, 'logger: a restart in lap numbers starts a new session');
check($lg['blocks'][0][0]['values']['Oil (°C)'] === 88.5 && abs($lg['blocks'][0][1]['values']['Lap time'] - 132.821) < 1e-9, 'logger: decimal commas and mm:ss lap times');

// ── Session data reports ─────────────────────────────────────────────────────
$rl = \RaceWorks\Reports\Layout::guess(['Lap Time', 'BestLapTimeFixed', 'VehicleSpeed max (kph)', 'FL_PSI', 'FR_PSI', 'RL_PSI', 'RR_PSI', 'tpms_temp_FL (°C)', 'EngineWaterTemp (°C)', 'GearboxOilTemp (°C)', 'ABS Setting', 'TC1 (Man1)', 'Odometer (km)', 'Mystery']);
$rlBy = array_column($rl->channels, null, 'name');
check($rl->lapTime === 'Lap Time' && $rlBy['Lap Time']['group'] === 'Performance' && $rlBy['BestLapTimeFixed']['show'] === 'hide', 'report layout guess: lap time found; the export\'s own best lap is left out (the report draws its own)');
check($rlBy['FL_PSI']['group'] === 'Tires' && $rlBy['FL_PSI']['corner'] === 'FL' && $rlBy['FL_PSI']['unit'] === 'psi' && $rlBy['tpms_temp_FL (°C)']['unit'] === '°C', 'report layout guess: corner pressures and temperatures go under Tires, with their corner and unit');
check($rlBy['GearboxOilTemp (°C)']['group'] === 'Engine & gearbox' && $rlBy['ABS Setting']['show'] === 'steps' && $rlBy['TC1 (Man1)']['unit'] === '', 'report layout guess: gearbox temps with the engine, driver settings as steps, "(Man1)" is not a unit');
check($rlBy['Odometer (km)']['show'] === 'last' && $rlBy['Mystery']['group'] === 'Other' && $rlBy['Mystery']['show'] === 'table', 'report layout guess: odometer as a tile with its change, unknown columns in the lap table only');
check($rl->groups() === ['Performance', 'Tires', 'Engine & gearbox', 'Driver settings', 'Life', 'Other'], 'report layout guess: sections in the usual order');
$rc = \RaceWorks\Reports\Layout::clean([['name' => 'A', 'group' => 'Tires'], ['name' => 'B', 'group' => 'Engine'], ['name' => 'C', 'group' => 'Tires', 'show' => 'bogus', 'corner' => 'xx'], ['name' => 'a'], ['name' => ' ']]);
check(array_column($rc, 'name') === ['A', 'C', 'B'] && $rc[1]['show'] === 'line' && $rc[1]['corner'] === '', 'report layout: a group\'s rows kept together, duplicate and blank names dropped, unknown choices reset');
$rm = new \RaceWorks\Reports\Layout('t', \RaceWorks\Reports\Layout::clean([['name' => 'Lap', 'columns' => 'LapTime, Lap Time'], ['name' => 'Oil', 'columns' => 'Oil (°C)']]), 'Lap');
check($rm->match(['lap  time', 'Water']) === ['Lap' => 'lap  time'], 'report layout: a channel reads the first of its columns the export has, case and spacing aside');

$rpCsv = "Lap,Lap Time,FL_PSI,FR_PSI,Odometer (km),ABS Setting\n1 (Out Lap),2:31.400,24.1,24.3,100.0,4\n2,1:46.812,26.8,27.1,104.6,4\n3,1:45.091,27.6,28.0,109.2,4\n4,1:45.402,28.1,28.6,113.8,3\n5,0:02.000,28.4,28.9,118.4,3\n6 (In Lap),2:12.300,28.6,29.1,123.0,3";
$rpParsed = \RaceWorks\LoggerImport::parse($rpCsv);
$rpSession = ['name' => 'Qual', 'columns' => $rpParsed['columns'], 'rows' => $rpParsed['blocks'][0], 'plan_id' => 'p1'];
$rpLayout = \RaceWorks\Reports\Layout::guess($rpParsed['columns']);
$rp = \RaceWorks\Reports\Builder::build($rpLayout, [$rpSession]);
check($rp['fast']['lap'] === 3 && abs($rp['fast']['seconds'] - 105.091) < 1e-9, 'report: the fast lap leaves out the out lap, the in lap and a 0:02 glitch');
check($rp['box'] === [6] && count($rp['set_aside']) === 1 && str_contains($rp['set_aside'][0]['label'], '5'), 'report: the in lap is a Box marker; the glitch lap is set aside and named');
$rpPerf = $rp['groups'][0];
$rpLapSeries = array_column($rpPerf['charts'][0]['series'], null, 'name');
check(!isset($rpLapSeries['Lap Time']['values'][5]) && abs($rpLapSeries[\RaceWorks\Reports\Builder::BEST_SO_FAR]['values'][4] - 105.091) < 1e-9 && $rpLapSeries[\RaceWorks\Reports\Builder::BEST_SO_FAR]['color'] === null, 'report: the glitch is off the lap time chart; the best-so-far line runs alongside, in neutral grey');
$rpGroups = array_column($rp['groups'], null, 'title');
$rpTires = $rpGroups['Tires'];
check(array_column($rpTires['charts'][0]['series'], 'color') === [0, 1] && $rpTires['corners'][0]['cells']['FL']['fast'] === 27.6 && $rpTires['corners'][0]['cells']['FR']['peak'] === 29.1, 'report: corners keep their colours; the corner grid has the fast lap\'s and the peak values');
$rpTile = $rpGroups['Life']['tiles'][0];
check($rpTile['value'] === 123.0 && abs($rpTile['change'] - 23.0) < 1e-9 && $rpGroups['Driver settings']['steps'][0]['steps'] === true, 'report: the odometer tile has the last reading and the session\'s distance; settings get their own step chart');
check(\RaceWorks\Reports\Builder::format(105.091, null, true) === '1:45.091' && \RaceWorks\Reports\Builder::format(3716.24) === '3716.2' && \RaceWorks\Reports\Builder::format(-0.5) === '−0.50', 'report: values read as lap times or with sensible decimals');
$rpEv = \RaceWorks\Reports\Builder::build($rpLayout, [$rpSession, ['name' => 'Race'] + $rpSession], true);
check($rpEv['xs'] === range(1, 12) && array_column($rpEv['bands'], 'from') === [1, 7] && $rpEv['bands'][1]['fast']['x'] === 9, 'event report: laps run on through the sessions, each a band with its own fast lap');
check(str_starts_with($rpEv['labels'][9], 'Race · Lap 3') && \RaceWorks\Reports\Chart::fastMarks($rpEv) === [3, 9], 'event report: a lap is named with its session; each session\'s fast lap is marked');
$rpSvg = \RaceWorks\Reports\Chart::svg($rpTires['charts'][0], $rp);
check(str_contains($rpSvg, 'var(--rpt-0)') && substr_count($rpSvg, 'class="rpt-line') === 2 && str_contains($rpSvg, '>Fast<') && str_contains($rpSvg, '>Box<') && str_contains($rpSvg, 'data-chart='), 'report chart: a line per corner, fast lap and box marked, data for the hover readout');
$rpEvSvg = \RaceWorks\Reports\Chart::svg(array_column($rpEv['groups'], null, 'title')['Tires']['charts'][0], $rpEv);
check(substr_count($rpEvSvg, 'class="rpt-line') === 4 && str_contains($rpEvSvg, 'rpt-band'), 'report chart: a new session starts a new line, under its band');
check(\RaceWorks\Reports\Chart::niceStep(0.37) === 0.5 && \RaceWorks\Reports\Chart::niceRange(23.4, 29.1) === [22.0, 30.0, 2.0], 'report chart: axes on round numbers');
check(\RaceWorks\Reports\Builder::build(new \RaceWorks\Reports\Layout('x', [], null), [$rpSession])['groups'] === [], 'report: an empty layout has no sections, not an error');
// A tire sensor that isn't reading sends 6+ bar (87 psi) or a hot temperature: not a reading, and never the peak.
$tpCsv = "Lap,Lap Time,FL_PSI,FR_PSI,FL_TPMS_TEMP (°C),RR_PSI\n1 (Out Lap),2:31.400,24.1,24.3,38,24.0\n2,1:46.812,26.8,92.8,52,26.2\n3,1:45.091,27.6,92.8,214,27.0\n4 (In Lap),2:12.300,28.0,28.4,60,27.4";
$tpParsed = \RaceWorks\LoggerImport::parse($tpCsv);
$tpLayout = \RaceWorks\Reports\Layout::guess($tpParsed['columns']);
$tp = \RaceWorks\Reports\Builder::build($tpLayout, [['name' => 'Q', 'columns' => $tpParsed['columns'], 'rows' => $tpParsed['blocks'][0], 'plan_id' => 'p']]);
$tpTires = array_column($tp['groups'], null, 'title')['Tires'];
$tpPsi = array_column(array_column($tpTires['corners'], null, 'unit')['psi']['cells'], null, 'name');
check($tpPsi['FR_PSI']['peak'] === 28.4 && $tpPsi['FR_PSI']['fast'] === null && $tpPsi['FL_PSI']['peak'] === 28.0, 'report: a tire pressure over its valid range (a TPMS sensor not reading, 6+ bar) is no reading: not the peak, not the fast lap\'s');
$tpNo = array_column($tp['no_reading'], null, 'name');
check(count($tp['no_reading']) === 2 && $tpNo['FR_PSI']['count'] === 2 && $tpNo['FR_PSI']['max'] === 75.0 && $tpNo['FL_TPMS_TEMP (°C)']['count'] === 1 && $tpNo['FL_TPMS_TEMP (°C)']['max'] === 150.0, 'report: tire pressure and temperature have a default valid range by unit; what was left out is counted');
check(\RaceWorks\Reports\Layout::range(['group' => 'Tires', 'corner' => 'FL', 'unit' => 'bar']) === [null, 5.2] && \RaceWorks\Reports\Layout::range(['group' => 'Engine & gearbox', 'corner' => '', 'unit' => '°C']) === [null, null] && \RaceWorks\Reports\Layout::range(['group' => 'Tires', 'corner' => 'FL', 'unit' => 'psi', 'valid_min' => 5.0, 'valid_max' => null]) === [5.0, null], 'report layout: a tire default by unit, none for other channels; a range of its own replaces the default');
$tpOwn = \RaceWorks\Reports\Layout::clean([['name' => 'FR_PSI', 'group' => 'Tires', 'corner' => 'FR', 'unit' => 'psi', 'valid_min' => '30', 'valid_max' => '20'], ['name' => 'X', 'valid_min' => 'abc', 'valid_max' => '']]);
check($tpOwn[0]['valid_min'] === 20.0 && $tpOwn[0]['valid_max'] === 30.0 && $tpOwn[1]['valid_min'] === null && $tpOwn[1]['valid_max'] === null, 'report layout: a valid range is kept as numbers, low and high swapped if reversed, anything else blank');
$tp2 = \RaceWorks\Reports\Builder::build(new \RaceWorks\Reports\Layout('t', $tpOwn, null), [['name' => 'Q', 'columns' => $tpParsed['columns'], 'rows' => $tpParsed['blocks'][0], 'plan_id' => 'p']]);
check($tp2['no_reading'][0]['count'] === 2 && $tp2['no_reading'][0]['min'] === 20.0, 'report: a channel\'s own range is used, both ends');
$tpHtml = partial('reports/_groups', ['report' => $tp, 'layoutRow' => null, 'editLayout' => null, 'fromPlan' => null]);
check(str_contains($tpHtml, 'FR_PSI 2 laps (over 75 psi)') && str_contains($tpHtml, '1 lap (over 150 °C)'), 'report: says which readings it left out as no reading, and why');
// Other bunk: a speed spike, a second lap time channel's 0:00, and rows with no lap number in a stint.
$bkCsv1 = "Lap,Lap time (min:sec),lap_time (s),psm_speed (kph)\nOut,,0,140\n26 (Out Lap),2:50.000,170.0,180\n27,2:27.036,147.0,226\n28,2:28.100,148.1,227\n29 (In Lap),3:10.000,190.0,190";
$bkCsv2 = "Lap,Lap time (min:sec),lap_time (s),psm_speed (kph)\n1 (Out Lap),1:20.000,345.0,655.4\n2,2:28.500,148.5,225\n3,2:29.000,0,224";
$bkP1 = \RaceWorks\LoggerImport::parse($bkCsv1);
$bkP2 = \RaceWorks\LoggerImport::parse($bkCsv2);
$bkStints = [['name' => 'Stint 1', 'columns' => $bkP1['columns'], 'rows' => $bkP1['blocks'][0], 'plan_id' => 'p'], ['name' => 'Stint 2', 'columns' => $bkP2['columns'], 'rows' => $bkP2['blocks'][0], 'plan_id' => 'p']];
$bkLayout = \RaceWorks\Reports\Layout::guess($bkP1['columns']);
$bk = \RaceWorks\Reports\Builder::build($bkLayout, $bkStints);
check($bk['xs'] === [1, 26, 27, 28, 29, 30, 31, 32] && array_column($bk['bands'], 'from') === [1, 30], 'report: laps never run back: a row with no lap number, or a stint numbered from 1 again, comes after the last (no bands piled at lap 1)');
$bkNo = array_column($bk['no_reading'], null, 'name');
check(($bkNo['psm_speed (kph)']['count'] ?? 0) === 1 && $bkNo['psm_speed (kph)']['max'] === 400.0 && \RaceWorks\Reports\Layout::range(['name' => 'v', 'unit' => 'mph']) === [null, 250.0], 'report: a speed spike (655 kph) is no reading; speeds default to 400 kph or 250 mph');
$bkAside = array_map(fn ($j) => $j['name'] . '@' . $j['label'], $bk['set_aside']);
check(in_array('lap_time (s)@Lap 3', $bkAside, true) && !in_array('lap_time (s)@Lap 26 (Out Lap)', $bkAside, true) && \RaceWorks\Reports\Layout::isLapTime(['name' => 'lap_time (s)', 'unit' => 's']) && !\RaceWorks\Reports\Layout::isLapTime(['name' => 'Sector 1', 'unit' => 's']), 'report: a second lap time channel\'s 0:00 lap is set aside as a glitch, as the main one\'s is');
$bkPerf = array_column($bk['groups'], null, 'title')['Performance'];
$bkSvg = \RaceWorks\Reports\Chart::svg($bkPerf['charts'][0], $bk);
check(substr_count($bkSvg, 'class="rpt-band-name"') === 2, 'report chart: each stint named once, none drawn over another');
$bkNarrow = \RaceWorks\Reports\Chart::svg($bkPerf['charts'][0], ['bands' => [['from' => 1, 'to' => 1, 'name' => 'Stint 1'], ['from' => 2, 'to' => 2, 'name' => 'Stint 2'], ['from' => 3, 'to' => 40, 'name' => 'Stint 3']], 'xs' => range(1, 40)] + $bk);
check(substr_count($bkNarrow, 'class="rpt-band-name"') < 3 && str_contains($bkNarrow, '>Stint 3<'), 'report chart: a stint too narrow for its name, or whose name would run into the last, is left unnamed');

// ── Race reports: the whole field from Red Mist ──────────────────────────────
$rrRaw = json_decode((string) file_get_contents(__DIR__ . '/fixtures/redmist-cota-35.json'), true)['rows'];
$rrCompact = \RaceWorks\RedMistField::compact(array_merge($rrRaw, [['n' => '979', 'llp' => 0, 'ttm' => '00:00:01.000'], ['n' => '', 'llp' => 3, 'ttm' => '00:09:00.000']]));
$rr979 = array_values(array_filter($rrCompact, fn ($c) => $c['n'] === '979'))[0];
check(count($rrCompact) === 6 && $rr979['cls'] === 'GTO' && $rr979['laps'][0][0] === 1 && array_column($rr979['laps'], 0) === range(1, count($rr979['laps'])), 'red mist field: stored rows become each car\'s laps in order; the grid (lap 0) and rows with no car are dropped');
check($rr979['laps'][0][1] === 289122 && $rr979['laps'][0][2] === 160069 && $rr979['laps'][0][5] === 1 && $rr979['drivers'][0] !== '', 'red mist field: race time, lap time and driver (an index into the car\'s drivers) kept');
check(\RaceWorks\RedMistField::ms('00:02:42.115') === 162115 && \RaceWorks\RedMistField::ms('1:02:03.5') === 3723500 && \RaceWorks\RedMistField::ms('') === null, 'red mist field: times read as ms');

$rrField = json_decode((string) file_get_contents(__DIR__ . '/fixtures/field-cota-race2.json'), true)['cars'];
$rrField = array_map(fn ($c) => $c + ['drivers' => array_map(fn ($k) => 'Driver ' . $c['n'] . '-' . $k, range(1, 6))], $rrField);
$rrPits = json_decode((string) file_get_contents(__DIR__ . '/fixtures/redmist-pitstops-35.json'), true);
$rr = \RaceWorks\Reports\Race::analyse($rrField, $rrPits, '979');
$rrCars = array_column($rr['cars'], null, 'n');
check($rr['class'] === 'GTO' && $rr['cars'][0]['n'] === '678' && $rr['cars'][0]['laps'] === 150 && $rr['facts']['classCars'] === 29, 'race report: our class by default, ordered by laps then time: #678 won with 150 laps');
check($rrCars['979']['ours'] && $rrCars['979']['pos'] === 24 && $rrCars['979']['out'] && $rrCars['282']['gap'] === '+1.5' && $rrCars['87']['gap'] === '+1 lap', 'race report: our car found by its number (a numeric key, still matched), its place, out before the end; gaps in time or laps');
check($rr['facts']['cautions'] === 14 && abs($rr['facts']['cautionShare'] - 0.367) < 0.01, 'race report: the cautions, from the field\'s flags at the line');
$rrOurs = $rrCars['979']['stops'];
check(array_column($rrOurs, 'lap') === [12, 40, 64, 92, 102, 119] && $rrOurs[0]['caution'] && !$rrOurs[1]['caution'] && $rrOurs[1]['swap'] && $rrOurs[1]['driverAfter'] === 'Driver 979-2', 'race report: our stops from the pit-marked laps: under caution or green, and the driver changes');
check(abs($rrOurs[1]['cost'] - $rrOurs[1]['lane']) < 10000 && abs($rrOurs[3]['cost'] - $rrOurs[3]['lane']) < 10000 && $rrOurs[0]['cost'] < $rrOurs[0]['lane'], 'race report: a green-flag stop costs about its pit lane time against the class lapping then; one under caution costs less');
check($rrCars['979']['laneMs'] === array_sum(array_column($rrOurs, 'lane')) && $rrCars['678']['laneMs'] === null, 'race report: pit lane times from Red Mist\'s report, where it has the car');
$rr14 = array_column($rrCars['14']['lapList'], null, 'lap');
check(!empty($rr14[113]['outLap']) && $rr14[113]['pit'] && empty($rr14[115]['outLap']) && end($rrCars['14']['stops'])['lap'] === 111 && end($rrCars['14']['stops'])['laps'] === 4, 'race report: slow laps after a stop that Red Mist didn\'t mark as pit laps are the stop\'s out-laps (#14\'s long repair)');
check(min(array_merge(...array_map(fn ($c) => array_column($c['stops'], 'cost'), $rr['cars']))) === 0, 'race report: a stop never costs less than nothing');
$rrCmp = $rr['compare'];
check($rrCmp['them']['n'] === '678' && $rrCmp['lap'] === 119 && $rrCmp['gap'] === 482825 && $rrCmp['pace'] + $rrCmp['stops'] + $rrCmp['rest'] === $rrCmp['gap'], 'race report: against the winner at the last lap we both completed, and pace + stops + the rest add up to the gap');
check($rrCmp['pace'] > 0 && $rrCmp['ourCaution'] === 3 && $rrCmp['theirCaution'] === 7, 'race report: our slower green laps, and how many stops each made under caution');
check(array_sum($rr['gaps']['series'][count($rr['gaps']['series']) - 4]['values'] ?? [1]) !== null && max(array_column(array_filter($rr['gaps']['series'], fn ($s) => $s['name'] === '#678'), 'values')[0]) == 0, 'race report: the gap chart is to the winner (the winner\'s line is zero)');
check($rr['named'] === ['979' => 0, '678' => 1, '282' => 2, '77' => 3] && count(array_filter($rr['gaps']['series'], fn ($s) => !$s['muted'])) === 4, 'race report: ours and the top three in colour, the rest grey');
check($rr['drivers'][0]['median'] <= $rr['drivers'][1]['median'] && array_sum(array_column(array_filter($rr['drivers'], fn ($d) => $d['car'] === '979'), 'laps')) === 118, 'race report: drivers by pace, each car\'s laps shared among its drivers (a lap timing gave no driver for is no one\'s)');
$rrSvg = \RaceWorks\Reports\RaceChart::strategy($rr);
check(substr_count($rrSvg, 'class="rpt-caution') === 14 && substr_count($rrSvg, 'class="rpt-row-label') === 29 && preg_match('/rpt-ours"[^>]*>P24 #979/', $rrSvg) === 1, 'race strategy chart: a row per car, our row marked, the cautions behind');
$rrPit = $rr['pits'];
$rrPitBy = array_column($rrPit['cars'], null, 'n');
check(array_column($rrPit['cars'], 'n') === ['678', '282', '77', '979'] && $rrPitBy['979']['color'] === 0 && $rrPitBy['979']['ours'], 'pit stops compared: the named cars (top three and us) in finishing order, in their chart colours');
$rrWin = $rrPit['windows'];
$rrWinOk = true;
foreach ($rrWin as $wi => $w) {
	$rrWinOk = $rrWinOk && $w['from'] <= $w['to'] && ($wi === 0 || $w['from'] > $rrWin[$wi - 1]['to'] + \RaceWorks\Reports\Race::PIT_WINDOW_GAP);
}
check($rrWinOk && array_sum(array_map('count', $rrPitBy['979']['byWindow'])) === 6 && array_sum(array_map(fn ($c) => array_sum(array_map('count', $c['byWindow'])), $rrPit['cars'])) === array_sum(array_map(fn ($c) => count($c['stops']), $rrPit['cars'])), 'pit stops compared: lap windows in order, apart, and every stop of each named car in one');
$rrLanes979 = array_values(array_filter(array_column($rrOurs, 'lane'), fn ($v) => $v >= $rrPit['floor']));
sort($rrLanes979);
check(count($rrLanes979) === 5 && $rrPitBy['979']['laneMedian'] === $rrLanes979[2] && $rrPitBy['979']['laneTotal'] === array_sum($rrLanes979) && $rrPitBy['678']['laneMedian'] === null && $rrPit['classMedian'] > 0, 'pit stops compared: each car\'s median and total pit lane time (none without Red Mist\'s report), and the class median');
$rr979Last = end($rrPitBy['979']['stops']);
check($rr979Last['lap'] === 119 && $rr979Last['lane'] < 5000 && $rr979Last['pitLane'] === null && $rrPit['floor'] > 3000, 'pit stops compared: a 3-second pit lane time is a timing error, left out (it would be the race\'s best stop)');
check($rrPit['cap'] % 30000 === 0 && max(array_filter(array_column($rrPitBy['979']['stops'], 'pitLane'), fn ($v) => $v !== null && $v <= $rrPit['cap'] * 2)) <= $rrPit['cap'], 'pit stops compared: the chart\'s scale ends on a round 30 seconds, past the ordinary stops');
$rrPitSvg = \RaceWorks\Reports\RaceChart::pitStops($rrPit);
$rrWithLane = count(array_filter(array_merge(...array_map(fn ($c) => $c['stops'], $rrPit['cars'])), fn ($s) => $s['pitLane'] !== null));
check(substr_count($rrPitSvg, 'class="rpt-row-label') === 4 && substr_count($rrPitSvg, 'class="rpt-pit-stop"') === $rrWithLane && str_contains($rrPitSvg, 'rpt-pit-class') && preg_match('/rpt-ours"[^>]*>P24 #979/', $rrPitSvg) === 1, 'pit chart: a row per named car, a dot per stop with a pit lane time, the class median, our row marked');
$rrRed = $rrPit;
$rrRed['cars'][3]['stops'][0]['pitLane'] = 1011400;   // a red flag held in the lane: 16:51.4
check(str_contains(\RaceWorks\Reports\RaceChart::pitStops($rrRed), 'rpt-pit-over') && str_contains(\RaceWorks\Reports\RaceChart::pitStops($rrRed), '16:51.4 in the pit lane'), 'pit chart: a stop far past the rest is an arrow off the end, its time in the hover');
$rrPage = fn (?int $min) => partial('reports/race', ['event' => ['id' => 'e1'], 'pick' => ['event' => 'a', 'session' => 'b'], 'race' => $rr, 'sessions' => ['a:b' => ['name' => 'Race 2', 'sheets' => []]], 'ours' => '979', 'final' => true, 'hasPits' => true] + ($min === null ? [] : ['minLaps' => $min]));
$rrDrvAll = count($rr['drivers']);
$rrDrv10 = count(array_filter($rr['drivers'], fn ($d) => $d['laps'] >= 10));
$rrHtml = $rrPage(null);
preg_match_all('/<tr data-laps="(\d+)"[^>]*?( hidden)?>/', $rrHtml, $rrRows, PREG_SET_ORDER);
$rrHiddenOk = count($rrRows) === $rrDrvAll;
foreach ($rrRows as $m) {
	$rrHiddenOk = $rrHiddenOk && (((int) $m[1] < 10) === isset($m[2]));
}
check($rrDrv10 < $rrDrvAll && $rrHiddenOk && str_contains($rrHtml, $rrDrv10 . ' of ' . $rrDrvAll . '</span> drivers') && str_contains($rrHtml, 'name="laps" min="0" max="9999" step="1" value="10"'), 'race report drivers: at least 10 laps by default, the others hidden (not removed: the filter can bring them back), with the count');
$rrHtml0 = $rrPage(0);
check(!str_contains($rrHtml0, ' hidden><td>') && str_contains($rrHtml0, $rrDrvAll . ' of ' . $rrDrvAll . '</span>') && str_contains($rrHtml0, 'type="hidden" name="laps" value="0" data-laps-copy'), 'race report drivers: ?laps=0 shows every driver, and the session form keeps the number');
check(str_contains($rrPage(9999), 'data-none-for="rpt-drivers">No driver did that many laps.'), 'race report drivers: a number no driver reached says so');
preg_match('#<table[^>]*id="rpt-pace".*?</table>#s', $rrHtml, $rrPace);
$rrPaceRows = substr_count($rrPace[0] ?? '', '<tr') - 1;
check(str_contains($rrPace[0] ?? '', 'data-sortable') && substr_count($rrPace[0], 'data-sort="') === 6 && substr_count($rrPace[0], 'data-v="') === $rrPaceRows * 6 && str_contains($rrPace[0], 'data-better="high">Green laps'), 'race report pace: every column but Rank sorts, each cell carrying its value; more green laps is better');
$rrOther = \RaceWorks\Reports\Race::analyse($rrField, null, '979', 'GTU');
check($rrOther['class'] === 'GTU' && $rrOther['compare'] === null, 'race report: another class can be shown; our car isn\'t in it, so no comparison');
check(\RaceWorks\Reports\Race::analyse([], null, null)['empty'] === true, 'race report: no laps, no report (not an error)');
check(\RaceWorks\Reports\Race::duration(482787) === '8:02.8' && \RaceWorks\Reports\Race::duration(-12200, true) === '−12.2' && \RaceWorks\Reports\Race::duration(25320474) === '7:02:00' && \RaceWorks\Reports\Race::lap(144274) === '2:24.274', 'race report: times read as on a timing sheet');

// ── Setup sheets ─────────────────────────────────────────────────────────────
$sheet = \RaceWorks\SetupSheet::parse("# comment\n## Alignment\nCamber | deg | corners\nCaster | deg | axle\n## Aero\nRear wing | deg\nRear wing | deg");
check(count($sheet) === 2 && count($sheet[0]['fields']) === 2, 'template text parses into sections and fields');
check($sheet[0]['fields'][0]['key'] === 'alignment.camber' && $sheet[0]['fields'][0]['layout'] === 'corners', 'field keys and layouts');
check($sheet[1]['fields'][0]['key'] !== $sheet[1]['fields'][1]['key'], 'two fields with the same label still get different keys');
check(count(\RaceWorks\SetupSheet::parse(\RaceWorks\SetupSheet::DEFAULT_TEMPLATE)) >= 6, 'the standard sheet parses');
$before = \RaceWorks\SetupSheet::collect($sheet, ['alignment.camber' => ['FL' => '-3.2', 'FR' => '-3.2'], 'alignment.caster' => ['F' => '7'], 'aero.rear-wing' => ['_' => ' 6 ']]);
$after = \RaceWorks\SetupSheet::collect($sheet, ['alignment.camber' => ['FL' => '-3.4', 'FR' => '-3.2'], 'alignment.caster' => ['F' => '7'], 'aero.rear-wing' => ['_' => '7']]);
check(($before['aero.rear-wing'] ?? null) === '6', 'single values are trimmed and stored as text');
$diff = \RaceWorks\SetupSheet::diff($sheet, $before, $after);
check(count($diff) === 2, 'diff finds exactly the changed values');
check($diff[0]['slot'] === 'FL' && abs($diff[0]['delta'] + 0.2) < 1e-9, 'diff reports the corner and the numeric change');
check(\RaceWorks\SetupSheet::formatDelta(-0.2) === '−0.2' && \RaceWorks\SetupSheet::formatDelta(1.0) === '+1', 'deltas read like a setup sheet');
$spSheet = \RaceWorks\SetupSheet::parse("## Alignment\nCamber | deg | corners\nCaster | deg | axle\n## Aero\nRear wing | deg | rear\nSplitter | | front\nGurney | mm\n## Weights\nBallast | kg");
check($spSheet[1]['fields'][0]['layout'] === 'single' && $spSheet[1]['fields'][0]['place'] === 'rear' && $spSheet[1]['fields'][1]['place'] === 'front' && $spSheet[1]['fields'][2]['place'] === '', 'setup template: a one-value field can be placed at the front or rear of the car');
$spCar = \RaceWorks\SetupSheet::onCar($spSheet);
check(array_column(array_column($spCar['corners']['RL'], 'field'), 'label') === ['Camber'] && $spCar['corners']['RL'][0]['slot'] === 'RL', 'printed sheet: each corner box lists the corner fields with that corner\'s value');
check(array_map(fn ($x) => $x['field']['label'] . ':' . $x['slot'], $spCar['front']) === ['Caster:F', 'Splitter:'] && array_map(fn ($x) => $x['field']['label'] . ':' . $x['slot'], $spCar['rear']) === ['Caster:R', 'Rear wing:'], 'printed sheet: axle fields split front and rear; placed fields go to their end of the car');
check(array_column($spCar['rest'], 'title') === ['Aero', 'Weights'] && array_column($spCar['rest'][0]['fields'], 'label') === ['Gurney'], 'printed sheet: the other one-value fields stay with their sections, under the car');
$spMerged = \RaceWorks\SetupSheet::merge([\RaceWorks\SetupSheet::parse("## Alignment\nCamber | deg | corners"), \RaceWorks\SetupSheet::parse("## Alignment\nCamber | deg | corners\nToe | mm | corners\n## Weights\nBallast | kg")]);
check(array_map(fn ($sec) => $sec['title'] . ':' . implode(',', array_column($sec['fields'], 'label')), $spMerged) === ['Alignment:Camber,Toe', 'Weights:Ballast'], 'setups side by side: two templates make one sheet, shared fields once, the rest added to their sections');
$spAlong = \RaceWorks\SetupSheet::changesAlong($spSheet, [
	['alignment.camber' => ['FL' => '-4.1', 'RL' => '-3.3'], 'aero.rear-wing' => '7'],
	['alignment.camber' => ['FL' => '-4.13']],                                     // a tech check: camber only
	['alignment.camber' => ['FL' => '-4.13', 'RL' => '-3.3'], 'aero.rear-wing' => '8', 'weights.ballast' => '20'],
]);
check($spAlong[0] === [] && $spAlong[1] === ['alignment.camber|FL' => '-4.1'] && $spAlong[2] === ['aero.rear-wing|' => '7'], 'setups side by side: a change is a value unlike the last one recorded for that cell; blanks and first values are not changes');
$spKinds = \RaceWorks\SetupSheet::changesAlong($spSheet, [
	['alignment.camber' => ['FL' => '-4.1'], 'aero.rear-wing' => '7'],   // setup
	['alignment.camber' => ['FL' => '-4.13']],                           // tech: measured, never highlighted
	['alignment.camber' => ['FL' => '-4.0']],                            // setdown: against the setup
	['alignment.camber' => ['FL' => '-4.1'], 'aero.rear-wing' => '8'],   // setup: against the setup, not the setdown
	['alignment.camber' => ['FL' => '-3.9']],                            // setdown: against the newest setup
], ['setup', 'tech', 'setdown', 'setup', 'setdown']);
check($spKinds[1] === [] && $spKinds[2] === ['alignment.camber|FL' => '-4.1'] && $spKinds[3] === ['aero.rear-wing|' => '7'] && $spKinds[4] === ['alignment.camber|FL' => '-4.1'], 'setups side by side: tech checks show no changes and aren\'t compared against; a setdown is compared with its setup, and the next setup with the setup, not the setdown');

// ── Fuel jugs (the "Pit stop gas jug weights" sheet's own numbers) ───────────
$lb = fn (float $v) => Units::toKg($v, 'lb');
$density = Units::toDensity(6.05, 'lb');
check(abs($density - 0.72495) < 0.00001, '6.05 lb/gal is 0.72495 kg/L');
check(abs(Units::densityTo($density, 'lb') - 6.05) < 1e-9, 'density round-trips');
$sheetJugs = [];
foreach ([['1', 8, 14.65], ['2', 8, 14.65], ['3', 8, 14.65], ['4', 8, 14.65], ['5', 5, 15.55], ['6', 5, null]] as [$label, $gal, $dry]) {
	$sheetJugs[] = ['id' => 'jug' . $label, 'label' => $label, 'capacity_l' => Units::toLitres($gal, 'gal'), 'empty_kg' => $dry === null ? null : $lb($dry)];
}
$weights = [
	'jug1' => ['before_kg' => $lb(51.35), 'after_kg' => $lb(14.75)],
	'jug2' => ['before_kg' => $lb(50.65), 'after_kg' => $lb(18.65)],
	'jug3' => ['before_kg' => $lb(51.1), 'after_kg' => $lb(51.1)],
	'jug4' => ['before_kg' => $lb(51.3), 'after_kg' => $lb(14.85)],
];
$calc = \RaceWorks\FuelJugs::stop($sheetJugs, $weights, $density);
check(abs($calc['used_l'] - 65.73) < 0.01, 'sample stop: 105.05 lb used = 65.73 L (sheet shows 65.74 from rounding each jug)');
check($calc['complete'] && $calc['rows'][2]['state'] === 'unused', 'a jug with before = after is unused and the stop is complete');
check(abs($calc['rows'][0]['fuel_before_l'] - (36.70 / 6.05 * 3.785411784)) < 0.001, 'fuel in the jug before = (before - dry) / density');
check($calc['rows'][5]['state'] === 'unweighed', 'jugs with no weights are ignored');
$missing = \RaceWorks\FuelJugs::stop($sheetJugs, $weights + ['jug5' => ['before_kg' => $lb(40.1), 'after_kg' => null]], $density);
check(!$missing['complete'] && abs($missing['used_l'] - $calc['used_l']) < 1e-9, 'a jug weighed before but not after holds the stop back instead of counting as emptied');
$heavier = \RaceWorks\FuelJugs::stop($sheetJugs, ['jug1' => ['before_kg' => $lb(20), 'after_kg' => $lb(30)]], $density);
check(!$heavier['complete'] && $heavier['rows'][0]['state'] === 'heavier', 'after heavier than before is flagged');

// ── Router ───────────────────────────────────────────────────────────────────
$router = new \RaceWorks\Core\Router();
$router->post('/strategy/{id}/fuel/{stopId}', fn () => 'ok');
$match = $router->match(new \RaceWorks\Core\Request('POST', '/strategy/abc/fuel/def'));
check($match !== null && $match['params'] === ['id' => 'abc', 'stopId' => 'def'], 'camelCase route parameters match');

// ── Migrations splitter, CSV import parsing ──────────────────────────────────
check(count(Migrator::split("-- comment; with a semicolon\nCREATE TABLE a (x INT);\nCREATE TABLE b (y INT);")) === 2, 'migration splitter ignores comment lines');
[$headers, $rows] = ImportController::parseCsv("\xEF\xBB\xBFTrack Name,City,Length (Miles)\nCMP,Kershaw,2.279\n,,\nVIR,Alton,3.27\n");
check($headers[0] === 'Track Name' && count($rows) === 2, 'CSV parser drops the BOM and blank rows');
check(ImportController::mapHeaders('tracks', $headers) === [0 => 'name', 1 => 'city', 2 => 'length'], 'sheet headings map to fields');
check(ImportController::mapHeaders('people', ['Name', 'Alergies', 'Coffee Drinker?', 'AAdvantage #'])[3] === 'loyalty:American AAdvantage', 'loyalty columns are recognised');

// ── Telemetry ────────────────────────────────────────────────────────────────

$rawKeyA = Keys::newKey();
$keyIdA = $a->insert('telemetry_keys', ['name' => 'Pit laptop', 'key_hash' => Keys::keyHash($rawKeyA)], false);
$rawKeyOld = Keys::newKey();
$a->insert('telemetry_keys', ['name' => 'Old', 'key_hash' => Keys::keyHash($rawKeyOld), 'revoked_at' => '2026-01-01 00:00:00'], false);
check((Keys::keyFor(db(), $rawKeyA)['team_id'] ?? null) === $teamA, 'a telemetry key names its team');
check(Keys::keyFor(db(), $rawKeyOld) === null, 'a revoked key is refused');
check(Keys::keyFor(db(), 'rwt_' . str_repeat('0', 48)) === null && Keys::keyFor(db(), '') === null, 'an unknown or empty key is refused');
check($a->value('SELECT last_used_at FROM telemetry_keys WHERE id = :id AND team_id = :team_id', ['id' => $keyIdA]) !== null, 'using a key records when');

$gz = gzencode('{"event_device_id":"ed-1","items":[]}');
check((Keys::decodeBody($gz, 'gzip')['event_device_id'] ?? null) === 'ed-1', 'gzip bodies decode');
check(Keys::decodeBody('{"x":1}', null) === ['x' => 1] && Keys::decodeBody('not json', null) === null, 'plain JSON decodes; junk does not');

$tA = new Telemetry($a);
$statusA = new Status($a);
check(throws(fn () => $tA->ingest(['items' => []])), 'a batch without event_device_id is refused');
check(throws(fn () => $tA->ingest(['event_device_id' => 'ed-1', 'items' => 'x'])), 'a batch whose items are not a list is refused');

// Car 979 carries the Podium logger with streaming key TEST0KEY.
$a->update('assets', $car, ['podium_device' => 'TEST0KEY']);
$t0 = 1796080000000;   // 2026-11-30, ms
$session = ['kind' => 'session', 'event_device_id' => 'ed-1', 'device' => ['id' => 'dev-uuid', 'name' => 'GT4', 'streamingKey' => 'TEST0KEY'],
	'event' => ['id' => 'ev', 'name' => 'Ad-hoc'], 'start_time' => '2026-11-30T18:21:04+00:00', 'channels' => [['name' => 'dash_fuel_l', 'units' => '']]];
$samples = [];
for ($i = 0; $i < 30; $i++) {   // 3 s at 10 Hz: kept at 0, 0.9, 1.8, 2.7 s
	$samples[] = ['kind' => 'sample', 'utc' => $t0 + $i * 100, 'data' => ['Utc' => $t0 + $i * 100, 'dash_fuel_l' => 44]];
}
$batch = ['v' => 1, 'batch_id' => 'b1', 'event_device_id' => 'ed-1', 'items' => array_merge([$session], $samples, [['kind' => 'mystery']])];
$first = $tA->ingest($batch);
check($first['samples'] === 4 && $first['samples_dropped'] === 26, '10 Hz samples are thinned to about 1 Hz');
check($first['ignored'] === 1, 'unknown item kinds are ignored, not refused');
$again = $tA->ingest($batch);
$sessionRow = $a->one("SELECT * FROM telemetry_sessions WHERE team_id = :team_id AND podium_event_device_id = 'ed-1'");
check((int) $a->value('SELECT COUNT(*) FROM telemetry_samples WHERE team_id = :team_id') === 4 && $again['samples'] === 0, 'sending the same batch again stores nothing new');
check((int) $a->value('SELECT COUNT(*) FROM telemetry_sessions WHERE team_id = :team_id') === 1, 'one session per Podium event device');
check($sessionRow['asset_id'] === $car, 'the session is matched to the car by streaming key');
check($sessionRow['device_name'] === 'GT4' && str_contains((string) $sessionRow['channels_json'], 'dash_fuel_l'), 'session details are kept');

$car2 = $a->insert('assets', ['kind' => 'car', 'nickname' => '980', 'base_km' => 0, 'podium_device' => 'dev-2']);
$tA->ingest(['event_device_id' => 'ed-2', 'items' => [['kind' => 'session', 'device' => ['id' => 'dev-2', 'streamingKey' => 'ZZZ']]]]);
check($a->value("SELECT asset_id FROM telemetry_sessions WHERE team_id = :team_id AND podium_event_device_id = 'ed-2'") === $car2, 'the session is matched to the car by Podium device id');

$tB = new Telemetry($b);
$tB->ingest(['event_device_id' => 'ed-1', 'items' => [$session]]);
check($b->value("SELECT asset_id FROM telemetry_sessions WHERE team_id = :team_id AND podium_event_device_id = 'ed-1'") === null, 'another team\'s data never links to this team\'s car');
check((int) $a->value('SELECT COUNT(*) FROM telemetry_sessions WHERE team_id = :team_id') === 2, 'another team\'s batch adds nothing to this team');

// A run sheet for car 979 at an event covering the laps.
$editor = Uuid::v7();
$event = $a->insert('events', ['name' => 'IMS', 'start_date' => '2026-11-29', 'end_date' => '2026-12-01']);
$entry = $a->insert('event_entries', ['event_id' => $event, 'asset_id' => $car]);
$plan = $a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $entry, 'name' => 'Race', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
// calc_fuel_used_l counts up 2.6 L a lap from the last fill.
$lapItem = fn (int $n, int $endMs, array $extra = []) => array_merge(['kind' => 'lap', 'lap' => $n, 'lap_time_s' => 100.5,
	'lap_time_source' => 'logger', 'start_utc' => $endMs - 100500, 'end_utc' => $endMs, 'partial' => false, 'laps_skipped' => 0,
	'fuel' => ['dash_fuel_l' => ['at_line' => 50, 'used' => 2]],
	'stats' => ['Utc' => ['min' => $endMs - 100500, 'max' => $endMs, 'avg' => $endMs - 50000, 'first' => $endMs - 100500, 'last' => $endMs, 'n' => 1000],
		'ecu_toil' => ['min' => 100, 'max' => 110, 'avg' => 105.5, 'first' => 101, 'last' => 109, 'n' => 1000],
		'calc_fuel_used_l' => ['min' => 2.6 * ($n - 1), 'max' => 2.6 * $n, 'avg' => 2.6 * $n - 1.3, 'first' => 2.6 * ($n - 1), 'last' => 2.6 * $n, 'n' => 1000],
		'calc_fuel_trusted' => ['min' => 1, 'max' => 1, 'avg' => 1, 'first' => 1, 'last' => 1, 'n' => 1000],
		'calc_fuel_refuels' => ['min' => 0, 'max' => 0, 'avg' => 0, 'first' => 0, 'last' => 0, 'n' => 1000]]], $extra);
$logRows = fn () => $a->all('SELECT * FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $plan]);

$res = $tA->ingest(['event_device_id' => 'ed-1', 'items' => [$lapItem(1, $t0 + 10000)]]);
check($res['laps'] === 1 && $res['filled'] === 0 && $logRows() === [], 'with fill off, laps are stored but the lap log is untouched');

// Fill on from t0 + 20 s, with two laps already typed.
$a->insert('strategy_laps', ['plan_id' => $plan, 'seq' => 1, 'flag' => 'P', 'created_by' => $editor], false);
$a->insert('strategy_laps', ['plan_id' => $plan, 'seq' => 2, 'flag' => 'G', 'lap_ms' => 99000, 'created_by' => $editor], false);
$a->update('strategy_plans', $plan, ['telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($t0 + 20000), 'telemetry_seq_base' => 2]);
$a->update('assets', $car, ['podium_fuel_used_channel' => 'calc_fuel_used_l', 'podium_fuel_used_unit' => 'L']);
$rev0 = (int) $a->value('SELECT revision FROM strategy_plans WHERE id = :id AND team_id = :team_id', ['id' => $plan]);

$tA->ingest(['event_device_id' => 'ed-1', 'items' => [$lapItem(2, $t0 + 15000)]]);
check(count($logRows()) === 2, 'laps that ended before fill was switched on are left out');

$tA->ingest(['event_device_id' => 'ed-1', 'items' => [$lapItem(3, $t0 + 120000, ['partial' => true])]]);
check(count($logRows()) === 2, 'a partial lap (joined mid-lap) does not fill');

$tA->ingest(['event_device_id' => 'ed-1', 'items' => [$lapItem(4, $t0 + 220000)]]);
$rows = $logRows();
check(count($rows) === 3 && (int) $rows[2]['seq'] === 3 && (int) $rows[2]['lap_ms'] === 100500, 'with no row waiting, telemetry adds the next row with the lap time');
check((float) $rows[2]['dash_fuel_used_l'] === 10.4, 'dash used is the fuel-used channel at the line');
check((float) $rows[2]['telemetry_fuel_used_l'] === 10.4 && $rows[2]['dash_fuel_source'] === 'telemetry', 'the counter at the line is kept beside it, and Used dash is marked telemetry\'s');
check((int) $rows[2]['entered_ms'] === $t0 + 220000, 'the row\'s lap clock time is when the car crossed the line');
check($rows[2]['created_by'] === null && $rows[2]['fuel_in_car_l'] === null && (int) $rows[2]['is_pit'] === 0, 'telemetry adds the row unclaimed, and never ticks a pit stop');
check($rows[0]['lap_ms'] === null && $rows[0]['telemetry_lap_id'] === null, 'rows before the fill started are not touched');
check((int) $a->value('SELECT revision FROM strategy_plans WHERE id = :id AND team_id = :team_id', ['id' => $plan]) > $rev0, 'a fill bumps the plan revision so open sheets refresh');

// Live logger data is built when read, from the laps the sheet's rows link to: nothing is stored.
check((int) $a->value('SELECT COUNT(*) FROM strategy_logger WHERE team_id = :team_id AND plan_id = :p', ['p' => $plan]) === 0, 'live laps store nothing in the logger table');
$planRow = $a->find('strategy_plans', $plan);
check(Status::liveColumns($a, $planRow) === ['dash_fuel_l', 'dash_fuel_l min', 'dash_fuel_l max'], 'the column picker lists the session\'s channels with min and max');
$live = $statusA->liveLogger($planRow, ['ecu_toil', 'ecu_toil max', 'no_such min'], 0);
$toil = $live['laps'][$rows[2]['telemetry_lap_id']] ?? [];
check($toil === ['ecu_toil' => 105.5, 'ecu_toil max' => 110.0, 'no_such min' => null], 'live values are the chosen columns only; a missing one stays empty');
check($live['cursor'] === $t0 + 220000, 'the cursor is the end of the newest lap sent');
check($statusA->liveLogger($planRow, ['ecu_toil'], $live['cursor'])['laps'] === [], 'asking after the cursor sends nothing already sent');

// The logger's GPS lap time replaces a typed stopwatch time; everything else typed is kept.
$typed4 = $a->insert('strategy_laps', ['plan_id' => $plan, 'seq' => 4, 'flag' => 'G', 'lap_ms' => 101000, 'dash_fuel_used_l' => 12.5, 'dash_fuel_source' => 'typed', 'entered_ms' => $t0 + 321000, 'notes' => 'traffic', 'created_by' => $editor], false);
$tA->ingest(['event_device_id' => 'ed-1', 'items' => [$lapItem(5, $t0 + 320000)]]);
$row4 = $a->find('strategy_laps', $typed4);
check((int) $row4['lap_ms'] === 100500 && $row4['telemetry_lap_id'] !== null, 'the logger\'s lap time replaces a typed one; the row is linked');
check((float) $row4['dash_fuel_used_l'] === 12.5 && (int) $row4['entered_ms'] === $t0 + 321000 && $row4['notes'] === 'traffic', 'typed Used dash, lap clock time and notes are kept');
check((float) $row4['telemetry_fuel_used_l'] === 13.0 && (int) $row4['telemetry_fuel_done'] === 1, 'the counter at the line is kept on a row whose Used dash was typed');
check($row4['dash_fuel_source'] === 'typed', 'the ingest leaves a typed Used dash typed');
check(LapRows::lapTime(101000, 100500) === 100500 && LapRows::lapTime(101000, null) === 101000, 'lap time precedence: the logger\'s, else the typed one');

$count = count($logRows());
$res = $tA->ingest(['event_device_id' => 'ed-1', 'items' => [$lapItem(5, $t0 + 320000)]]);
check($res['filled'] === 0 && count($logRows()) === $count, 're-sent laps do not fill twice');

// The sheet's Sessions entry follows the laps telemetry adds.
$sessionId = $a->value('SELECT session_id FROM strategy_plans WHERE id = :id AND team_id = :team_id', ['id' => $plan]);
check($sessionId !== null && (int) $a->value('SELECT laps FROM track_sessions WHERE id = :id AND team_id = :team_id', ['id' => $sessionId]) === $count, 'filling a lap keeps the car\'s track session (mileage) current');

// A refuel (podium-tap's refuel count went up since the car's previous lap): that lap is the stop.
$counter = fn (float $v) => ['min' => $v, 'max' => $v, 'avg' => $v, 'first' => $v, 'last' => $v, 'n' => 1000];
$trusted = $counter(1);
$refuelStats = fn (float $before, float $after, int $refuels) => ['calc_fuel_used_l' => ['min' => 0.0, 'max' => $before, 'avg' => 8, 'first' => $before - 0.5, 'last' => $after, 'n' => 1000],
	'calc_fuel_trusted' => $trusted, 'calc_fuel_refuels' => ['min' => $refuels - 1, 'max' => $refuels, 'avg' => $refuels, 'first' => $refuels - 1, 'last' => $refuels, 'n' => 1000]];
$tA->ingest(['event_device_id' => 'ed-1', 'items' => [$lapItem(6, $t0 + 420000, ['stats' => $refuelStats(16.1, 0.4, 1)])]]);
$rows = $logRows();
$refuelRow = end($rows);
check((int) $refuelRow['is_pit'] === 1 && (int) $refuelRow['telemetry_pit'] === 1, 'a lap with a refuel becomes the pit stop, marked as ticked by telemetry');
check((int) $refuelRow['full_tank'] === 0, 'the auto-ticked stop isn\'t marked full: the sheet works the fill out from the fuel added');
check((float) $refuelRow['dash_fuel_used_l'] === 16.1 && $refuelRow['notes'] === 'refuel detected', 'its Dash used is the reading before the fill, with a note');
check((float) $refuelRow['telemetry_fuel_before_l'] === 16.1 && (float) $refuelRow['telemetry_fuel_after_l'] === 0.4, 'the readings before and after the fill are kept on the row');
$kept = LapRows::keepFilled(['notes' => null, 'lap_ms' => null, 'dash_fuel_used_l' => null, 'entered_ms' => null] + $refuelRow, $refuelRow, $editor);
check($kept['notes'] === 'refuel detected', 'completing the row without notes keeps telemetry\'s note');
check((float) $kept['dash_fuel_used_l'] === 16.1, 'a blank Used dash from a browser that never saw the reading keeps telemetry\'s');
// A wrong number typed over telemetry's reading, then blanked by someone who saw it: telemetry's comes back.
$typedOver = ['dash_fuel_used_l' => '22.00', 'dash_fuel_source' => 'typed'] + $refuelRow;
$cleared = LapRows::keepFilled(['dash_fuel_used_l' => null] + $typedOver, $typedOver, $editor, null, null, 22.0);
check((float) $cleared['dash_fuel_used_l'] === 16.1 && !empty($cleared['_dash_restored']), 'blanking a typed Used dash on a telemetry lap puts telemetry\'s reading back (before the fill, on a pit lap)');
$stale = LapRows::keepFilled(['dash_fuel_used_l' => null] + $typedOver, $typedOver, $editor, null, null, 19.5);
check((float) $stale['dash_fuel_used_l'] === 22.0, 'a blank from a browser that saw a different value keeps what\'s stored');

// The fuel went in on the out-lap (pit box past the line) and the crew ticked the in-lap first.
$tA->ingest(['event_device_id' => 'ed-1', 'items' => [$lapItem(7, $t0 + 520000, ['stats' => ['calc_fuel_used_l' => ['min' => 0.4, 'max' => 3.0, 'avg' => 1, 'first' => 0.4, 'last' => 3.0, 'n' => 1000], 'calc_fuel_trusted' => $trusted, 'calc_fuel_refuels' => $counter(1)]])]]);
$rows = $logRows();
$inLap = end($rows);
$a->update('strategy_laps', $inLap['id'], ['is_pit' => 1, 'dash_fuel_used_l' => null, 'created_by' => $editor]);
$tA->ingest(['event_device_id' => 'ed-1', 'items' => [$lapItem(8, $t0 + 620000, ['stats' => $refuelStats(21.0, 1.0, 2)])]]);
$rows = $logRows();
$outLap = end($rows);
check((float) $a->find('strategy_laps', $inLap['id'])['dash_fuel_used_l'] === 21.0, 'the crew\'s stop row gets the reading before the fill');
check((int) $outLap['is_pit'] === 0 && (float) $outLap['dash_fuel_used_l'] === 1.0, 'the out-lap isn\'t ticked and gets the reading after the fill');

// The other order: telemetry ticks the out-lap, then the crew ticks the in-lap (saveLaps runs the same reconcile).
$tA->ingest(['event_device_id' => 'ed-1', 'items' => [$lapItem(9, $t0 + 720000, ['stats' => ['calc_fuel_used_l' => ['min' => 1.0, 'max' => 3.6, 'avg' => 2, 'first' => 1.0, 'last' => 3.6, 'n' => 1000], 'calc_fuel_trusted' => $trusted, 'calc_fuel_refuels' => $counter(2)]])]]);
$rows = $logRows();
$inLap2 = end($rows);
$a->update('strategy_laps', $inLap2['id'], ['created_by' => $editor]);
$tA->ingest(['event_device_id' => 'ed-1', 'items' => [$lapItem(10, $t0 + 820000, ['stats' => $refuelStats(25.0, 0.9, 3)])]]);
$rows = $logRows();
$outLap2 = end($rows);
check((int) $outLap2['is_pit'] === 1 && (float) $outLap2['dash_fuel_used_l'] === 25.0, 'with no crew stop before it, the refuel lap is the stop');
$a->update('strategy_laps', $inLap2['id'], ['is_pit' => 1, 'dash_fuel_used_l' => null]);
LapRows::reconcile($a, $plan);
$outLap2 = $a->find('strategy_laps', $outLap2['id']);
check((int) $outLap2['is_pit'] === 0 && (float) $outLap2['dash_fuel_used_l'] === 0.9 && (float) $a->find('strategy_laps', $inLap2['id'])['dash_fuel_used_l'] === 25.0,
	'when the crew ticks the in-lap afterwards, the stop moves there the same way');

// The crew's own pit ticks on a telemetry stop are final: an untick isn't undone, a re-tick isn't moved.
$untick = LapRows::keepFilled(['is_pit' => 0] + $refuelRow, $refuelRow, $editor);
check((int) $untick['telemetry_pit_crew'] === 1, 'unticking telemetry\'s stop records the crew\'s decision');
$a->update('strategy_laps', $refuelRow['id'], $untick);
LapRows::reconcile($a, $plan);
check((int) $a->find('strategy_laps', $refuelRow['id'])['is_pit'] === 0, 'a stop the crew unticked stays unticked');
$retick = LapRows::keepFilled(['is_pit' => 1] + $outLap2, $outLap2, $editor);
$a->update('strategy_laps', $outLap2['id'], $retick);
LapRows::reconcile($a, $plan);
check((int) $a->find('strategy_laps', $outLap2['id'])['is_pit'] === 1 && (int) $a->find('strategy_laps', $inLap2['id'])['is_pit'] === 1,
	'a drive-through then a fuel stop: the crew re-ticking the refuel lap keeps both stops');

// Missed laps get blank rows to type into, before the lap that arrived.
$a->update('strategy_laps', $outLap2['id'], ['flag' => 'Y']);
$drvA = $a->insert('people', ['first_name' => 'Ann', 'is_crew' => 1]);
$drvLast = array_slice($logRows(), -1)[0];
$a->update('strategy_laps', $drvLast['id'], ['driver_person_id' => $drvA, 'is_pit' => 0], false);
$tA->ingest(['event_device_id' => 'ed-1', 'items' => [$lapItem(12, $t0 + 1020000, ['laps_skipped' => 1])]]);
$rows = $logRows();
[$gap, $after] = array_slice($rows, -2);
check((int) $gap['telemetry_placeholder'] === 1 && $gap['telemetry_lap_id'] === null && $gap['lap_ms'] === null && (int) $after['seq'] === (int) $gap['seq'] + 1, 'a skipped lap gets a blank row before the next telemetry lap');
check($gap['flag'] === 'Y' && $after['flag'] === 'Y', 'rows telemetry adds take the flag of the row before');
check($gap['driver_person_id'] === $drvA && $after['driver_person_id'] === $drvA, 'rows telemetry adds (blank row and lap) take the previous row\'s driver');
$a->update('strategy_laps', $after['id'], ['is_pit' => 1], false);
$tA->ingest(['event_device_id' => 'ed-1', 'items' => [$lapItem(130, $t0 + 1040000)]]);
$afterPit = array_slice($logRows(), -1)[0];
check((int) $afterPit['seq'] === (int) $after['seq'] + 1 && $afterPit['driver_person_id'] === $drvA, 'telemetry adds the row after a pit stop row with that row\'s driver');
$a->update('strategy_laps', $after['id'], ['is_pit' => 0], false);

// The crew sets a driver: blank rows after it take it up to the next pit row (exclusive); chosen drivers stay.
$cp = $a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $entry, 'name' => 'Drv', 'race_length_ms' => 900000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
$drvB = $a->insert('people', ['first_name' => 'Bob', 'is_crew' => 1]);
$cpRow = [];
foreach ([1 => [], 2 => [], 3 => ['is_pit' => 1], 4 => [], 5 => [], 6 => ['driver_person_id' => $drvB], 7 => []] as $n => $extra) {
	$cpRow[$n] = $a->insert('strategy_laps', ['plan_id' => $cp, 'seq' => $n, 'flag' => 'G'] + $extra, false);
}
$cpDrivers = fn () => array_map(fn ($n) => $a->find('strategy_laps', $cpRow[$n])['driver_person_id'], array_keys($cpRow));
$a->update('strategy_laps', $cpRow[1], ['driver_person_id' => $drvA], false);
check(LapDriver::cascade($a, $cp, $cpRow[1]) === 1 && $cpDrivers() === [$drvA, $drvA, null, null, null, $drvB, null], 'a crew-set driver fills blank rows up to the next pit row, not into it');
$a->update('strategy_laps', $cpRow[3], ['driver_person_id' => $drvA], false);
check(LapDriver::cascade($a, $cp, $cpRow[3]) === 2 && $cpDrivers() === [$drvA, $drvA, $drvA, $drvA, $drvA, $drvB, null], 'a driver set on a pit row starts the new stint and fills down, stopping at a row the crew set');
$a->update('strategy_laps', $cpRow[1], ['driver_person_id' => $drvB], false);
check(LapDriver::cascade($a, $cp, $cpRow[1]) === 1 && $cpDrivers() === [$drvB, $drvB, $drvA, $drvA, $drvA, $drvB, null], 'carried copies after the row are replaced, but not past the next pit row');
$a->update('strategy_laps', $cpRow[2], ['driver_person_id' => $drvA, 'driver_carried' => 0], false);
check(LapDriver::cascade($a, $cp, $cpRow[1]) === 0 && $cpDrivers() === [$drvB, $drvA, $drvA, $drvA, $drvA, $drvB, null], 'without the old driver, a row the crew set is not rewritten');
check(LapDriver::cascade($a, $cp, $cpRow[1], $drvA) === 1 && $cpDrivers() === [$drvB, $drvB, $drvA, $drvA, $drvA, $drvB, null], 'a correction also fixes the crew-set rows that carry the old driver, up to the pit row (exclusive)');
$a->update('strategy_laps', $cpRow[1], ['driver_person_id' => null], false);
check(LapDriver::cascade($a, $cp, $cpRow[1]) === 0 && $cpDrivers() === [null, $drvB, $drvA, $drvA, $drvA, $drvB, null], 'clearing a driver does not cascade');
check(LapDriver::forNewRow($a, $cp, 4) === $drvA && LapDriver::forNewRow($a, $cp, 4, true) === null && LapDriver::forNewRow($a, $cp, 1) === null, 'a new row takes the previous row\'s driver, a pit row included; a new pit row starts blank; none with no row before');
$a->update('strategy_laps', $cpRow[4], ['driver_person_id' => $drvA, 'driver_carried' => 1], false);
$a->update('strategy_laps', $cpRow[3], ['driver_person_id' => $drvB, 'driver_carried' => 1], false);
LapDriver::pitTicked($a, $cpRow[3]);
LapDriver::pitTicked($a, $cpRow[4]);
LapDriver::pitTicked($a, $cpRow[6]);
check($cpDrivers() === [null, $drvB, null, null, $drvA, $drvB, null], 'pitTicked clears a carried copy and never a crew-set driver');

// "Add lap" fills the earliest waiting row: the missed lap's blank row first.
foreach ($rows as $r) {
	if ((int) $r['seq'] < (int) $gap['seq']) {
		$a->update('strategy_laps', $r['id'], ['created_by' => $editor], false);
	}
}
$absorbed = [];
$editorRow = ['id' => Uuid::v7(), 'seq' => 99, 'flag' => 'Y', 'lap_ms' => 102000, 'dash_fuel_used_l' => null, 'entered_ms' => null, 'notes' => null, 'deleted_at' => null];
$merged = LapRows::absorbTwin($a, $plan, $editorRow, $absorbed);
check($absorbed === [$gap['id']] && (int) $merged['seq'] === (int) $gap['seq'] && (int) $merged['lap_ms'] === 102000, 'a new lap fills the missed lap\'s blank row first');
$absorbed = [];
$merged = LapRows::absorbTwin($a, $plan, ['id' => Uuid::v7()] + $editorRow, $absorbed);
check($absorbed === [$after['id']] && $merged['telemetry_lap_id'] === $after['telemetry_lap_id'] && (int) $merged['lap_ms'] === 100500, 'then the waiting telemetry row, whose logger lap time wins');

$filled = $a->one('SELECT * FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq = 3', ['p' => $plan]);
$kept = LapRows::keepFilled(['lap_ms' => null, 'dash_fuel_used_l' => 7.0, 'entered_ms' => null] + $filled, $filled);
check((int) $kept['lap_ms'] === 100500 && $kept['dash_fuel_used_l'] === 7.0 && (int) $kept['entered_ms'] === $t0 + 220000, 'an editor save keeps filled values it sends blank, and can overwrite them');
$none = [];
$a->update('strategy_plans', $plan, ['telemetry_fill' => 0]);
check(LapRows::absorbTwin($a, $plan, ['seq' => 2] + $editorRow, $none) === ['seq' => 2] + $editorRow && $none === [], 'with fill off a typed row at that seq is not taken over');
$a->update('strategy_plans', $plan, ['telemetry_fill' => 1]);

// A CSV import on the sheet is never overwritten by live laps.
$plan2 = $a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $entry, 'name' => 'Q', 'race_length_ms' => 900000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($t0 + 1100000)]);
$a->insert('strategy_logger', ['plan_id' => $plan2, 'source_name' => 'session.csv', 'columns_json' => '{"columns":["Oil"],"block":0,"lap_column":"Lap"}', 'rows_json' => '[[{"lap":1,"label":"1","values":{"Oil":99}}]]']);
$tA->ingest(['event_device_id' => 'ed-1', 'items' => [$lapItem(13, $t0 + 1120000)]]);
check($a->value('SELECT rows_json FROM strategy_logger WHERE team_id = :team_id AND plan_id = :p', ['p' => $plan2]) === '[[{"lap":1,"label":"1","values":{"Oil":99}}]]', 'a CSV import is left alone');
check((int) $a->value('SELECT COUNT(*) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p', ['p' => $plan2]) === 1, 'the lap still fills the newest sheet with fill on');
$status = $statusA->statusForPlan($a->find('strategy_plans', $plan2));
check($status['logger_import'] === 'session.csv' && $status['fill'] && $status['car'] === '979' && (int) $status['last_lap']['lap_no'] === 13, 'the status says the logger data holds an import');

// ── Telemetry: race-control flags ───────────────────────────────────────────

// The lap's flag from the full-track periods over it (lap 100–200 s).
$per = fn (string $scope, string $level, int $s, ?int $e) => ['scope' => $scope, 'level' => $level, 'start_ms' => $s * 1000, 'end_ms' => $e === null ? null : $e * 1000];
$lapFlagCases = [
	'green throughout' => [[$per('track', 'green', 0, null)], 'G'],
	'caution throughout' => [[$per('track', 'yellow', 50, 250)], 'Y'],
	'green, then full course yellow' => [[$per('track', 'green', 0, 150), $per('track', 'yellow', 150, null)], 'GY'],
	'code 35, then green' => [[$per('track', 'purple', 0, 120), $per('track', 'green', 120, null)], 'YG'],
	'a caution that came and went inside the lap' => [[$per('track', 'green', 0, 130), $per('track', 'yellow', 130, 160), $per('track', 'green', 160, null)], 'GY'],
	'a period ending as the lap starts says nothing' => [[$per('track', 'yellow', 0, 100), $per('track', 'none', 100, null)], null],
	'no flag data' => [[], null],
	'a flag for this car is not the track\'s' => [[$per('car', 'black', 0, null)], null],
	'red flag in the lap: R, whatever else it saw' => [[$per('track', 'green', 0, 150), $per('track', 'red', 150, null)], 'R'],
	'black flag to every car: B' => [[$per('track', 'yellow', 0, 140), $per('track', 'black', 140, null)], 'B'],
	'red and black in one lap: red wins' => [[$per('track', 'black', 0, 120), $per('track', 'red', 120, null)], 'R'],
];
foreach ($lapFlagCases as $label => [$periods, $want]) {
	check(Telemetry::lapFlag($periods, 100000, 200000) === $want, "lap flag: {$label}");
}

// Car 981 with its own run sheet; flags then laps arrive as podium-tap sends them.
$fCar = $a->insert('assets', ['kind' => 'car', 'nickname' => '981', 'base_km' => 0, 'podium_device' => 'FLAGKEY']);
$fEvent = $a->insert('events', ['name' => 'Flags', 'start_date' => '2026-11-29', 'end_date' => '2026-12-01']);
$fEntry = $a->insert('event_entries', ['event_id' => $fEvent, 'asset_id' => $fCar]);
$fPlan = $a->insert('strategy_plans', ['event_id' => $fEvent, 'entry_id' => $fEntry, 'name' => 'Flag race', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($t0)]);
$flagItem = fn (string $scope, string $state, string $level, int $atMs, string $label = 'x') => ['kind' => 'flag', 'scope' => $scope, 'state' => $state, 'label' => $label, 'level' => $level, 'code' => 1, 'start_utc' => $atMs];
$fSession = ['kind' => 'session', 'device' => ['id' => 'flag-dev', 'streamingKey' => 'FLAGKEY']];
$res = $tA->ingest(['event_device_id' => 'ed-flags', 'items' => [$fSession,
	$flagItem('track', 'green', 'green', $t0 + 1000, 'Green'),
	$flagItem('track', 'fcy', 'yellow', $t0 + 150000, 'Full Course Yellow'),
	$flagItem('track', 'bogus', 'chartreuse', $t0 + 160000),
	$lapItem(1, $t0 + 100500), $lapItem(2, $t0 + 201000)]]);
check($res['flags'] === 2 && $res['ignored'] === 1, 'flag periods are stored; one with an unknown level is ignored');
$fRows = fn () => $a->all('SELECT seq, flag, telemetry_flag FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $fPlan]);
$got = $fRows();
check($got[0]['flag'] === 'G' && (int) $got[0]['telemetry_flag'] === 1, 'a green lap is filled G from the flags');
check($got[1]['flag'] === 'GY' && (int) $got[1]['telemetry_flag'] === 1, 'a lap where the full course yellow came out is filled GY');

// A bridge restart sends the current state again: folded into the period it repeats.
$tA->ingest(['event_device_id' => 'ed-flags', 'items' => [$flagItem('track', 'fcy', 'yellow', $t0 + 230000), $flagItem('track', 'green', 'green', $t0 + 260000, 'Green')]]);
$tA->ingest(['event_device_id' => 'ed-flags', 'items' => [$flagItem('track', 'green', 'green', $t0 + 260000, 'Green')]]);
$fSessionId = $a->value("SELECT id FROM telemetry_sessions WHERE team_id = :team_id AND podium_event_device_id = 'ed-flags'");
$track = $tA->flagPeriods($fSessionId, ['track']);
check(array_column($track, 'state') === ['green', 'fcy', 'green'] && $track[1]['end_ms'] === $t0 + 260000 && $track[2]['end_ms'] === null,
	'a repeated state is folded in, and each period ends when the next starts');

$tA->ingest(['event_device_id' => 'ed-flags', 'items' => [$lapItem(3, $t0 + 301500)]]);
check($fRows()[2]['flag'] === 'YG', 'a lap that started under the yellow and went green is YG');

// A pace lap the crew marked is not overwritten.
$a->insert('strategy_laps', ['plan_id' => $fPlan, 'seq' => 4, 'flag' => 'P', 'created_by' => $editor], false);
$tA->ingest(['event_device_id' => 'ed-flags', 'items' => [$lapItem(4, $t0 + 402000)]]);
check($fRows()[3]['flag'] === 'P' && (int) $fRows()[3]['telemetry_flag'] === 0, 'a lap the crew marked as pace stays pace');

// Editor saves: a stale copy keeps telemetry's flag; a changed one is the crew's.
$gyRow = $a->one('SELECT * FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq = 2', ['p' => $fPlan]);
$stale = LapRows::keepFilled(['flag' => 'G'] + $gyRow, $gyRow, $editor, null, 'G');
check($stale['flag'] === 'GY', 'a save from a browser that had not seen telemetry\'s flag keeps it');
$crew = LapRows::keepFilled(['flag' => 'Y'] + $gyRow, $gyRow, $editor, null, 'GY');
check($crew['flag'] === 'Y' && (int) $crew['telemetry_flag'] === 0, 'the crew changing telemetry\'s flag is final');

// "Add lap" with the flag buttons on G takes the waiting row's race-control flag.
$tA->ingest(['event_device_id' => 'ed-flags', 'items' => [$flagItem('track', 'fcy', 'yellow', $t0 + 420000, 'Full Course Yellow'), $lapItem(5, $t0 + 502500)]]);
$absorbed = [];
$typed = LapRows::absorbTwin($a, $fPlan, ['id' => Uuid::v7(), 'seq' => 5, 'flag' => 'G', 'lap_ms' => null, 'dash_fuel_used_l' => null, 'entered_ms' => null, 'notes' => null, 'deleted_at' => null], $absorbed);
check($typed['flag'] === 'GY' && (int) $typed['telemetry_flag'] === 1 && count($absorbed) === 1, 'a typed lap taking telemetry\'s row takes the flag race control showed');

// The status: current flags, and incidents with the sheet's laps they covered.
$tA->ingest(['event_device_id' => 'ed-flags', 'items' => [$flagItem('car', 'meatball', 'black', $t0 + 430000, 'Meatball'), $flagItem('device', 'pit_timer', 'info', $t0 + 440000)]]);
$fStatus = $statusA->statusForPlan($a->find('strategy_plans', $fPlan));
check($fStatus['flags']['track']['state'] === 'fcy' && $fStatus['flags']['car']['state'] === 'meatball', 'the status carries the flag showing for the track and for the car');
check(array_column($fStatus['incidents'], 'state') === ['meatball', 'fcy', 'fcy'], 'incidents are the caution and car flags, newest first (green and info are not incidents)');
check($fStatus['incidents'][2]['laps'] === [2, 3] && $fStatus['incidents'][2]['end_ms'] === $t0 + 260000, 'an incident says which of the sheet\'s laps it covered and when it ended');
check($statusA->statusForPlan($a->find('strategy_plans', $plan))['flags'] === null, 'a car with no flag data has none in its status');

// Two sheets of one car, a day apart, fed by one telemetry session (one Podium
// event device for the weekend): each sheet shows only its own time's laps,
// fuel and flags, from half an hour before its start until the next sheet's
// time starts.
$min = 60000;
$day = 86400000;
$wCar = $a->insert('assets', ['kind' => 'car', 'nickname' => '982', 'base_km' => 0, 'podium_device' => 'WINKEY', 'podium_fuel_used_channel' => 'calc_fuel_used_l']);
$wEvent = $a->insert('events', ['name' => 'Two races', 'start_date' => '2026-11-29', 'end_date' => '2026-12-04']);
$wEntry = $a->insert('event_entries', ['event_id' => $wEvent, 'asset_id' => $wCar]);
$wPlan = fn (string $name, int $startMs, string $entry) => $a->insert('strategy_plans', ['event_id' => $wEvent, 'entry_id' => $entry, 'name' => $name, 'race_length_ms' => 3600000,
	'race_start_at' => Convert::dt($startMs), 'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
$wRace1 = $wPlan('Race1', $t0, $wEntry);
$wRace2 = $wPlan('Race2', $t0 + $day, $wEntry);
$wStatus = fn (string $plan, int $nowMs) => $statusA->statusForPlan($a->find('strategy_plans', $plan), $nowMs);
$wSample = fn (int $atMs) => ['kind' => 'sample', 'utc' => $atMs, 'data' => ['calc_fuel_used_l' => 12.5, 'calc_fuel_refuels' => 1, 'calc_fuel_trusted' => 1]];
$track = fn (array $st) => $st['flags']['track']['state'] ?? null;
// Race1 overruns its planned hour: red flag at 52 min, green again at 92.
$tA->ingest(['event_device_id' => 'ed-weekend', 'items' => [['kind' => 'session', 'device' => ['id' => 'win-dev', 'streamingKey' => 'WINKEY']],
	$flagItem('track', 'green', 'green', $t0 - 10 * $min, 'Green'),
	$flagItem('track', 'fcy', 'yellow', $t0 + 20 * $min, 'Full Course Yellow'),
	$flagItem('track', 'green', 'green', $t0 + 25 * $min, 'Green'),
	$flagItem('track', 'red', 'red', $t0 + 52 * $min, 'Red flag'),
	$flagItem('track', 'green', 'green', $t0 + 92 * $min, 'Green'),
	$lapItem(50, $t0 + 50 * $min), $lapItem(51, $t0 + 93 * $min), $wSample($t0 + 93 * $min + 10000)]]);
$w1 = $wStatus($wRace1, $t0 + 94 * $min);
check((int) ($w1['last_lap']['lap_no'] ?? 0) === 51 && ($w1['live_fuel']['used_l'] ?? null) === 12.5 && $track($w1) === 'green',
	'a race running past its planned end still shows its laps, live fuel and flags');
check(array_column($w1['incidents'], 'state') === ['red', 'fcy'], 'a sheet shows its own incidents');

// Before Race2's time: nothing of Race1's but the car's last data.
$tA->ingest(['event_device_id' => 'ed-weekend', 'items' => [$wSample($t0 + $day - 60 * $min)]]);
$w2 = $wStatus($wRace2, $t0 + $day - 60 * $min + 10000);
check($w2['incidents'] === [] && $w2['flags'] === null && $w2['last_lap'] === null && $w2['live_fuel'] === null && $w2['pre_start'] === null && $w2['fuel_untrusted'] === false,
	'before its session, a sheet shows no flags, incidents, last lap or live fuel from the race before');
check($w2['last_seen_at'] !== null && Convert::dtToMs((string) $w2['last_seen_at']) === $t0 + $day - 60 * $min, 'before its session, the sheet still says when the car\'s data last came');

// A yellow out from just before Race2's time is still out at its start: Race2's current flag, but Race1's incident.
// Laps on either side of the edge between the two sheets' times: [from, to).
$edge = $t0 + $day - 30 * $min;
$tA->ingest(['event_device_id' => 'ed-weekend', 'items' => [$flagItem('track', 'fcy', 'yellow', $edge - $min, 'Full Course Yellow'),
	$lapItem(52, $edge - 1), $lapItem(1, $edge)]]);
$w2 = $wStatus($wRace2, $edge + 5 * $min);
check($track($w2) === 'fcy' && $w2['incidents'] === [], 'a flag out since shortly before a sheet\'s time is its current flag, not its incident');
check((int) ($w2['last_lap']['lap_no'] ?? 0) === 1, 'a lap ending as a sheet\'s time starts is the sheet\'s');
$w1 = $wStatus($wRace1, $edge + 5 * $min);
check((int) ($w1['last_lap']['lap_no'] ?? 0) === 52 && $w1['live_fuel'] === null, 'a lap ending just before the next sheet\'s time is the earlier sheet\'s; it has no live fuel once that time starts');
check(array_column($w1['incidents'], 'state') === ['fcy', 'red', 'fcy'], 'the earlier sheet keeps its own incidents');
$tA->ingest(['event_device_id' => 'ed-weekend', 'items' => [$wSample($edge - 5000)]]);
check($wStatus($wRace1, $edge - 1)['live_fuel'] !== null, 'live fuel shows until the next sheet\'s time starts');

// A new Podium event device for Race2: Race1's sheet still reads the telemetry session it was on.
$tA->ingest(['event_device_id' => 'ed-weekend-2', 'items' => [['kind' => 'session', 'device' => ['id' => 'win-dev', 'streamingKey' => 'WINKEY']], $lapItem(2, $edge + 4 * $min)]]);
$w1 = $wStatus($wRace1, $edge + 5 * $min);
check((int) ($w1['last_lap']['lap_no'] ?? 0) === 52 && count($w1['incidents']) === 3, 'after its time, a sheet reads the telemetry session that was on during it, not a newer one');

// Practice on one event device, ending 25 min before the race, then the race on another:
// once the race's time is over, the race sheet still reads the race's session.
$pCar = $a->insert('assets', ['kind' => 'car', 'nickname' => '983', 'base_km' => 0, 'podium_device' => 'PRACKEY']);
$pEntry = $a->insert('event_entries', ['event_id' => $wEvent, 'asset_id' => $pCar]);
$pStart = $t0 + 2 * $day;
$pRace = $wPlan('Race', $pStart, $pEntry);
$wPlan('Next day', $pStart + $day, $pEntry);
$pDev = ['kind' => 'session', 'device' => ['id' => 'prac-dev', 'streamingKey' => 'PRACKEY']];
$tA->ingest(['event_device_id' => 'ed-prac', 'items' => [$pDev, $lapItem(9, $pStart - 25 * $min)]]);
$tA->ingest(['event_device_id' => 'ed-race', 'items' => [$pDev, $flagItem('track', 'fcy', 'yellow', $pStart + 20 * $min, 'Full Course Yellow'),
	$flagItem('track', 'green', 'green', $pStart + 25 * $min, 'Green'), $lapItem(30, $pStart + 50 * $min)]]);
$during = $wStatus($pRace, $pStart + 55 * $min);
$after = $wStatus($pRace, $pStart + 2 * $day);
check((int) ($during['last_lap']['lap_no'] ?? 0) === 30 && (int) ($after['last_lap']['lap_no'] ?? 0) === 30 && count($after['incidents']) === 1,
	'a practice session seen just before the race is not the race sheet\'s session afterwards');

// A tight schedule: the car's next sheet starts 75 min after a 1 h race. The race shows until its planned end and half an hour.
$tCar = $a->insert('assets', ['kind' => 'car', 'nickname' => '985', 'base_km' => 0, 'podium_device' => 'TIGHTKEY', 'podium_fuel_used_channel' => 'calc_fuel_used_l']);
$tEntry = $a->insert('event_entries', ['event_id' => $wEvent, 'asset_id' => $tCar]);
$tStart = $t0 + 3 * $day;
$tRace = $wPlan('Sprint 1', $tStart, $tEntry);
$wPlan('Sprint 2', $tStart + 75 * $min, $tEntry);
$tA->ingest(['event_device_id' => 'ed-tight', 'items' => [['kind' => 'session', 'device' => ['id' => 'tight-dev', 'streamingKey' => 'TIGHTKEY']],
	$lapItem(20, $tStart + 50 * $min), $wSample($tStart + 54 * $min)]]);
$tSt = $wStatus($tRace, $tStart + 55 * $min);
check((int) ($tSt['last_lap']['lap_no'] ?? 0) === 20 && $tSt['live_fuel'] !== null, 'a race whose next sheet starts soon after still shows its last lap and live fuel');

// Race1 ends on a red flag and nothing follows it: Race2 never shows that red, before or after its green,
// even when the bridge re-sends it on starting up (folded into Race1's period). The banner shows no flag until race control's next change.
$rCar = $a->insert('assets', ['kind' => 'car', 'nickname' => '984', 'base_km' => 0, 'podium_device' => 'REDKEY']);
$rEntry = $a->insert('event_entries', ['event_id' => $wEvent, 'asset_id' => $rCar]);
$rStart = $t0 + 5 * $day;
$rRace1 = $wPlan('Red 1', $rStart, $rEntry);
$rRace2 = $wPlan('Red 2', $rStart + $day, $rEntry);
$tA->ingest(['event_device_id' => 'ed-red', 'items' => [['kind' => 'session', 'device' => ['id' => 'red-dev', 'streamingKey' => 'REDKEY']],
	$flagItem('track', 'green', 'green', $rStart - 5 * $min, 'Green'), $flagItem('track', 'red', 'red', $rStart + 50 * $min, 'Red flag')]]);
$r2 = $wStatus($rRace2, $rStart + $day - 180 * $min);
check($r2['flags'] === null && $r2['incidents'] === [], 'hours before its session, the last race\'s final red is not on the sheet');
$tA->ingest(['event_device_id' => 'ed-red', 'items' => [$flagItem('track', 'red', 'red', $rStart + $day - 40 * $min, 'Red flag')]]);
$r2 = $wStatus($rRace2, $rStart + $day - 20 * $min);
check($r2['flags'] === null && $r2['incidents'] === [], 'a red re-sent at start-up, folded into the last race\'s, is not the sheet\'s flag or incident');
$tA->ingest(['event_device_id' => 'ed-red', 'items' => [$flagItem('track', 'green', 'green', $rStart + $day - 2 * $min, 'Green'),
	$flagItem('track', 'fcy', 'yellow', $rStart + $day + 10 * $min, 'Full Course Yellow'), $flagItem('track', 'green', 'green', $rStart + $day + 15 * $min, 'Green')]]);
$r2 = $wStatus($rRace2, $rStart + $day + 20 * $min);
check(array_column($r2['incidents'], 'state') === ['fcy'] && $track($r2) === 'green', 'after its green, the sheet\'s incidents are its own, without the last race\'s red');
check(array_column($wStatus($rRace1, $rStart + $day + 20 * $min)['incidents'], 'state') === ['red'], 'the red stays the earlier sheet\'s incident');

// ── Telemetry: concurrency, dates, limits ───────────────────────────────────

// Race: the editor saves lap 1 (holding the sheet's lock) while that lap arrives from
// telemetry in another process: telemetry must wait and fill the editor's row, not add another.
$raceCar = $a->insert('assets', ['kind' => 'car', 'nickname' => '981', 'base_km' => 0, 'podium_device' => 'race-dev']);
$raceEntry = $a->insert('event_entries', ['event_id' => $event, 'asset_id' => $raceCar]);
$racePlan = $a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $raceEntry, 'name' => 'Race 981', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($t0)]);
$tA->ingest(['event_device_id' => 'ed-race', 'items' => [['kind' => 'session', 'device' => ['id' => 'race-dev']]]]);
$runAll = function (array $jobs) use ($host, $user, $pass, $name, $teamA): array {
	$procs = [];
	$pipes = [];
	foreach ($jobs as $i => [$mode, $arg, $start]) {
		$procs[$i] = proc_open([PHP_BINARY, __DIR__ . '/telemetry-worker.php', $host, $user, $pass, $name, $teamA, $mode, $arg, (string) $start],
			[1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes[$i]);
	}
	$out = [];
	foreach ($procs as $i => $proc) {
		$out[$i] = trim(stream_get_contents($pipes[$i][1]) . stream_get_contents($pipes[$i][2]));
		proc_close($proc);
	}
	return $out;
};
$raceOut = $runAll([['editor', $racePlan, $t0], ['lap', 'ed-race', $t0 - 99500]]);
$raceRows = $a->all('SELECT seq, telemetry_lap_id FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $racePlan]);
check(count($raceRows) === 1 && $raceRows[0]['telemetry_lap_id'] !== null, 'a lap the editor saves while it arrives from telemetry is filled, not duplicated (' . implode(' | ', $raceOut) . ')');

// "Add lap" after telemetry's row arrived: the editor's new lap takes the
// earliest unclaimed telemetry row, whatever seq the browser gave it.
$tA->ingest(['event_device_id' => 'ed-race', 'items' => [$lapItem(2, $t0 + 201000), $lapItem(3, $t0 + 302000)]]);
$unclaimed = $a->all('SELECT id, seq FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND created_by IS NULL AND deleted_at IS NULL ORDER BY seq', ['p' => $racePlan]);
check(count($unclaimed) === 2 && (int) $unclaimed[0]['seq'] === 2, 'telemetry added two unclaimed rows');
$absorbed = [];
$newLap = ['id' => Uuid::v7(), 'seq' => 4, 'flag' => 'Y', 'lap_ms' => null, 'dash_fuel_used_l' => null, 'entered_ms' => null, 'notes' => 'traffic', 'deleted_at' => null];
$merged = LapRows::absorbTwin($a, $racePlan, $newLap, $absorbed);
check($absorbed === [$unclaimed[0]['id']] && (int) $merged['seq'] === 2 && (int) $merged['lap_ms'] === 100500 && $merged['notes'] === 'traffic', 'a new lap typed while telemetry rows wait takes the earliest of them');
$claimed = LapRows::keepFilled(['created_by' => null] + $a->find('strategy_laps', $unclaimed[1]['id']), $a->find('strategy_laps', $unclaimed[1]['id']), $editor);
check($claimed['created_by'] === $editor, 'the editor saving a telemetry row claims it');
$a->update('strategy_plans', $racePlan, ['telemetry_fill' => 0]);
$absorbed = [];
check(LapRows::absorbTwin($a, $racePlan, ['seq' => 9] + $newLap, $absorbed)['seq'] === 9 && $absorbed === [], 'with fill off a new lap is just appended');
$a->update('strategy_plans', $racePlan, ['telemetry_fill' => 1]);

// A sheet left with fill on doesn't take laps from another weekend.
$oldEvent = $a->insert('events', ['name' => 'Old weekend', 'start_date' => '2026-10-01', 'end_date' => '2026-10-02']);
$oldEntry = $a->insert('event_entries', ['event_id' => $oldEvent, 'asset_id' => $car2]);
$oldPlan = $a->insert('strategy_plans', ['event_id' => $oldEvent, 'entry_id' => $oldEntry, 'name' => 'Old race', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'telemetry_fill' => 1, 'telemetry_from_at' => '2026-10-01 12:00:00.000']);
$res = $tA->ingest(['event_device_id' => 'ed-2', 'items' => [$lapItem(1, $t0 + 900000)]]);
check($res['filled'] === 0 && (int) $a->value('SELECT COUNT(*) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p', ['p' => $oldPlan]) === 0, 'laps outside the event\'s dates don\'t fill its sheet');
check(Fill::eventCovers(['start_date' => '2026-11-29', 'end_date' => '2026-11-29'], 'America/Los_Angeles', '2026-11-30 07:30:00.000'), 'an event covers its last day in track time (UTC is already the next day)');
check(!Fill::eventCovers(['start_date' => '2026-11-27', 'end_date' => '2026-11-28'], 'UTC', '2026-11-30 07:30:00.000'), 'two days after the event is outside it');

// Bodies that can never be accepted: too big once unzipped, dates out of range.
check(Keys::decodeBody(gzencode('{"a":"' . str_repeat('x', 11_000_000) . '"}'), 'gzip') === null, 'a body over 10 MB once unzipped is refused');
$res = $tA->ingest(['event_device_id' => 'ed-dates', 'items' => [['kind' => 'session', 'start_time' => '0001-01-01T00:00:00Z']]]);
check($a->value("SELECT started_at FROM telemetry_sessions WHERE team_id = :team_id AND podium_event_device_id = 'ed-dates'") === null, 'an out-of-range start time is dropped, not a database error');

// Device id beats streaming key when they point at different cars.
$byKey = $a->insert('assets', ['kind' => 'car', 'nickname' => 'K', 'base_km' => 0, 'podium_device' => 'AA-KEY']);
$byId = $a->insert('assets', ['kind' => 'car', 'nickname' => 'D', 'base_km' => 0, 'podium_device' => 'zz-dev']);
$tA->ingest(['event_device_id' => 'ed-both', 'items' => [['kind' => 'session', 'device' => ['id' => 'zz-dev', 'streamingKey' => 'AA-KEY']]]]);
check($a->value("SELECT asset_id FROM telemetry_sessions WHERE team_id = :team_id AND podium_event_device_id = 'ed-both'") === $byId, 'a device id match wins over a streaming key match');

// Dash used is filled only from a count podium-tap vouches for (calc_fuel_trusted stayed 1 all lap).
$fuelCar = $a->insert('assets', ['kind' => 'car', 'nickname' => '982', 'base_km' => 0, 'podium_device' => 'gap-dev', 'podium_fuel_used_channel' => 'calc_fuel_used_l']);
$fuelEntry = $a->insert('event_entries', ['event_id' => $event, 'asset_id' => $fuelCar]);
$fuelPlan = $a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $fuelEntry, 'name' => 'Race 982', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($t0)]);
$tA->ingest(['event_device_id' => 'ed-gap', 'items' => [['kind' => 'session', 'device' => ['id' => 'gap-dev']]]]);
$fuelLap = fn (int $n, array $used, array $trust, float $refuels) => $lapItem($n, $t0 + $n * 101000, ['stats' => [
	'calc_fuel_used_l' => ['min' => min($used), 'max' => max($used), 'avg' => 1, 'first' => $used[0], 'last' => $used[count($used) - 1], 'n' => 1000],
	'calc_fuel_trusted' => ['min' => min($trust), 'max' => max($trust), 'avg' => 1, 'first' => $trust[0], 'last' => $trust[count($trust) - 1], 'n' => 1000],
	'calc_fuel_refuels' => $counter($refuels)]]);
$fuelRows = fn () => array_map(fn ($r) => [$r['dash_fuel_used_l'] === null ? null : (float) $r['dash_fuel_used_l'], (int) $r['is_pit']],
	$a->all('SELECT dash_fuel_used_l, is_pit FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $fuelPlan]));
$tA->ingest(['event_device_id' => 'ed-gap', 'items' => [$fuelLap(1, [0, 2.6], [1, 1], 0), $fuelLap(2, [2.6, 5.2], [1, 0], 0), $fuelLap(3, [5.2, 7.8], [0, 0], 0)]]);
check($fuelRows() === [[2.6, 0], [null, 0], [null, 0]], 'Dash used is filled only for laps the count was trusted throughout');
check($statusA->statusForPlan($a->find('strategy_plans', $fuelPlan))['fuel_untrusted'] === true, 'the status line says the fuel count isn\'t trusted');
// The refuel that makes it trusted again: the reading before the fill isn't, the one after is.
$tA->ingest(['event_device_id' => 'ed-gap', 'items' => [$fuelLap(4, [8.5, 9.0, 0.0, 1.1], [0, 1], 1), $fuelLap(5, [1.1, 3.7], [1, 1], 1)]]);
check($fuelRows() === [[2.6, 0], [null, 0], [null, 0], [null, 1], [3.7, 0]], 'the refuel lap is the stop; Dash used waits for a trusted count, then resumes');
check((float) $a->value('SELECT telemetry_fuel_after_l FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq = 4', ['p' => $fuelPlan]) === 1.1, 'the trusted reading after the fill is kept for the row');
check($statusA->statusForPlan($a->find('strategy_plans', $fuelPlan))['fuel_untrusted'] === false, 'the status line clears once the count is trusted');
// The logger power-cycles (a new Podium session): the previous lap is the car's, not the session's.
$tA->ingest(['event_device_id' => 'ed-gap-2', 'items' => [['kind' => 'session', 'device' => ['id' => 'gap-dev']], $fuelLap(6, [3.7, 6.3], [1, 1], 1), $fuelLap(7, [6.3, 6.9, 0.0, 0.5], [1, 1], 2)]]);
$fr = $fuelRows();
check($fr[5] === [6.3, 0] && $fr[6] === [6.9, 1], 'a refuel is spotted against the car\'s previous lap across Podium sessions');
// The fill registered on the crossing sample: this lap's highest reading is after the fill, so before = the previous lap's last.
$tA->ingest(['event_device_id' => 'ed-gap-2', 'items' => [$fuelLap(8, [0.5, 3.1], [1, 1], 2), $fuelLap(9, [0.0, 2.0], [1, 1], 3)]]);
$fr = $fuelRows();
check($fr[8] === [3.1, 1], 'a refuel at the start of the lap takes the reading before it from the previous lap');
// A refuel count going backwards is a different counter (another laptop): not trusted.
$tA->ingest(['event_device_id' => 'ed-gap-2', 'items' => [$fuelLap(10, [2.0, 4.6], [1, 1], 0)]]);
$fr = $fuelRows();
check($fr[9] === [null, 0], 'a refuel count going backwards isn\'t trusted');

// The newest live sample's fuel channels ride in the status, for the readout between lap crossings.
$liveAt = $t0 + 11 * 101000;
$tA->ingest(['event_device_id' => 'ed-gap-2', 'items' => [['kind' => 'sample', 'utc' => $liveAt, 'data' => ['calc_fuel_used_l' => 2.5, 'calc_fuel_refuels' => 3, 'calc_fuel_trusted' => 1]]]]);
$liveStatus = fn (int $nowMs) => $statusA->statusForPlan($a->find('strategy_plans', $fuelPlan), $nowMs)['live_fuel'];
$lf = $liveStatus($liveAt + 5000);
check(is_array($lf) && $lf['used_l'] === 2.5 && $lf['refuels'] === 3 && $lf['trusted'] === 1 && $lf['utc'] === Convert::dt($liveAt), 'live fuel: the newest sample\'s used, refuels and trusted');
check($lf['lap_refuels'] === 0, 'live fuel: the refuel count at the end of the newest lap, to tell a newer refuel');
check($liveStatus($liveAt + 90000) === null, 'live fuel: a sample older than a minute is null');
$tA->ingest(['event_device_id' => 'ed-gap-2', 'items' => [['kind' => 'sample', 'utc' => $liveAt + 5000, 'data' => ['calc_fuel_used_l' => 2.6]]]]);
check($liveStatus($liveAt + 6000) === null, 'live fuel: a sample without the refuel and trusted channels is null');
$a->update('assets', $fuelCar, ['podium_fuel_used_channel' => null]);
check($liveStatus($liveAt + 6000) === null, 'live fuel: a car with no fuel channel is null');
$a->update('assets', $fuelCar, ['podium_fuel_used_channel' => 'calc_fuel_used_l']);

// Two laptops on one car: fuel follows the first bridge seen; the other's laps don't fill Dash used or stops.
$bCar = $a->insert('assets', ['kind' => 'car', 'nickname' => '984', 'base_km' => 0, 'podium_device' => 'two-dev', 'podium_fuel_used_channel' => 'calc_fuel_used_l']);
$bEntry = $a->insert('event_entries', ['event_id' => $event, 'asset_id' => $bCar]);
$bPlan = $a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $bEntry, 'name' => 'Race 984', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($t0)]);
$tA->ingest(['bridge_id' => 'laptop-A', 'event_device_id' => 'ed-two', 'items' => [['kind' => 'session', 'device' => ['id' => 'two-dev']], $fuelLap(1, [0, 2.6], [1, 1], 0)]]);
$tA->ingest(['bridge_id' => 'laptop-B', 'event_device_id' => 'ed-two', 'items' => [$fuelLap(1, [9, 9.5], [1, 1], 7), $fuelLap(2, [0, 0.4, 0.0, 1.0], [1, 1], 8)]]);
$bRows = $a->all('SELECT dash_fuel_used_l, is_pit, lap_ms FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $bPlan]);
check(count($bRows) === 2 && (float) $bRows[0]['dash_fuel_used_l'] === 2.6 && $bRows[1]['dash_fuel_used_l'] === null && (int) $bRows[1]['is_pit'] === 0 && (int) $bRows[1]['lap_ms'] === 100500,
	'a second laptop\'s laps fill lap times but never Dash used or stops');
check(str_contains((string) $a->value("SELECT stats_json FROM telemetry_laps tl JOIN telemetry_sessions ts ON ts.id = tl.session_id WHERE tl.team_id = :team_id AND ts.podium_event_device_id = 'ed-two' AND tl.lap_no = 1"), '"last":2.6'),
	'the second laptop doesn\'t overwrite the first one\'s copy of a lap');
check($statusA->statusForPlan($a->find('strategy_plans', $bPlan))['second_bridge'] === true, 'the status line says a second laptop is ignored for fuel');

// The track session telemetry keeps current isn't a change-log line per lap.
check((int) $a->value("SELECT COUNT(*) FROM audit_log WHERE team_id = :team_id AND entity_type = 'track_sessions' AND entity_id = :id", ['id' => $sessionId]) === 0,
	'telemetry\'s track session updates stay out of the change log');

// A second laptop's copy of a lap arrives before the fuel laptop's: the fuel laptop's copy
// replaces it and brings the fuel (and the refuel stop) the row didn't get the first time.
$pCar = $a->insert('assets', ['kind' => 'car', 'nickname' => '985', 'base_km' => 0, 'podium_device' => 'p-dev', 'podium_fuel_used_channel' => 'calc_fuel_used_l']);
$pEntry = $a->insert('event_entries', ['event_id' => $event, 'asset_id' => $pCar]);
$pPlan = $a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $pEntry, 'name' => 'Race 985', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($t0)]);
$pRows = fn () => array_map(fn ($r) => [$r['dash_fuel_used_l'] === null ? null : (float) $r['dash_fuel_used_l'], (int) $r['is_pit']],
	$a->all('SELECT dash_fuel_used_l, is_pit FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $pPlan]));
$tA->ingest(['bridge_id' => 'A', 'event_device_id' => 'ed-p', 'items' => [['kind' => 'session', 'device' => ['id' => 'p-dev']], $fuelLap(1, [0, 2.6], [1, 1], 5)]]);
$tA->ingest(['bridge_id' => 'B', 'event_device_id' => 'ed-p', 'items' => [$fuelLap(2, [0, 0.4, 0.0, 1.0], [1, 1], 2)]]);
check($pRows() === [[2.6, 0], [null, 0]], 'the second laptop\'s lap fills the lap time only');
$pLap2 = $a->value('SELECT id FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq = 2', ['p' => $pPlan]);
$a->update('strategy_laps', $pLap2, ['driver_person_id' => $drvA, 'driver_carried' => 1], false);
$tA->ingest(['bridge_id' => 'A', 'event_device_id' => 'ed-p', 'items' => [$fuelLap(2, [2.6, 3.0, 0.0, 1.0], [1, 1], 6), $fuelLap(3, [1.0, 3.6], [1, 1], 6)]]);
check($pRows() === [[2.6, 0], [3.0, 1], [3.6, 0]], 'the fuel laptop\'s copy arriving later brings Dash used and the refuel stop');
check($a->find('strategy_laps', $pLap2)['driver_person_id'] === null, 'a stop ticked by late fuel clears the row\'s carried driver');
check(str_contains((string) $a->value("SELECT stats_json FROM telemetry_laps tl JOIN telemetry_sessions ts ON ts.id = tl.session_id WHERE tl.team_id = :team_id AND ts.podium_event_device_id = 'ed-p' AND tl.lap_no = 2"), '"last":6'),
	'the fuel laptop\'s copy replaces the other one\'s');
$tA->ingest(['bridge_id' => 'B', 'event_device_id' => 'ed-p', 'items' => [$fuelLap(4, [0, 0.5], [1, 1], 2)]]);
$tA->ingest(['bridge_id' => 'A', 'event_device_id' => 'ed-p', 'items' => [$fuelLap(5, [3.6, 6.2], [1, 1], 6)]]);
$pr = $pRows();
check(end($pr) === [6.2, 0], 'refuel counts are compared only with the fuel laptop\'s laps');
$tA->ingest(['event_device_id' => 'ed-p', 'items' => [$fuelLap(6, [6.2, 6.5, 0.0, 0.3], [1, 1], 9)]]);
$pr = $pRows();
check(end($pr) === [null, 0], 'a batch without a laptop id doesn\'t take over the fuel');

// The crew ticked the in-lap and the out-lap before telemetry filled them: both stops stay theirs.
$qCar = $a->insert('assets', ['kind' => 'car', 'nickname' => '986', 'base_km' => 0, 'podium_device' => 'q-dev', 'podium_fuel_used_channel' => 'calc_fuel_used_l']);
$qEntry = $a->insert('event_entries', ['event_id' => $event, 'asset_id' => $qCar]);
$qPlan = $a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $qEntry, 'name' => 'Race 986', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($t0)]);
$tA->ingest(['event_device_id' => 'ed-q', 'items' => [['kind' => 'session', 'device' => ['id' => 'q-dev']], $fuelLap(1, [0, 2.6], [1, 1], 0)]]);
$a->insert('strategy_laps', ['plan_id' => $qPlan, 'seq' => 2, 'flag' => 'G', 'is_pit' => 1, 'created_by' => $editor], false);
$a->insert('strategy_laps', ['plan_id' => $qPlan, 'seq' => 3, 'flag' => 'G', 'is_pit' => 1, 'created_by' => $editor], false);
$tA->ingest(['event_device_id' => 'ed-q', 'items' => [$fuelLap(2, [2.6, 5.2], [1, 1], 0), $fuelLap(3, [5.2, 5.5, 0.0, 1.0], [1, 1], 1)]]);
$qRows = array_map(fn ($r) => [(int) $r['seq'], (int) $r['is_pit']], $a->all('SELECT seq, is_pit FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $qPlan]));
check($qRows === [[1, 0], [2, 1], [3, 1]], 'crew ticks on an in-lap and the out-lap both survive');

// A save from a sheet that hadn't seen telemetry's stop yet doesn't untick it.
$stale = $a->one('SELECT * FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq = 4', ['p' => $fuelPlan]);
check((int) $stale['is_pit'] === 1 && (int) $stale['telemetry_pit'] === 1, 'telemetry ticked this stop');
$kept = LapRows::keepFilled(['is_pit' => 0] + $stale, $stale, $editor, 0);
check((int) $kept['is_pit'] === 1 && (int) ($kept['telemetry_pit_crew'] ?? 0) === 0, 'a save that didn\'t touch the pit tick keeps telemetry\'s stop');
$kept = LapRows::keepFilled(['is_pit' => 0] + $stale, $stale, $editor, 1);
check((int) $kept['is_pit'] === 0 && (int) $kept['telemetry_pit_crew'] === 1, 'unticking it in the form is the crew\'s decision');

// A refuel during laps telemetry missed: no stop is guessed, the arriving lap says so.
$tA->ingest(['event_device_id' => 'ed-gap-2', 'items' => [$lapItem(12, $t0 + 12 * 101000, ['laps_skipped' => 1, 'stats' => [
	'calc_fuel_used_l' => ['min' => 0.5, 'max' => 2.0, 'avg' => 1, 'first' => 0.5, 'last' => 2.0, 'n' => 1000], 'calc_fuel_trusted' => $counter(1), 'calc_fuel_refuels' => $counter(4)]])]]);
$last = $a->one('SELECT * FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq DESC LIMIT 1', ['p' => $fuelPlan]);
check((int) $last['is_pit'] === 0 && (int) $last['telemetry_pit'] === 0 && $last['dash_fuel_used_l'] === null && $last['notes'] === 'refuel during missed laps',
	'a refuel during missed laps ticks nothing and notes it on the arriving lap');

// The crew unticking their in-lap after the stop moved there takes back the reading telemetry put on it.
$p2 = $a->one('SELECT * FROM strategy_laps WHERE team_id = :team_id AND id = :id', ['id' => $inLap2['id']]);
check((float) $p2['dash_fuel_used_l'] === 25.0, 'the in-lap holds the reading before the fill');
$a->update('strategy_laps', $outLap2['id'], ['telemetry_pit_crew' => 0, 'is_pit' => 0]);
$a->update('strategy_laps', $inLap2['id'], ['is_pit' => 0]);
LapRows::reconcile($a, $plan);
check((int) $a->find('strategy_laps', $outLap2['id'])['is_pit'] === 1 && $a->find('strategy_laps', $inLap2['id'])['dash_fuel_used_l'] === null,
	'the stop moves back and the in-lap loses telemetry\'s reading');

// READ COMMITTED is refused for writes with statement-based binary logging (MySQL 5.7).
check(!Telemetry::readCommittedSafe('1', 'STATEMENT') && Telemetry::readCommittedSafe('1', 'MIXED') && Telemetry::readCommittedSafe('1', 'ROW') && Telemetry::readCommittedSafe('0', 'STATEMENT'),
	'READ COMMITTED is used unless the binary log is on in STATEMENT format');

// A car with no Podium device and fill off: no telemetry line, no queries.
$plainCar = $a->insert('assets', ['kind' => 'car', 'nickname' => '983', 'base_km' => 0]);
$plainEntry = $a->insert('event_entries', ['event_id' => $event, 'asset_id' => $plainCar]);
$plainPlan = $a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $plainEntry, 'name' => 'No logger', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
check(($statusA->statusForPlan($a->find('strategy_plans', $plainPlan))['hidden'] ?? false) === true, 'a sheet whose car has no Podium device hides the telemetry line');

// Two cars of one team filling at once must not deadlock.
$dl = [];
foreach (['dl-1', 'dl-2'] as $i => $dev) {
	$dlCar = $a->insert('assets', ['kind' => 'car', 'nickname' => "99$i", 'base_km' => 0, 'podium_device' => $dev]);
	$dlEntry = $a->insert('event_entries', ['event_id' => $event, 'asset_id' => $dlCar]);
	$a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $dlEntry, 'name' => "R $dev", 'race_length_ms' => 3600000,
		'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($t0)]);
	$tA->ingest(['event_device_id' => "ed-$dev", 'items' => [['kind' => 'session', 'device' => ['id' => $dev]]]]);
}
$out = $runAll([['car', 'ed-dl-1', $t0], ['car', 'ed-dl-2', $t0 + 1000]]);
check(str_contains($out[0], 'filled=1') && str_contains($out[1], 'filled=1'), 'two cars of one team filling at the same time both succeed (' . trim(implode(' | ', $out)) . ')');

// ── Lap times: official timing, then telemetry, then typed ───────────────────

check(Timing::window(100000) === 20000 && Timing::window(10000) === 4000 && Timing::window(60000) === 15000, 'a crossing matches within a quarter lap, 4 to 20 s');
check(Timing::sourceAfterSave(90000, ['lap_ms' => 90000, 'lap_source' => 'official']) === 'official'
	&& Timing::sourceAfterSave(90500, ['lap_ms' => 90000, 'lap_source' => 'official']) === 'manual'
	&& Timing::sourceAfterSave(null, ['lap_ms' => 90000, 'lap_source' => 'official']) === null, 'saving the same time keeps its source; a changed time is the crew\'s');
$T = (int) floor(microtime(true) * 1000) - 3600000;   // an hour ago: within what a browser may send
$tmCar = $a->insert('assets', ['kind' => 'car', 'nickname' => '62', 'base_km' => 0, 'podium_device' => 'TIMEKEY']);
$tmEvent = $a->insert('events', ['name' => 'Timing test', 'start_date' => gmdate('Y-m-d', intdiv($T, 1000) - 86400), 'end_date' => gmdate('Y-m-d', intdiv($T, 1000) + 86400)]);
$tmEntry = $a->insert('event_entries', ['event_id' => $tmEvent, 'asset_id' => $tmCar, 'race_number' => '62']);
$tmPlan = $a->insert('strategy_plans', ['event_id' => $tmEvent, 'entry_id' => $tmEntry, 'name' => 'P1', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
$tmRows = fn () => $a->all('SELECT * FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $tmPlan]);
$tmPlanRow = fn () => $a->find('strategy_plans', $tmPlan);
$timing = new Timing($a);
// Lap n crossed at T + n × 100 s; Race Monitor says 100.000 s, the logger 100.2 s and 1.5 s later on its clock.
$off = fn (int $n) => ['lap' => $n, 'lap_ms' => 100000, 'total_ms' => $n * 100000, 'crossed_ms' => $T + $n * 100000];
$tele = fn (int $n) => ['kind' => 'lap', 'lap' => $n, 'lap_time_s' => 100.2, 'start_utc' => $T + $n * 100000 + 1500 - 100200, 'end_utc' => $T + $n * 100000 + 1500, 'partial' => false, 'laps_skipped' => 0];
$tA->ingest(['event_device_id' => 'ed-tm', 'items' => [['kind' => 'session', 'device' => ['id' => 'TIMEKEY', 'streamingKey' => 'TIMEKEY']]]]);

$r = $timing->record($tmPlanRow(), $tmCar, '62', 'rm:1:5', 'Practice 1', [$off(1), $off(2), 'junk', ['lap' => 3, 'lap_ms' => 5]]);
check($r['recorded'] === 2 && $r['filled'] === 0 && $tmRows() === [], 'with official fill off, laps are kept for the car but the lap log is untouched');
$r = $timing->record($tmPlanRow(), $tmCar, '62', 'rm:1:5', 'Practice 1', [$off(1), $off(2)]);
check($r['recorded'] === 0 && (int) $a->value('SELECT COUNT(*) FROM timing_laps WHERE team_id = :team_id AND asset_id = :c', ['c' => $tmCar]) === 2, 'the same laps sent again (a second screen) are kept once');

$tA->ingest(['event_device_id' => 'ed-tm', 'items' => [$tele(1)]]);
$t1 = $a->one('SELECT * FROM timing_laps WHERE team_id = :team_id AND asset_id = :c AND lap_no = 1', ['c' => $tmCar]);
check($t1['telemetry_lap_id'] !== null && (int) $t1['telemetry_lap_ms'] === 100200 && (int) $t1['lap_delta_ms'] === 200 && (int) $t1['clock_offset_ms'] === 1500,
	'a telemetry lap arriving after the official one is paired with it: both times, the difference and the clock offset are kept');

// Fill on, with the crew's lap 3 typed 8 s after the car crossed, and telemetry fill on too.
$a->update('strategy_plans', $tmPlan, ['timing_fill' => 1, 'timing_from_at' => Convert::dt($T + 250000), 'timing_seq_base' => 0,
	'telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($T + 250000), 'telemetry_seq_base' => 0]);
$typed3 = $a->insert('strategy_laps', ['plan_id' => $tmPlan, 'seq' => 1, 'flag' => 'G', 'lap_ms' => 101300, 'lap_source' => 'manual', 'entered_ms' => $T + 308000, 'created_by' => $editor], false);
$r = $timing->record($tmPlanRow(), $tmCar, '62', 'rm:1:5', 'Practice 1', [$off(2), $off(3)]);
$rows = $tmRows();
check($r['filled'] === 1 && count($rows) === 1, 'laps that crossed before fill was switched on are left out');
check((int) $rows[0]['lap_ms'] === 100000 && $rows[0]['lap_source'] === 'official' && $rows[0]['timing_lap_id'] !== null && (int) $rows[0]['entered_ms'] === $T + 308000,
	'official timing replaces the time typed at the line, and keeps the row\'s clock time');

// Lap 4: official first, then telemetry: one row, official time, telemetry linked.
$timing->record($tmPlanRow(), $tmCar, '62', 'rm:1:5', 'Practice 1', [$off(4)]);
$tA->ingest(['event_device_id' => 'ed-tm', 'items' => [$tele(4)]]);
$rows = $tmRows();
check(count($rows) === 2 && (int) $rows[1]['lap_ms'] === 100000 && $rows[1]['lap_source'] === 'official' && $rows[1]['telemetry_lap_id'] !== null,
	'telemetry for a lap official timing filled joins its row and leaves the official time');
check((int) $a->value('SELECT lap_delta_ms FROM timing_laps WHERE team_id = :team_id AND asset_id = :c AND lap_no = 4', ['c' => $tmCar]) === 200, 'and the pair is recorded');

// Lap 5: telemetry first (official is late), then official: one row, official time wins.
$tA->ingest(['event_device_id' => 'ed-tm', 'items' => [$tele(5)]]);
$rows = $tmRows();
check(count($rows) === 3 && (int) $rows[2]['lap_ms'] === 100200 && $rows[2]['lap_source'] === 'telemetry', 'with no official lap yet, telemetry fills the row');
$timing->record($tmPlanRow(), $tmCar, '62', 'rm:1:5', 'Practice 1', [$off(5)]);
$rows = $tmRows();
check(count($rows) === 3 && (int) $rows[2]['lap_ms'] === 100000 && $rows[2]['lap_source'] === 'official', 'official timing arriving later replaces telemetry\'s time on the same row');

// Lap 7 with lap 6 missing everywhere: a blank row is kept for 6.
$timing->record($tmPlanRow(), $tmCar, '62', 'rm:1:5', 'Practice 1', [$off(7)]);
$rows = $tmRows();
check(count($rows) === 5 && $rows[3]['lap_ms'] === null && (int) $rows[3]['telemetry_placeholder'] === 1 && (int) $rows[4]['lap_ms'] === 100000,
	'a lap official timing skipped gets a blank row, and the next lap the row after it');

// The crew corrects an official time: theirs stays, marked manual.
$fixed = LapRows::keepFilled(['lap_ms' => 99900, 'flag' => 'G'], $rows[2], $editor);
$same = LapRows::keepFilled(['lap_ms' => null, 'flag' => 'G'], $rows[2], $editor);
check($fixed['lap_source'] === 'manual' && (int) $same['lap_ms'] === 100000 && $same['lap_source'] === 'official', 'a changed time is the crew\'s; a save sending it blank keeps official timing\'s');

// A new session while the sheet still fills from the first: not mixed in.
$r = $timing->record($tmPlanRow(), $tmCar, '62', 'rm:2:6', 'Practice 2', [['lap' => 1, 'lap_ms' => 99000, 'total_ms' => 99000, 'crossed_ms' => $T + 900000]]);
check($r['filled'] === 0 && str_contains((string) $r['note'], 'Practice 2') && count($tmRows()) === 5, 'laps from another timing session don\'t fill a sheet already filling from one');
check((int) $b->value('SELECT COUNT(*) FROM timing_laps WHERE team_id = :team_id') === 0, 'another team sees none of it');

// saveLaps' batch: new rows carry the driver, a crew edit cascades, a correction fixes the run.
$ctl = new \RaceWorks\Controllers\Strategy\SettingsController();
$lapLog = new \RaceWorks\LapLog();
$people = [$drvA => 0, $drvB => 1];
$sl = fn (string $pl, array $laps) => (function () use ($lapLog, $a, $pl, $laps, $people) {
	$saved = $rej = $abs = [];
	$a->transaction(function ($sc) use ($lapLog, $pl, $laps, $people, &$saved, &$rej, &$abs) {
		$lapLog->storeLaps($sc, ['id' => $pl], $laps, $people, $saved, $rej, $abs);
	});
	return [$saved, $rej];
})();
$slLap = fn (string $id, int $n, array $x = []) => ['id' => $id, 'seq' => $n, 'flag' => 'G'] + $x;
$slPlan = fn () => $a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $entry, 'name' => 'SL', 'race_length_ms' => 900000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
$slDrivers = fn (string $pl) => array_map(fn ($r) => $r['driver_person_id'], $a->all('SELECT driver_person_id FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $pl]));
$sp = $slPlan();
// The fueling switch on a sheet: changes the event, moves every sheet's revision, is audited, refuses anything but rig and jugs.
$fuSheet2 = $a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $entry, 'name' => 'FU2', 'race_length_ms' => 900000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
$fuSet = function (string $planId, $mode) use ($ctl) {
	$req = new \RaceWorks\Core\Request('POST', '/strategy/' . $planId . '/fueling');
	(new ReflectionProperty($req, 'rawBody'))->setValue($req, json_encode(['fueling' => $mode]));
	return $ctl->setFueling($req, $planId);
};
$fuRev = fn (string $planId) => (int) $a->value('SELECT revision FROM strategy_plans WHERE id = :id AND team_id = :team_id', ['id' => $planId]);
$fuBefore = [$fuRev($sp), $fuRev($fuSheet2)];
$fuRes = $fuSet($sp, 'jugs');
check($fuRes->status === 200 && $a->value('SELECT fueling FROM events WHERE id = :id AND team_id = :team_id', ['id' => $event]) === 'jugs'
	&& json_decode($fuRes->body, true)['plan']['fueling'] === 'jugs', 'fueling switch: the event changes and the answer carries the new mode');
check($fuRev($sp) === $fuBefore[0] + 1 && $fuRev($fuSheet2) === $fuBefore[1] + 1, 'fueling switch: every sheet at the event gets a new revision');
check((int) $a->value("SELECT COUNT(*) FROM audit_log WHERE team_id = :team_id AND entity_type = 'events' AND entity_id = :id AND changes LIKE '%fueling%'", ['id' => $event]) >= 1, 'fueling switch: audited on the event');
check($fuSet($sp, 'tanker')->status === 422 && $fuSet($sp, null)->status === 422 && $a->value('SELECT fueling FROM events WHERE id = :id AND team_id = :team_id', ['id' => $event]) === 'jugs', 'fueling switch: any other value is refused and changes nothing');
$fuSet($sp, 'rig');
check($a->value('SELECT fueling FROM events WHERE id = :id AND team_id = :team_id', ['id' => $event]) === 'rig', 'fueling switch: and back');
check(\RaceWorks\Core\Perm::roleCan('engineer', 'core.edit') && !\RaceWorks\Core\Perm::roleCan('viewer', 'core.edit'), 'fueling switch: the route needs core.edit (engineers yes, viewers no)');
$ids = array_map(fn () => Uuid::v7(), range(0, 5));
[$saved] = $sl($sp, [$slLap($ids[0], 1, ['driver_person_id' => $drvA]), $slLap($ids[2], 3), $slLap($ids[1], 2)]);
check(count($saved) === 3 && $slDrivers($sp) === [$drvA, $drvA, $drvA], 'saveLaps: new rows with no driver take the previous row\'s, a batch carrying it down in seq order');
[$saved] = $sl($sp, [$slLap($ids[3], 4, ['is_pit' => 1]), $slLap($ids[4], 5)]);
check($slDrivers($sp) === [$drvA, $drvA, $drvA, null, null], 'saveLaps: a new pit row starts blank, and the row after it carries that blank');
$sl($sp, [$slLap($ids[3], 4, ['is_pit' => 1, 'driver_person_id' => $drvB])]);
check($slDrivers($sp) === [$drvA, $drvA, $drvA, $drvB, $drvB], 'saveLaps: the crew naming the incoming driver on the pit row fills the rows after it');
$sl($sp, [$slLap($ids[1], 2, ['driver_person_id' => $drvB])]);
check($slDrivers($sp) === [$drvA, $drvB, $drvB, $drvB, $drvB], 'saveLaps: editing a driver corrects the carried copies of the old one up to the pit row (exclusive)');
$sl($sp, [$slLap($ids[1], 2, ['driver_person_id' => null])]);
check($slDrivers($sp) === [$drvA, null, $drvB, $drvB, $drvB], 'saveLaps: clearing a driver clears that row only and does not cascade');

// Race 1: the in-lap keeps the outgoing driver; the pit row (the long lap) takes the incoming one.
$r1 = $slPlan();
$r1i = array_map(fn () => Uuid::v7(), range(0, 6));
$sl($r1, [$slLap($r1i[0], 1, ['driver_person_id' => $drvA]), $slLap($r1i[1], 2), $slLap($r1i[2], 3)]);
$sl($r1, [$slLap($r1i[3], 4, ['is_pit' => 1])]);
check($slDrivers($r1) === [$drvA, $drvA, $drvA, null], 'Race 1: a pit row is created blank, the in-lap before it keeps the outgoing driver');
$sl($r1, [$slLap($r1i[3], 4, ['is_pit' => 1, 'driver_person_id' => $drvB]), $slLap($r1i[4], 5), $slLap($r1i[5], 6)]);
check($slDrivers($r1) === [$drvA, $drvA, $drvA, $drvB, $drvB, $drvB], 'Race 1: the crew sets the incoming driver on the pit row and the rows after it carry them');
// A same-driver stop: the crew confirms A on the pit row.
$sl($r1, [$slLap($r1i[6], 7, ['is_pit' => 1])]);
check($slDrivers($r1) === [$drvA, $drvA, $drvA, $drvB, $drvB, $drvB, null], 'Race 1: the next pit row is blank');
$sl($r1, [$slLap($r1i[6], 7, ['is_pit' => 1, 'driver_person_id' => $drvB]), $slLap(Uuid::v7(), 8)]);
check(array_slice($slDrivers($r1), 6) === [$drvB, $drvB], 'Race 1: a stop with the same driver: the crew names them on the pit row and the rows after carry it');

// A missed driver filled late on the pit row fills down to the current lap, stopping before the next pit row.
$ml = $slPlan();
$mli = array_map(fn () => Uuid::v7(), range(0, 5));
$sl($ml, [$slLap($mli[0], 1, ['driver_person_id' => $drvA]), $slLap($mli[1], 2, ['is_pit' => 1]), $slLap($mli[2], 3), $slLap($mli[3], 4), $slLap($mli[4], 5, ['is_pit' => 1]), $slLap($mli[5], 6)]);
check($slDrivers($ml) === [$drvA, null, null, null, null, null], 'a pit row created blank leaves the rows after it blank');
$sl($ml, [$slLap($mli[1], 2, ['is_pit' => 1, 'driver_person_id' => $drvB])]);
check($slDrivers($ml) === [$drvA, $drvB, $drvB, $drvB, null, null], 'a driver filled late on a pit row fills down the blank rows to the next pit row, not into it');

// The add-lap form's pre-filled driver is sent as a prefill: stored as a carried copy, blank on a new pit row.
$pf = $slPlan();
$pfi = array_map(fn () => Uuid::v7(), range(0, 4));
$sl($pf, [$slLap($pfi[0], 1, ['driver_person_id' => $drvA]), $slLap($pfi[1], 2, ['driver_person_id' => $drvA, 'driver_prefilled' => 1]),
	$slLap($pfi[2], 3, ['is_pit' => 1, 'driver_person_id' => $drvA, 'driver_prefilled' => 1])]);
check($slDrivers($pf) === [$drvA, $drvA, null], 'a prefilled driver on a new pit row is dropped');
$sl($pf, [$slLap($pfi[2], 3, ['is_pit' => 1, 'driver_person_id' => $drvB]), $slLap($pfi[3], 4, ['driver_person_id' => $drvB, 'driver_prefilled' => 1])]);
$sl($pf, [$slLap($pfi[0], 1, ['driver_person_id' => $drvB])]);
check($slDrivers($pf) === [$drvB, $drvB, $drvB, $drvB], 'a prefilled driver is a carried copy: a later crew edit replaces it');
$sl($pf, [$slLap($pfi[2], 3, ['is_pit' => 0])]);
check($slDrivers($pf) === [$drvB, $drvB, $drvB, $drvB], 'unticking a pit row keeps the crew-named driver');
$sl($pf, [$slLap($pfi[4], 5, ['driver_person_id' => $drvB, 'driver_prefilled' => 1, 'is_pit' => 1])]);
$sl($pf, [$slLap($pfi[4], 5, ['driver_person_id' => null, 'is_pit' => 0])]);
check(array_slice($slDrivers($pf), 4) === [$drvB], 'unticking a pit row with no driver gives it the previous row\'s again');

// A pit tick after creation clears a carried driver, never one the crew set.
$tk = $slPlan();
$tki = array_map(fn () => Uuid::v7(), range(0, 3));
$sl($tk, [$slLap($tki[0], 1, ['driver_person_id' => $drvA]), $slLap($tki[1], 2), $slLap($tki[2], 3), $slLap($tki[3], 4)]);
$sl($tk, [$slLap($tki[1], 2, ['driver_person_id' => $drvA, 'is_pit' => 1])]);
check($slDrivers($tk) === [$drvA, null, $drvA, $drvA], 'a crew tick on a row whose driver was only carried clears it');
$sl($tk, [$slLap($tki[2], 3, ['driver_person_id' => $drvB]), $slLap($tki[3], 4, ['driver_person_id' => $drvB])]);
$sl($tk, [$slLap($tki[3], 4, ['driver_person_id' => $drvB, 'is_pit' => 1])]);
check($slDrivers($tk) === [$drvA, null, $drvB, $drvB], 'a crew tick leaves a driver the crew chose');
$sp2 = $slPlan();
$ids2 = array_map(fn () => Uuid::v7(), range(0, 3));
$sl($sp2, [$slLap($ids2[0], 1, ['driver_person_id' => $drvA]), $slLap($ids2[1], 2, ['driver_person_id' => $drvA]), $slLap($ids2[2], 3, ['driver_person_id' => $drvB]), $slLap($ids2[3], 4, ['driver_person_id' => $drvA])]);
$sl($sp2, [$slLap($ids2[0], 1, ['driver_person_id' => $drvB])]);
check($slDrivers($sp2) === [$drvB, $drvB, $drvB, $drvA], 'saveLaps: a correction stops at a row with a different driver');

// Who wrote Used dash: a save that sets or changes it is typed; one carrying the stored value back keeps its source.
$dp = $slPlan();
$dIds = array_map(fn () => Uuid::v7(), range(0, 3));
foreach ([[0, 1, 10.0], [1, 2, 20.0]] as [$k, $n, $v]) {
	$a->insert('strategy_laps', ['id' => $dIds[$k], 'plan_id' => $dp, 'seq' => $n, 'flag' => 'G', 'dash_fuel_used_l' => $v, 'dash_fuel_source' => 'telemetry', 'telemetry_fuel_used_l' => $v, 'telemetry_fuel_done' => 1], false);
}
$dSrc = fn () => array_map(fn ($r) => [$r['dash_fuel_used_l'] === null ? null : (float) $r['dash_fuel_used_l'], $r['dash_fuel_source']],
	$a->all('SELECT dash_fuel_used_l, dash_fuel_source FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $dp]));
$sl($dp, [$slLap($dIds[0], 1, ['dash_fuel_used_l' => 9.6]), $slLap($dIds[1], 2, ['dash_fuel_used_l' => 20.0, 'notes' => 'traffic']), $slLap($dIds[2], 3, ['dash_fuel_used_l' => 29.0])]);
check($dSrc() === [[9.6, 'typed'], [20.0, 'telemetry'], [29.0, 'typed']], 'dash source: typing over telemetry\'s value is typed; saving it unchanged keeps telemetry; a new typed row is typed');
$sl($dp, [$slLap($dIds[0], 1, ['dash_fuel_used_l' => 9.6, 'notes' => 'x']), $slLap($dIds[2], 3, ['dash_fuel_used_l' => null])]);
check($dSrc() === [[9.6, 'typed'], [20.0, 'telemetry'], [null, null]], 'dash source: a typed value saved again stays typed; clearing it clears the source');
check(LapRows::dashSource(['dash_fuel_used_l' => 9.6], ['dash_fuel_used_l' => '9.60'], 'telemetry') === ['dash_fuel_used_l' => 9.6]
	&& LapRows::dashSource(['notes' => 'x'], ['dash_fuel_used_l' => 1.0], 'typed') === ['notes' => 'x'], 'dash source: the same value, or no Used dash in the write, leaves the source alone');

// Official timing's new rows carry the previous driver forward.
$tmDrv = $a->insert('people', ['first_name' => 'Cy', 'is_crew' => 1]);
$rows = $tmRows();
$a->update('strategy_laps', $rows[4]['id'], ['driver_person_id' => $tmDrv, 'is_pit' => 0], false);
$timing->record($tmPlanRow(), $tmCar, '62', 'rm:1:5', 'Practice 1', [$off(8)]);
$rows = $tmRows();
check(count($rows) === 6 && $rows[5]['driver_person_id'] === $tmDrv, 'a row official timing adds takes the previous row\'s driver');
$a->update('strategy_laps', $rows[5]['id'], ['is_pit' => 1], false);
$timing->record($tmPlanRow(), $tmCar, '62', 'rm:1:5', 'Practice 1', [$off(9)]);
$rows = $tmRows();
check(count($rows) === 7 && $rows[6]['driver_person_id'] === $tmDrv, 'and the row after a pit stop row too');

// ── Debrief ──────────────────────────────────────────────────────────────────

$lap = fn (string $flag, ?string $driver, ?string $notes = null) => ['flag' => $flag, 'driver_person_id' => $driver, 'lap_ms' => 98000, 'is_pit' => 0, 'notes' => $notes];
$lapNotes = Debrief::lapNotes([$lap('P', 'ann', 'pace: brakes soft'), $lap('G', 'ann'), $lap('G', 'ann'), $lap('G', 'bob', 'in: box for fuel'), $lap('G', null, 'dropout')], ['ann' => 'Ann', 'bob' => 'Bob']);
check(array_column($lapNotes, 'lap') === ['P1', '3', '4'] && array_column($lapNotes, 'driver') === ['Ann', 'Bob', 'No driver set'], 'debrief: lap notes are listed with the sheet\'s lap labels');

$d = new Debrief($a);
$timing->classBest('rm:9:1', 'P1', ['class' => 'GTO', 'ms' => 98500, 'car' => '44', 'name' => 'Ann A']);
$timing->classBest('rm:9:1', 'P1', ['class' => 'GTO', 'ms' => 99900, 'car' => '7', 'name' => 'Late screen']);
$timing->classBest('rm:9:1', 'P1', ['class' => 'GTU', 'ms' => 104000, 'car' => '3', 'name' => 'Other class']);
$a->update('strategy_plans', $tmPlan, ['timing_session' => null, 'timing_seen_session' => 'rm:9:1', 'timing_class' => 'GTO']);
$cb = $d->classBest($tmPlanRow());
check($cb !== null && $cb['ms'] === 98500 && $cb['by'] === '#44 Ann A' && $cb['source'] === 'official', 'class best: our class\'s, and a slower one from a late screen doesn\'t replace it');
// A timing glitch kept before it could be caught (a 2-second "best"): a vetted best from the browser replaces it; an unvetted one (an older screen) can't.
$timing->classBest('rm:9:2', 'R2', ['class' => 'GTO', 'ms' => 2000, 'car' => '313', 'name' => 'Glitch']);
$timing->classBest('rm:9:2', 'R2', ['class' => 'GTO', 'ms' => 146000, 'car' => '313', 'name' => 'Cipri']);
$cbRow = fn () => $a->one("SELECT best_ms, best_car, best_name FROM timing_class_bests WHERE team_id = :team_id AND session_key = 'rm:9:2'");
check((int) $cbRow()['best_ms'] === 2000, 'class best: without vetting, a slower best never replaces the stored one');
$timing->classBest('rm:9:2', 'R2', ['class' => 'GTO', 'ms' => 145352, 'car' => '979', 'name' => 'Us', 'vetted' => true]);
check((int) $cbRow()['best_ms'] === 145352 && $cbRow()['best_car'] === '979' && $cbRow()['best_name'] === 'Us', 'class best: a vetted best replaces a stored one that could not have been a real lap');
$timing->classBest('rm:9:2', 'R2', ['class' => 'GTO', 'ms' => 146500, 'car' => '61', 'name' => 'Late', 'vetted' => true]);
check((int) $cbRow()['best_ms'] === 145352 && $cbRow()['best_car'] === '979', 'class best: a vetted but slower best still doesn\'t replace a real one');
$a->update('strategy_plans', $tmPlan, ['timing_class' => null]);
check($d->classBest($tmPlanRow()) === null, 'class best: with several classes and ours unknown, none is guessed');
$a->update('strategy_plans', $tmPlan, ['class_best_ms' => 97000, 'class_best_by' => '#1 Typed']);
check($d->classBest($tmPlanRow())['source'] === 'typed', 'class best: a typed one wins (a correction, or a session without official timing)');

// Red Mist's no-class "0" (the bridge sends it as read) is no class, as in the browser: one row per session, no class set on the sheet.
$timing->classBest('redmist:575:46', 'VIR', ['class' => '0', 'ms' => 150000, 'car' => '407', 'name' => 'x']);
$timing->classBest('redmist:575:46', 'VIR', ['class' => '', 'ms' => 149000, 'car' => '407', 'name' => 'x']);
check((int) $a->value("SELECT COUNT(*) FROM timing_class_bests WHERE team_id = :team_id AND session_key = 'redmist:575:46'") === 1
	&& $a->value("SELECT class_name FROM timing_class_bests WHERE team_id = :team_id AND session_key = 'redmist:575:46'") === '', 'class best: "0" and a blank class are one row');
// A fresh sheet that has seen no session, so the call lands: its session is noted, and a class of "0" leaves the class alone.
$zeroPlan = $a->insert('strategy_plans', ['event_id' => $tmEvent, 'name' => 'Class zero', 'race_length_ms' => 3600000, 'tank_capacity_l' => 86, 'fuel_per_lap_l' => 3, 'target_lap_ms' => 150000, 'timing_class' => 'GTO']);
Timing::noteSession($a, $a->find('strategy_plans', $zeroPlan), 'redmist:575:46', '0');
$zeroRow = $a->find('strategy_plans', $zeroPlan);
check($zeroRow['timing_seen_session'] === 'redmist:575:46' && $zeroRow['timing_class'] === 'GTO', 'timing: a class of "0" is noted with its session but does not replace the sheet\'s class');

// Run sheet basics from the car (tank) and the event (target lap).
$rsd = new \RaceWorks\RunSheetDefaults($a);
$rsCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Tank car', 'base_km' => 0, 'tank_capacity_l' => 95]);
$rsEv = $a->insert('events', ['name' => 'Future race', 'start_date' => '2099-05-01', 'end_date' => '2099-05-03', 'target_lap_ms' => 115000]);
$rsOld = $a->insert('events', ['name' => 'Past race', 'start_date' => '2020-05-01', 'end_date' => '2020-05-03', 'target_lap_ms' => 115000]);
$rsEntry = $a->insert('event_entries', ['event_id' => $rsEv, 'asset_id' => $rsCar]);
$rsOldEntry = $a->insert('event_entries', ['event_id' => $rsOld, 'asset_id' => $rsCar]);
$errs = [];
$filled = $rsd->fill(['entry_id' => $rsEntry, 'tank_capacity_l' => null, 'target_lap_ms' => null], $rsEv, $errs);
check($errs === [] && (float) $filled['tank_capacity_l'] === 95.0 && $filled['target_lap_ms'] === 115000, 'run sheet basics: blank tank and lap take the car\'s and the event\'s');
$errs = [];
$typed = $rsd->fill(['entry_id' => $rsEntry, 'tank_capacity_l' => 80.0, 'target_lap_ms' => 117000], $rsEv, $errs);
check($typed['tank_capacity_l'] === 80.0 && $typed['target_lap_ms'] === 117000, 'run sheet basics: typed values are kept');
$errs = [];
$rsd->fill(['entry_id' => null, 'tank_capacity_l' => null, 'target_lap_ms' => null], $rsOld, $errs);
check(isset($errs['tank_capacity_l']) && !isset($errs['target_lap_ms']), 'run sheet basics: no car and no tank typed asks for one');
check($rsd->tankForForm([$rsEntry => '#1', $rsOldEntry => '#1']) === 95.0 && $rsd->tankForForm([$rsEntry => '#1', $entry ?? 'none' => 'x']) === null,
	'run sheet basics: the new form shows a tank only when every car entered agrees');
$rsBase = ['mode' => 'race', 'race_length_ms' => 3600000, 'fuel_per_lap_l' => 3];
$rsSame = $a->insert('strategy_plans', $rsBase + ['event_id' => $rsEv, 'entry_id' => $rsEntry, 'name' => 'R1', 'tank_capacity_l' => 95, 'target_lap_ms' => 115000]);
$rsTyped = $a->insert('strategy_plans', $rsBase + ['event_id' => $rsEv, 'entry_id' => $rsEntry, 'name' => 'Q', 'tank_capacity_l' => 60, 'target_lap_ms' => 112000]);
$rsPast = $a->insert('strategy_plans', $rsBase + ['event_id' => $rsOld, 'entry_id' => $rsOldEntry, 'name' => 'R', 'tank_capacity_l' => 95, 'target_lap_ms' => 115000]);
check($rsd->carTankChanged($rsCar, 95.0, 100.0) === 1 && (float) $a->value('SELECT tank_capacity_l FROM strategy_plans WHERE id = :id AND team_id = :team_id', ['id' => $rsSame]) === 100.0,
	'car tank changed: its run sheets still on the old value follow');
check((float) $a->value('SELECT tank_capacity_l FROM strategy_plans WHERE id = :id AND team_id = :team_id', ['id' => $rsTyped]) === 60.0
	&& (float) $a->value('SELECT tank_capacity_l FROM strategy_plans WHERE id = :id AND team_id = :team_id', ['id' => $rsPast]) === 95.0,
	'car tank changed: a typed value and a finished event\'s run sheet stay');
check($rsd->eventLapChanged($rsEv, 115000, 114000) === 1 && (int) $a->value('SELECT target_lap_ms FROM strategy_plans WHERE id = :id AND team_id = :team_id', ['id' => $rsTyped]) === 112000,
	'event target lap changed: sheets still on the old time follow, a typed one stays');

// ── Bridge: what podium-tap follows, its health, official timing ─────────────

$bgNow = (int) floor(microtime(true) * 1000);
$bgToday = gmdate('Y-m-d', intdiv($bgNow, 1000));
$bgCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Bridge car', 'base_km' => 0, 'podium_device' => 'BRIDGEKEY', 'default_number' => '77']);
$bgNoDevice = $a->insert('assets', ['kind' => 'car', 'nickname' => 'No device', 'base_km' => 0]);
$bgEvent = $a->insert('events', ['name' => 'Bridge race', 'start_date' => $bgToday, 'end_date' => $bgToday, 'race_monitor_race' => '4242']);
$bgEntry = $a->insert('event_entries', ['event_id' => $bgEvent, 'asset_id' => $bgCar, 'race_number' => '88']);
$bgEntry2 = $a->insert('event_entries', ['event_id' => $bgEvent, 'asset_id' => $bgNoDevice]);
$a->insert('events', ['name' => 'Last month', 'start_date' => '2020-01-01', 'end_date' => '2020-01-03', 'race_monitor_race' => '1']);
$bgOther = $b->insert('assets', ['kind' => 'car', 'nickname' => 'B car', 'base_km' => 0, 'podium_device' => 'BKEY']);
$b->insert('events', ['name' => 'B race', 'start_date' => $bgToday, 'end_date' => $bgToday, 'race_monitor_race' => '4242']);

$bg = (new Bridge($a))->follow();
$bgCars = array_column($bg['cars'], null, 'asset_id');
check(isset($bgCars[$bgCar]) && !isset($bgCars[$bgNoDevice]) && $bgCars[$bgCar]['podium_device'] === 'BRIDGEKEY' && $bgCars[$bgCar]['number'] === '77', 'bridge: cars are the team\'s with a Podium device, with their usual number');
$bgEv = array_column($bg['events'], null, 'id');
check(isset($bgEv[$bgEvent]) && count(array_filter($bgEv, fn ($e) => $e['name'] === 'Last month')) === 0 && $bgEv[$bgEvent]['race_monitor_race'] === '4242' && $bgEv[$bgEvent]['starts_on'] === $bgToday, 'bridge: only events around today, with their Race Monitor race');
check(array_column($bgEv[$bgEvent]['entries'], 'number', 'asset_id') === [$bgCar => '88', $bgNoDevice => ''], 'bridge: entries carry the event\'s race number');
check(array_key_exists('redmist_event', $bgEv[$bgEvent]) && $bgEv[$bgEvent]['redmist_event'] === null, 'bridge: events carry their Red Mist event id (none here)');
$bgB = (new Bridge($b))->follow();
check(array_column($bgB['cars'], 'asset_id') === [$bgOther] && !str_contains(json_encode($bgB), $bgCar) && !str_contains(json_encode($bgB), 'Bridge race'), 'bridge: another team sees none of our cars or events');
check($bg['podium_cookie'] === null, 'bridge: no cookie pasted yet');

(new Bridge($a))->setCookie('first-token');
(new Bridge($a))->setCookie('second-token');
$bgCookie = (new Bridge($a))->follow()['podium_cookie'];
check($bgCookie !== null && $bgCookie['value'] === 'second-token' && (int) $a->value('SELECT COUNT(*) FROM bridge_cookies WHERE team_id = :team_id') === 1, 'bridge: a pasted cookie replaces the earlier one');
check(!str_contains((string) $a->value('SELECT value_enc FROM bridge_cookies WHERE team_id = :team_id'), 'second-token'), 'bridge: the cookie is stored encrypted');
check((new Bridge($b))->follow()['podium_cookie'] === null, 'bridge: another team\'s cookie is not ours');
$bgReport = fn (array $over = []) => $over + ['v' => 1, 'bridge_id' => 'b-1', 'version' => '0.2.0', 'sent_utc' => $bgNow, 'cookie_taken' => null,
	'podium' => ['state' => 'ok', 'cookie_saved_utc' => $bgNow - 86400000, 'error' => null],
	'cars' => [['asset_id' => $bgCar, 'number' => '88', 'state' => 'streaming', 'alarm' => null]], 'race_monitor' => []];
(new Bridge($a))->report($bgReport(['cookie_taken' => 'not-the-id']));
check((new Bridge($a))->follow()['podium_cookie'] !== null, 'bridge: a report naming another cookie leaves ours pending');
(new Bridge($a))->report($bgReport(['cookie_taken' => $bgCookie['id'], 'version' => '0.2.1']));
check((new Bridge($a))->follow()['podium_cookie'] === null, 'bridge: a report naming the cookie clears it');
check((int) $a->value('SELECT COUNT(*) FROM bridge_reports WHERE team_id = :team_id') === 1 && $a->value('SELECT version FROM bridge_reports WHERE team_id = :team_id') === '0.2.1', 'bridge: the latest report per bridge is kept');
(new Bridge($a))->report($bgReport(['bridge_id' => 'b-2']));
check((int) $a->value('SELECT COUNT(*) FROM bridge_reports WHERE team_id = :team_id') === 2 && (int) $b->value('SELECT COUNT(*) FROM bridge_reports WHERE team_id = :team_id') === 0, 'bridge: one report per bridge install, per team');
check((new Bridge($a))->alarmFor($bgCar) === null, 'bridge: no alarm when the report has none');
$bgAlarm = $bgReport(['bridge_id' => 'b-2']);
$bgAlarm['cars'][0]['alarm'] = 'moving 4 min with no lap counted';
(new Bridge($a))->report($bgAlarm);
check((new Bridge($a))->alarmFor($bgCar) === 'moving 4 min with no lap counted' && (new Bridge($b))->alarmFor($bgCar) === null, 'bridge: a car\'s alarm shows for its team only');
$a->execute('UPDATE bridge_reports SET reported_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 HOUR) WHERE team_id = :team_id');
check((new Bridge($a))->alarmFor($bgCar) === null, 'bridge: an old report\'s alarm is not shown');

// Official laps from the bridge: kept once, with the browser's path or without it.
$bgPlan = $a->insert('strategy_plans', ['event_id' => $bgEvent, 'entry_id' => $bgEntry, 'name' => 'Bridge sheet', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
$bgLap = fn (int $n, string $car = '88', string $race = '4242') => ['kind' => 'official_lap', 'race' => $race, 'session_key' => 'rm:4242:9', 'session_name' => 'Race 1',
	'car' => $car, 'lap' => $n, 'lap_ms' => 100000, 'total_ms' => $n * 100000, 'crossed_utc' => $bgNow - 600000 + $n * 100000];
$bgCount = fn () => (int) $a->value('SELECT COUNT(*) FROM timing_laps WHERE team_id = :team_id AND asset_id = :c', ['c' => $bgCar]);
$r = (new Bridge($a))->timing(['items' => [$bgLap(1), $bgLap(2), $bgLap(1, '999'), $bgLap(1, '88', '5'), ['kind' => 'mystery'], 'junk']]);
check($r['laps'] === 2 && $r['ignored'] === 4 && $r['filled'] === 0 && $bgCount() === 2, 'timing: official laps are kept for the car; unknown car, race or item are ignored, not errors');
$r = (new Bridge($a))->timing(['items' => [$bgLap(2), $bgLap(3)]]);
check($r['laps'] === 1 && $bgCount() === 3, 'timing: a lap sent twice is kept once');
$browser = (new Timing($a))->record(null, $bgCar, '88', 'rm:4242:9', 'Race 1', [['lap' => 3, 'lap_ms' => 100000, 'total_ms' => 300000, 'crossed_ms' => $bgNow - 300000], ['lap' => 4, 'lap_ms' => 100000, 'total_ms' => 400000, 'crossed_ms' => $bgNow - 200000]]);
check($browser['recorded'] === 1 && $bgCount() === 4, 'timing: the browser path and the bridge store a lap once between them (same session key)');
check((int) $b->value('SELECT COUNT(*) FROM timing_laps WHERE team_id = :team_id') === 0, 'timing: another team has none of it');
$a->update('strategy_plans', $bgPlan, ['timing_fill' => 1, 'timing_from_at' => Convert::dt($bgNow - 900000), 'timing_seq_base' => 0]);
$r = (new Bridge($a))->timing(['items' => [$bgLap(5), $bgLap(6)]]);
$bgRows = $a->all('SELECT * FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $bgPlan]);
check($r['laps'] === 2 && $r['filled'] === 2 && count($bgRows) === 2 && $bgRows[0]['lap_source'] === 'official', 'timing: with the sheet\'s live timing on, bridge laps fill its lap log');
(new Bridge($a))->timing(['items' => [['kind' => 'class_best', 'race' => '4242', 'session_key' => 'rm:4242:9', 'session_name' => 'Race 1', 'class' => 'GTO', 'ms' => 98000, 'car' => '12', 'name' => 'Someone'],
	['kind' => 'official_flag', 'race' => '4242', 'session_key' => 'rm:4242:9', 'flag' => 'Yellow', 'start_utc' => $bgNow - 1000]]]);
check((int) $a->value("SELECT best_ms FROM timing_class_bests WHERE team_id = :team_id AND session_key = 'rm:4242:9'") === 98000, 'timing: a class best is kept');
$bgFlag = fn () => (int) $a->value("SELECT COUNT(*) FROM timing_flags WHERE team_id = :team_id AND session_key = 'rm:4242:9'");
(new Bridge($a))->timing(['items' => [['kind' => 'official_flag', 'race' => '4242', 'session_key' => 'rm:4242:9', 'flag' => 'Yellow', 'start_utc' => $bgNow - 1000]]]);
check($bgFlag() === 1, 'timing: the official flag is kept once');

// The timing session a run sheet saw, shared by the browser and the bridge.
$bgSeen = fn () => $a->find('strategy_plans', $bgPlan)['timing_seen_session'];
check($bgSeen() === 'rm:4242:9', 'seen session: bridge laps note the session on the car\'s run sheet');
$a->update('strategy_plans', $bgPlan, ['timing_seen_session' => null]);
Timing::noteSession($a, $a->find('strategy_plans', $bgPlan), 'rm:4242:10', 'GTU');
$bgPlanNow = $a->find('strategy_plans', $bgPlan);
check($bgPlanNow['timing_seen_session'] === 'rm:4242:10' && $bgPlanNow['timing_class'] === 'GTU', 'seen session: noting a session sets it and the class');
$a->update('strategy_plans', $bgPlan, ['race_start_at' => Convert::dt($bgNow - 600000)]);
Timing::noteSession($a, $a->find('strategy_plans', $bgPlan), 'rm:4242:11', null);
$bgPlanNow = $a->find('strategy_plans', $bgPlan);
check($bgPlanNow['timing_seen_session'] === 'rm:4242:11' && $bgPlanNow['timing_class'] === 'GTU', 'seen session: no class sent keeps the class');
$a->update('strategy_plans', $bgPlan, ['race_start_at' => Convert::dt($bgNow - 5 * 86400000), 'race_length_ms' => 3600000]);
Timing::noteSession($a, $a->find('strategy_plans', $bgPlan), 'rm:4242:12', null);
check($a->find('strategy_plans', $bgPlan)['timing_seen_session'] === 'rm:4242:11', 'seen session: a session far from the sheet\'s own isn\'t noted');

// Review fixes: big batches, the sheet that is noted, class for our car, event filter, clamps.
$bigLaps = [];
for ($n = 1; $n <= 250; $n++) {
	$bigLaps[] = ['kind' => 'official_lap', 'race' => '4242', 'session_key' => 'rm:4242:big', 'session_name' => 'Big', 'car' => '88', 'lap' => $n,
		'lap_ms' => 100000, 'total_ms' => $n * 100000, 'crossed_utc' => $bgNow - 400000 + $n * 1000];
}
$r = (new Bridge($a))->timing(['items' => $bigLaps]);
check($r['laps'] === 250 && (int) $a->value("SELECT COUNT(*) FROM timing_laps WHERE team_id = :team_id AND session_key = 'rm:4242:big'") === 250, 'timing: a batch of 250 laps for one car is kept whole');

$a->update('strategy_plans', $bgPlan, ['race_start_at' => Convert::dt($bgNow - 600000), 'timing_seen_session' => null, 'timing_class' => null, 'timing_fill' => 1]);
$bgIdle = $a->insert('strategy_plans', ['event_id' => $bgEvent, 'entry_id' => $bgEntry, 'name' => 'Idle sheet', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
$bgLap2 = fn (int $n) => ['kind' => 'official_lap', 'race' => '4242', 'session_key' => 'rm:4242:20', 'session_name' => 'Q', 'car' => '88', 'lap' => $n,
	'lap_ms' => 100000, 'total_ms' => $n * 100000, 'crossed_utc' => $bgNow - 100000 + $n * 1000];
(new Bridge($a))->timing(['items' => [$bgLap2(1)]]);
check($a->find('strategy_plans', $bgPlan)['timing_seen_session'] === 'rm:4242:20' && $a->find('strategy_plans', $bgIdle)['timing_seen_session'] === null, 'bridge: only the sheet the laps go to learns the session');
$a->update('strategy_plans', $bgPlan, ['timing_seen_session' => null, 'race_start_at' => Convert::dt($bgNow - 5 * 86400000)]);
(new Bridge($a))->timing(['items' => [$bgLap2(2)]]);
check($a->find('strategy_plans', $bgPlan)['timing_seen_session'] === null, 'bridge: a lap far from the sheet\'s own session isn\'t noted on it');

$a->update('strategy_plans', $bgPlan, ['race_start_at' => Convert::dt($bgNow - 600000)]);
$bgClass = fn (array $over) => $over + ['kind' => 'class_best', 'race' => '4242', 'session_key' => 'rm:4242:20', 'session_name' => 'Q', 'class' => 'GTO', 'ms' => 97000, 'car' => '12', 'name' => 'X'];
(new Bridge($a))->timing(['items' => [$bgClass([])]]);
check($a->find('strategy_plans', $bgPlan)['timing_class'] === null, 'class best: without for_car the sheet\'s class is left alone');
(new Bridge($a))->timing(['items' => [$bgClass(['for_car' => '88'])]]);
check($a->find('strategy_plans', $bgPlan)['timing_class'] === 'GTO', 'class best: for_car sets that car\'s sheet class');

$bgEvent2 = $a->insert('events', ['name' => 'Other event', 'start_date' => $bgToday, 'end_date' => $bgToday]);
$bgEntryB = $a->insert('event_entries', ['event_id' => $bgEvent2, 'asset_id' => $bgCar, 'race_number' => '88']);
$bgPlan2 = $a->insert('strategy_plans', ['event_id' => $bgEvent2, 'entry_id' => $bgEntryB, 'name' => 'Other sheet', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'timing_fill' => 1, 'timing_from_at' => Convert::dt($bgNow - 500000)]);
$a->update('strategy_plans', $bgPlan, ['timing_from_at' => Convert::dt($bgNow - 900000), 'timing_session' => null]);
$r = (new Bridge($a))->timing(['items' => [$bgLap2(3)]]);
check($r['filled'] === 1 && (int) $a->value('SELECT COUNT(*) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p', ['p' => $bgPlan2]) === 0, 'timing: laps fill the sheet of the event the race belongs to, not the car\'s newest sheet');

(new Bridge($a))->report($bgReport(['bridge_id' => 'b-3', 'podium' => ['state' => 'ok', 'cookie_saved_utc' => -5]]));
(new Bridge($a))->report($bgReport(['bridge_id' => 'b-4', 'podium' => ['state' => 'ok', 'cookie_saved_utc' => 99999999999999999]]));
check($a->value("SELECT COUNT(*) FROM bridge_reports WHERE team_id = :team_id AND bridge_id IN ('b-3', 'b-4') AND cookie_saved_at IS NULL") == 2, 'status: an impossible cookie time is dropped');
$r = (new Bridge($a))->timing(['items' => [['kind' => 'official_flag', 'race' => '4242', 'session_key' => 'rm:4242:20', 'flag' => 'Red', 'start_utc' => 0]]]);
check($r['flags'] === 0 && $r['ignored'] === 1, 'timing: an impossible flag time is ignored');

// ── Lap flags: Race Monitor's official flags first, the FT200's where it has none ──

check(LapFlags::level('Green') === 'green' && LapFlags::level(' yellow ') === 'yellow' && LapFlags::level('Red') === 'red' && LapFlags::level('White') === 'white'
	&& LapFlags::level('Black') === 'black' && LapFlags::level('Finish') === 'checkered' && LapFlags::level('Checkered') === 'checkered', 'official flag names map to flag levels');
check(LapFlags::level('Unflagged') === null && LapFlags::level('') === null && LapFlags::level(null) === null, 'an official flag we don\'t know says nothing');
// Official Code 60 and Purple are cautions like Code 35: a lap green until 50 s, then Code 60, is GY with no FT200 data.
check(Telemetry::lapFlag([$per('track', (string) LapFlags::level('Green'), 0, 50), $per('track', (string) LapFlags::level('Code 60'), 50, 300)], 0, 100000) === 'GY', 'a lap green until 50 s, then Code 60, is GY');
check(Telemetry::lapFlag([$per('track', (string) LapFlags::level('Purple'), 0, 300)], 0, 100000) === 'Y', 'official Purple is a caution lap');
check(Telemetry::lapFlag([$per('track', (string) LapFlags::level('Black'), 0, 300)], 0, 100000) === 'B', 'an official black flag stops the lap as B');
check(LapFlags::level('Meatball') === null && LapFlags::level('Debris') === null, 'a meatball is one car\'s flag and debris a surface flag: neither is a track period');
check(Telemetry::lapFlag([$per('track', 'black', 0, 300), $per('track', 'red', 20, 60)], 0, 100000) === 'R' && Telemetry::lapFlag([$per('track', 'red', 0, 300), $per('track', 'black', 20, 60)], 0, 100000) === 'R', 'red outranks black on a lap, whichever came first');

$off = fn (string $level, int $s, ?int $e) => $per('track', $level, $s, $e);
$mergeCases = [
	'no official data: the FT200 as it is' => [[], [$per('track', 'yellow', 0, null)], 'Y'],
	'official green over an FT200 yellow: official wins' => [[$off('green', 0, null)], [$per('track', 'yellow', 0, null)], 'G'],
	'official yellow, then no official data and the FT200 green' => [[$off('yellow', 0, 150)], [$per('track', 'green', 0, null)], 'YG'],
	'official covers the start, the FT200 the rest' => [[$off('green', 0, 120)], [$per('track', 'yellow', 0, null)], 'GY'],
	'Code 35 inside an official green is a caution' => [[$off('green', 0, 300)], [$per('track', 'purple', 120, 160)], 'GY'],
	'a plain FT200 yellow inside an official green is not' => [[$off('green', 0, 300)], [$per('track', 'yellow', 120, 160)], 'G'],
	'Code 35 inside an official white is a caution' => [[$off('white', 0, 300)], [$per('track', 'purple', 120, 160)], 'GY'],
	'Code 35 does not change an official yellow' => [[$off('yellow', 0, 300)], [$per('track', 'purple', 120, 160)], 'Y'],
	'official only' => [[$off('red', 150, null)], [], 'R'],
	'the FT200 for this car is not track data either way' => [[], [$per('car', 'black', 0, null)], null],
];
foreach ($mergeCases as $label => [$official, $ft, $want]) {
	check(Telemetry::lapFlag(LapFlags::merge($official, $ft), 100000, 200000) === $want, "official over FT200: {$label}");
}
check(Telemetry::lapFlag(LapFlags::merge([], [$per('local', 'yellow', 0, null)]), 100000, 200000) === null, 'a flag station\'s local yellow doesn\'t make a caution lap');

// Official periods from the bridge's flags: each lasts until the next of its session; the last one to the session's
// last flag or lap, plus a grace.
$ofCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'OF', 'base_km' => 0, 'podium_device' => 'OFKEY', 'default_number' => '51']);
$ofEvent = $a->insert('events', ['name' => 'Official flags', 'start_date' => '2026-11-29', 'end_date' => '2026-12-01', 'race_monitor_race' => '5151']);
$ofEntry = $a->insert('event_entries', ['event_id' => $ofEvent, 'asset_id' => $ofCar]);
$ofPlan = $a->insert('strategy_plans', ['event_id' => $ofEvent, 'entry_id' => $ofEntry, 'name' => 'OF', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($t0)]);
$ofFlag = fn (string $flag, int $atMs, string $session = 'rm:5151:1', string $race = '5151') => $a->insert('timing_flags', ['race' => $race, 'session_key' => $session, 'flag' => $flag, 'started_at' => Convert::dt($atMs)], false);
$ofFlag('Green', $t0 - 1000);
$ofFlag('Yellow', $t0 + 150000);
$ofFlag('Green', $t0 + 5000000, 'rm:5151:9');
$lf = new LapFlags($a);
$p = $lf->officialPeriods('5151', $t0, $t0 + 400000);
check(array_column($p, 'level') === ['green', 'yellow'] && $p[0]['end_ms'] === $t0 + 150000 && $p[1]['end_ms'] === $t0 + 150000 + LapFlags::GRACE_MS && $p[0]['scope'] === 'track',
	'official periods run to the next flag; the last to the last flag plus a grace, not forever');
$a->insert('timing_laps', ['asset_id' => $ofCar, 'session_key' => 'rm:5151:1', 'car_number' => '51', 'lap_no' => 1, 'lap_ms' => 100000, 'crossed_at' => Convert::dt($t0 + 190000)], false);
$p = $lf->officialPeriods('5151', $t0, $t0 + 400000);
check($p[1]['end_ms'] === $t0 + 190000 + LapFlags::GRACE_MS, 'a later official lap extends the last flag\'s period');
$ofFlag('Green', $t0, 'rm:6161:1', '6161');
$ofFlag('Unflagged', $t0 + 100000, 'rm:6161:1', '6161');
$ofFlag('Code 60', $t0 + 200000, 'rm:6161:1', '6161');
$p6 = $lf->officialPeriods('6161', $t0, $t0 + 400000);
check(array_column($p6, 'level') === ['green', 'yellow'] && $p6[0]['end_ms'] === $t0 + 100000 && $p6[1]['start_ms'] === $t0 + 200000, 'an official flag we don\'t know ends the period before it and covers nothing; Code 60 is a yellow period');
check($lf->officialPeriods('9999', $t0, $t0 + 400000) === [] && (new LapFlags($b))->officialPeriods('5151', $t0, $t0 + 400000) === [], 'no official flags for another race or another team');
// One session through both sources: Red Mist's flags, then Race Monitor's after it takes over (its key an alias of Red Mist's,
// its laps kept under Red Mist's). Red Mist's last flag ends at Race Monitor's next one, not at the session's last lap.
$ofFlag('Green', $t0, 'redmist:600:20', '5152');
$ofFlag('Yellow', $t0 + 100000, 'redmist:600:20', '5152');
$ofFlag('Green', $t0 + 150000, 'rm:5152:20', '5152');
$a->execute("INSERT INTO timing_session_aliases (team_id, asset_id, alias_key, session_key, created_at) VALUES (:team_id, :c, 'rm:5152:20', 'redmist:600:20', UTC_TIMESTAMP())", ['c' => $ofCar]);
$a->insert('timing_laps', ['asset_id' => $ofCar, 'session_key' => 'redmist:600:20', 'car_number' => '51', 'lap_no' => 3, 'lap_ms' => 100000, 'crossed_at' => Convert::dt($t0 + 300000)], false);
$p = $lf->officialPeriods('5152', $t0, $t0 + 400000);
check(array_column($p, 'level') === ['green', 'yellow', 'green'] && $p[1]['end_ms'] === $t0 + 150000 && $p[2]['end_ms'] === $t0 + 300000 + LapFlags::GRACE_MS,
	'official periods: a session seen through both sources is one run of flags, the last lasting to the session\'s last lap');

// Debris is a local warning: no lap under it is marked, and it ends no more than the flag before it.
$ofFlag('Green', $t0, 'rm:6363:1', '6363');
$ofFlag('Debris', $t0 + 100000, 'rm:6363:1', '6363');
$ofFlag('Meatball #12', $t0 + 200000, 'rm:6363:1', '6363');
$p63 = $lf->officialPeriods('6363', $t0, $t0 + 400000);
check(array_column($p63, 'level') === ['green'] && $p63[0]['end_ms'] === $t0 + 100000, 'official Debris and a Meatball cover nothing: only the green before them is a period');
check(Telemetry::lapFlag($p63, $t0, $t0 + 150000) === 'G' && Telemetry::lapFlag($p63, $t0 + 110000, $t0 + 190000) === null, 'a lap that began green stays G through a Debris, and a lap wholly under it says nothing (the sheet keeps G)');

// The FT200 says yellow all along; Race Monitor says green for the first part. Official wins where it has data.
$tA->ingest(['event_device_id' => 'ed-of', 'items' => [['kind' => 'session', 'device' => ['id' => 'of-dev', 'streamingKey' => 'OFKEY']],
	$flagItem('track', 'fcy', 'yellow', $t0 + 500, 'Full Course Yellow'),
	$lapItem(1, $t0 + 100500), $lapItem(2, $t0 + 201000), $lapItem(3, $t0 + 301500)]]);
$ofRows = fn () => $a->all('SELECT seq, flag, telemetry_flag FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $ofPlan]);
// Official coverage ends t0+190000+120000 = t0+310000: lap 1 (0.5–100.5 s) is official green, lap 2 (100.5–201 s) is green then the
// official yellow from 150 s, lap 3 (201–301.5 s) the yellow (official to 310 s).
check(array_column($ofRows(), 'flag') === ['G', 'GY', 'Y'], 'laps take the official flag over the FT200\'s (a lap\'s own periods: green, green then yellow, yellow)');
$ofLate = $tA->ingest(['event_device_id' => 'ed-of', 'items' => [$lapItem(4, $t0 + 402000)]]);
check($ofRows()[3]['flag'] === 'Y' && (int) $ofRows()[3]['telemetry_flag'] === 1, 'with no official data left for a lap, the FT200\'s flag is used');

// An official flag that arrives after the lap was filled re-judges the rows race control set, not the crew's or a pace lap.
$ofRowsFull = $a->all('SELECT id, seq FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p ORDER BY seq', ['p' => $ofPlan]);
$a->update('strategy_laps', $ofRowsFull[3]['id'], ['flag' => 'Y', 'telemetry_flag' => 0], false);   // the crew's own call
$a->update('strategy_laps', $ofRowsFull[2]['id'], ['flag' => 'P', 'telemetry_flag' => 0], false);   // a pace lap
$ofFlag('Green', $t0 + 305000);
$n = $lf->rejudge($ofPlan, $t0);
check($n === 0, 'a re-judge changes nothing when the official flags agree with the rows race control set');
check(array_column($ofRows(), 'flag')[2] === 'P' && array_column($ofRows(), 'flag')[3] === 'Y', 'a re-judge leaves a pace lap and a crew-set flag alone');
$a->update('strategy_laps', $ofRowsFull[1]['id'], ['flag' => 'Y', 'telemetry_flag' => 1], false);   // as if filled from the FT200 alone
$ofFlag('Green', $t0 + 120000, 'rm:5151:1');                                                         // ...and an official green arrives for the start of lap 2
$dry = $lf->rejudgeLaps($ofPlan, $t0, false);
check(count($dry) === 1 && $dry[0]['from'] === 'Y' && $dry[0]['to'] === 'GY' && array_column($ofRows(), 'flag')[1] === 'Y', 'a dry run lists the laps a re-judge would change and writes nothing');
$lf->rejudge($ofPlan, $t0);
check(array_column($ofRows(), 'flag')[1] === 'GY', 'a row race control set is re-judged when official flags arrive');

// A table change reaches laps no flag was ever found for: Code 60 over a lap stored G. The operator's tool lists it; the
// automatic re-judge (every flag the bridge sends) leaves such a row alone, since a crew-set G looks the same.
$rjEvent = $a->insert('events', ['name' => 'Rejudge', 'start_date' => '2026-11-29', 'end_date' => '2026-12-01', 'race_monitor_race' => '7171']);
$rjPlan = $a->insert('strategy_plans', ['event_id' => $rjEvent, 'name' => 'RJ', 'race_length_ms' => 3600000, 'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
$a->insert('timing_flags', ['race' => '7171', 'session_key' => 'rm:7171:1', 'flag' => 'Green', 'started_at' => Convert::dt($t0 - 1000)], false);
$a->insert('timing_flags', ['race' => '7171', 'session_key' => 'rm:7171:1', 'flag' => 'Code 60', 'started_at' => Convert::dt($t0 + 50000)], false);
$rjTiming = $a->insert('timing_laps', ['asset_id' => $ofCar, 'session_key' => 'rm:7171:1', 'car_number' => '51', 'lap_no' => 1, 'lap_ms' => 100000, 'crossed_at' => Convert::dt($t0 + 100000)], false);
$rjLap = $a->insert('strategy_laps', ['plan_id' => $rjPlan, 'seq' => 1, 'flag' => 'G', 'lap_ms' => 100000, 'timing_lap_id' => $rjTiming]);
$rjState = fn () => $a->one('SELECT sl.flag, sl.telemetry_flag, p.revision FROM strategy_laps sl JOIN strategy_plans p ON p.id = sl.plan_id WHERE sl.team_id = :team_id AND sl.id = :id', ['id' => $rjLap]);
$rjRev = (int) $rjState()['revision'];
check((new LapFlags($a))->rejudgeLaps($rjPlan, 0, false) === [] && (new LapFlags($a))->rejudge($rjPlan, 0) === 0 && $rjState()['flag'] === 'G', 'an automatic re-judge leaves a lap race control never flagged');
$rjDry = (new LapFlags($a))->rejudgeLaps($rjPlan, 0, false, true);
check(count($rjDry) === 1 && $rjDry[0]['from'] === 'G' && $rjDry[0]['to'] === 'GY' && $rjState()['flag'] === 'G' && (int) $rjState()['revision'] === $rjRev, 'the operator\'s dry run lists an official Code 60 lap stored G and writes nothing');
check(count((new LapFlags($a))->rejudgeLaps($rjPlan, 0, true, true)) === 1 && $rjState()['flag'] === 'GY' && (int) $rjState()['telemetry_flag'] === 1 && (int) $rjState()['revision'] === $rjRev + 1, 'applying it writes the flag, marks the row race control\'s and bumps the plan\'s revision once');
check((new LapFlags($a))->rejudgeLaps($rjPlan, 0, true, true) === [] && (int) $rjState()['revision'] === $rjRev + 1, 'applying again changes nothing and bumps nothing');

// Official laps fill the flag too.
$ofCar2 = $a->insert('assets', ['kind' => 'car', 'nickname' => 'OF2', 'base_km' => 0]);
$ofEntry2 = $a->insert('event_entries', ['event_id' => $ofEvent, 'asset_id' => $ofCar2, 'race_number' => '52']);
$ofPlan2 = $a->insert('strategy_plans', ['event_id' => $ofEvent, 'entry_id' => $ofEntry2, 'name' => 'OF2', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'timing_fill' => 1, 'timing_from_at' => Convert::dt($t0)]);
$nowMs = (int) floor(microtime(true) * 1000);
$a->update('strategy_plans', $ofPlan2, ['timing_from_at' => Convert::dt($nowMs - 3600000)]);
$a->update('events', $ofEvent, ['start_date' => gmdate('Y-m-d', intdiv($nowMs, 1000)), 'end_date' => gmdate('Y-m-d', intdiv($nowMs, 1000))]);
$ofFlag('Yellow', $nowMs - 400000, 'rm:5151:2');
$r = (new Timing($a))->record($a->find('strategy_plans', $ofPlan2), $ofCar2, '52', 'rm:5151:2', 'Race', [['lap' => 1, 'lap_ms' => 100000, 'total_ms' => 100000, 'crossed_ms' => $nowMs - 300000]]);
$of2 = $a->all('SELECT flag, telemetry_flag FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL', ['p' => $ofPlan2]);
check($r['filled'] === 1 && $of2[0]['flag'] === 'Y' && (int) $of2[0]['telemetry_flag'] === 1, 'a lap filled from official timing takes the official flag over it');

// A lap Race Monitor timed that the logger never linked (no telemetry row) takes the flags over it, and stays race control's.
$tfCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'TF', 'base_km' => 0]);
$tfEvent = $a->insert('events', ['name' => 'Timing only', 'start_date' => gmdate('Y-m-d', intdiv($nowMs, 1000)), 'end_date' => gmdate('Y-m-d', intdiv($nowMs, 1000)), 'race_monitor_race' => '7171']);
$tfEntry = $a->insert('event_entries', ['event_id' => $tfEvent, 'asset_id' => $tfCar, 'race_number' => '53']);
$tfPlan = $a->insert('strategy_plans', ['event_id' => $tfEvent, 'entry_id' => $tfEntry, 'name' => 'TF', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'timing_fill' => 1, 'timing_from_at' => Convert::dt($nowMs - 3600000)]);
$ofFlag('Green', $nowMs - 2000000, 'rm:7171:1', '7171');
$ofFlag('Red', $nowMs - 1500000, 'rm:7171:1', '7171');
$ofFlag('Yellow', $nowMs - 600000, 'rm:7171:1', '7171');
$tfRows = fn () => $a->all('SELECT id, seq, flag, telemetry_flag, telemetry_lap_id FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $tfPlan]);
// Lap 1 ran green into the red, lap 2 spanned the red and the yellow, lap 3 was all yellow.
(new Timing($a))->record($a->find('strategy_plans', $tfPlan), $tfCar, '53', 'rm:7171:1', 'Race', [
	['lap' => 1, 'lap_ms' => 600000, 'total_ms' => 600000, 'crossed_ms' => $nowMs - 1400000],
	['lap' => 2, 'lap_ms' => 1000000, 'total_ms' => 1600000, 'crossed_ms' => $nowMs - 400000],
	['lap' => 3, 'lap_ms' => 100000, 'total_ms' => 1700000, 'crossed_ms' => $nowMs - 300000]]);
$tf = $tfRows();
check(array_column($tf, 'flag') === ['R', 'R', 'Y'] && array_sum(array_column($tf, 'telemetry_flag')) === 3 && $tf[0]['telemetry_lap_id'] === null,
	'a lap only Race Monitor timed takes the official flags over it (red anywhere in the lap makes it R)');
$a->update('strategy_laps', $tf[2]['id'], ['flag' => 'G', 'telemetry_flag' => 0], false);   // the crew's own call
$a->update('strategy_laps', $tf[1]['id'], ['flag' => 'P'], false);                          // a pace lap
(new LapFlags($a))->rejudge($tfPlan, $nowMs - 3600000);
check(array_column($tfRows(), 'flag') === ['R', 'P', 'G'], 'a re-judge leaves a crew-set flag and a pace lap on timing-only rows alone');
$a->update('strategy_laps', $tf[2]['id'], ['telemetry_flag' => 1], false);
$ofFlag('Green', $nowMs - 350000, 'rm:7171:1', '7171');
(new LapFlags($a))->rejudge($tfPlan, $nowMs - 3600000);
check(array_column($tfRows(), 'flag')[2] === 'YG', 'a re-judge picks up a late official flag for a timing-only row');

// A timing-only lap filled before any flag reached us is race control's too: the flags that arrive later judge it.
$tfEvent2 = $a->insert('events', ['name' => 'Timing only, flags late', 'start_date' => gmdate('Y-m-d', intdiv($nowMs, 1000)), 'end_date' => gmdate('Y-m-d', intdiv($nowMs, 1000)), 'race_monitor_race' => '8181']);
$tfEntry2 = $a->insert('event_entries', ['event_id' => $tfEvent2, 'asset_id' => $tfCar, 'race_number' => '53']);
$tfPlan2 = $a->insert('strategy_plans', ['event_id' => $tfEvent2, 'entry_id' => $tfEntry2, 'name' => 'TF2', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'timing_fill' => 1, 'timing_from_at' => Convert::dt($nowMs - 3600000)]);
(new Timing($a))->record($a->find('strategy_plans', $tfPlan2), $tfCar, '53', 'rm:8181:1', 'Race', [['lap' => 1, 'lap_ms' => 600000, 'total_ms' => 600000, 'crossed_ms' => $nowMs - 100000]]);
$tf2 = fn () => $a->all('SELECT flag, telemetry_flag FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $tfPlan2]);
check($tf2()[0]['flag'] === 'G' && (int) $tf2()[0]['telemetry_flag'] === 1, 'a timing-only lap with no flag data yet keeps the sheet\'s G, as race control\'s');
$ofFlag('Green', $nowMs - 800000, 'rm:8181:1', '8181');
$ofFlag('Red', $nowMs - 300000, 'rm:8181:1', '8181');
(new LapFlags($a))->rejudge($tfPlan2, $nowMs - 3600000);
check($tf2()[0]['flag'] === 'R', 'a red flag that arrives after a timing-only lap was filled makes it R');

// Through the bridge: an official flag arriving re-judges the sheets of its race.
$ofCar3 = $a->insert('assets', ['kind' => 'car', 'nickname' => 'OF3', 'base_km' => 0, 'podium_device' => 'OF3KEY']);
$ofEvent3 = $a->insert('events', ['name' => 'Bridge flags', 'start_date' => gmdate('Y-m-d', intdiv($nowMs, 1000)), 'end_date' => gmdate('Y-m-d', intdiv($nowMs, 1000)), 'race_monitor_race' => '6161']);
$ofEntry3 = $a->insert('event_entries', ['event_id' => $ofEvent3, 'asset_id' => $ofCar3]);
$ofPlan3 = $a->insert('strategy_plans', ['event_id' => $ofEvent3, 'entry_id' => $ofEntry3, 'name' => 'OF3', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($nowMs - 3600000)]);
$tA->ingest(['event_device_id' => 'ed-of3', 'items' => [['kind' => 'session', 'device' => ['id' => 'of3-dev', 'streamingKey' => 'OF3KEY']],
	$flagItem('track', 'fcy', 'yellow', $nowMs - 500000, 'Full Course Yellow'), $lapItem(1, $nowMs - 300000)]]);
$of3 = fn () => array_column($a->all('SELECT flag FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $ofPlan3]), 'flag');
check($of3() === ['Y'], 'FT200 alone: the lap is a caution lap');
(new Bridge($a))->timing(['items' => [['kind' => 'official_flag', 'race' => '6161', 'session_key' => 'rm:6161:1', 'flag' => 'Green', 'start_utc' => $nowMs - 410000]]]);
check($of3() === ['G'], 'the bridge\'s official green re-judges the lap the FT200 called yellow');

// Local flags (the flag station the car is passing) show in the log and the banner's data but never make a caution lap.
$tA->ingest(['event_device_id' => 'ed-flags', 'items' => [$flagItem('local', 'station_y', 'yellow', $t0 + 600000, 'Local yellow')]]);
$fStatus = $statusA->statusForPlan($a->find('strategy_plans', $fPlan));
check(($fStatus['flags']['local']['level'] ?? null) === 'yellow' && count(array_filter($fStatus['incidents'], fn ($i) => $i['scope'] === 'local')) === 1, 'a local flag is in the flag status and the incident log');
// ── Race Monitor race finder ────────────────────────────────────────────────

$rmHtml = (string) file_get_contents(__DIR__ . '/fixtures/race-monitor-live.html');
$rmRaces = RaceMonitorFinder::parse($rmHtml);
$rmById = array_column($rmRaces, null, 'id');
check(count($rmRaces) === 42 && isset($rmById['162619']), 'finder: every race on Race Monitor\'s live page is read');
check($rmById['162619']['series'] === 'WRL - Championship' && $rmById['162619']['track'] === 'Circuit of the Americas'
	&& $rmById['162619']['start'] === 1796392800 && $rmById['162619']['end'] === 1796601600, 'finder: a race\'s series, track and span');
check($rmById['171660']['track'] === 'Autódromo Int de Chapecó' && $rmById['171625']['track'] === 'The Dome @ America\'s Center', 'finder: HTML entities are decoded, and a track may hold an @');
check(RaceMonitorFinder::parse('<html>nothing here</html>') === [], 'finder: a page with no races parses to none');

$rmEvent = ['start_date' => '2026-12-04', 'end_date' => '2026-12-06', 'zone' => 'America/Chicago',
	'track_name' => 'Circuit of the Americas', 'track_short' => 'COTA', 'series_name' => 'World Racing League', 'series_short' => 'WRL'];
$ranked = RaceMonitorFinder::rank($rmRaces, $rmEvent);
check($ranked !== [] && $ranked[0]['id'] === '162619' && $ranked[0]['best'] === true && $ranked[1]['best'] === false, 'finder: the COTA event\'s own race ranks first, as the best match');
$rmAlias = RaceMonitorFinder::rank($rmRaces, ['track_name' => 'COTA', 'track_short' => 'COTA'] + $rmEvent);
check($rmAlias[0]['id'] === '162619', 'finder: the track\'s initials match "Circuit of the Americas"');
$rmShort = RaceMonitorFinder::rank($rmRaces, ['track_name' => 'Circuit of the Americas Full', 'track_short' => 'COTA', 'series_name' => null, 'series_short' => null] + $rmEvent);
check($rmShort[0]['id'] === '162619', 'finder: a longer track name and a short name still find it');
$rmVir = RaceMonitorFinder::rank($rmRaces, ['track_name' => 'Virginia International Raceway', 'track_short' => 'VIR', 'series_name' => null, 'series_short' => null] + $rmEvent);
check(in_array($rmVir[0]['id'], ['171669', '171671'], true), 'finder: VIR matches the VIR races on those days');
$rmNoSeries = RaceMonitorFinder::rank($rmRaces, ['series_name' => null, 'series_short' => null] + $rmEvent);
check($rmNoSeries[0]['id'] === '162619', 'finder: the track alone is enough');
check($ranked[0]['score'] > RaceMonitorFinder::rank($rmRaces, ['series_name' => null, 'series_short' => null] + $rmEvent)[0]['score'], 'finder: the series\' name or abbreviation in the race title adds to the score');
$rmLate = RaceMonitorFinder::rank($rmRaces, ['start_date' => '2026-12-20', 'end_date' => '2026-12-21'] + $rmEvent);
check($rmLate === [], 'finder: only races overlapping the event\'s dates (a day either side) are offered');
$rmDay = RaceMonitorFinder::rank($rmRaces, ['start_date' => '2026-12-07', 'end_date' => '2026-12-07'] + $rmEvent);
check(in_array('162619', array_column($rmDay, 'id'), true), 'finder: a day after the race still counts (a day\'s grace)');
$rmNoTrack = RaceMonitorFinder::rank($rmRaces, ['track_name' => null, 'track_short' => null] + $rmEvent);
check($rmNoTrack[0]['id'] === '162619', 'finder: an event with no track still ranks by series');

// Fetching: cached, and a failure (or a page that parses to nothing) says so instead of throwing.
$rmCalls = 0;
$rmGet = function () use (&$rmCalls, $rmHtml) {
	$rmCalls++;
	return $rmHtml;
};
db()->run('DELETE FROM weather_cache WHERE position_key = :k', ['k' => RaceMonitorFinder::CACHE_KEY]);
$first = RaceMonitorFinder::races($rmGet);
$second = RaceMonitorFinder::races($rmGet);
check(count($first['races']) === 42 && $rmCalls === 1 && count($second['races']) === 42, 'finder: the list is fetched once and shared for a while');
db()->run('UPDATE weather_cache SET fetched_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 HOUR) WHERE position_key = :k', ['k' => RaceMonitorFinder::CACHE_KEY]);
$stale = RaceMonitorFinder::races(fn () => null);
check(count($stale['races'] ?? []) === 42, 'finder: when Race Monitor can\'t be read, the last list is used');
db()->run('DELETE FROM weather_cache WHERE position_key = :k', ['k' => RaceMonitorFinder::CACHE_KEY]);
$none = RaceMonitorFinder::races(fn () => null);
check(isset($none['error']) && !isset($none['races']), 'finder: no list and no cache: an error for the page to show');
$empty = RaceMonitorFinder::races(fn () => '<html>changed</html>');
check(isset($empty['error']) && (int) db()->value('SELECT COUNT(*) FROM weather_cache WHERE position_key = :k', ['k' => RaceMonitorFinder::CACHE_KEY]) === 0, 'finder: a page that parses to no races is an error and is not cached');

// ── Start gate: laps from before the start fill pace rows ahead of lap 1 ─────

$gEvent = $a->insert('events', ['name' => 'Start gate', 'start_date' => '2026-11-29', 'end_date' => '2026-12-01']);
$gSetup = function (string $key, array $plan = [], array $car = []) use ($a, $gEvent, $t0, $tA) {
	$carId = $a->insert('assets', ['kind' => 'car', 'nickname' => $key, 'base_km' => 0, 'podium_device' => $key] + $car);
	$entry = $a->insert('event_entries', ['event_id' => $gEvent, 'asset_id' => $carId]);
	$planId = $a->insert('strategy_plans', $plan + ['event_id' => $gEvent, 'entry_id' => $entry, 'name' => $key, 'race_length_ms' => 3600000,
		'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($t0 - 86400000)]);
	$tA->ingest(['event_device_id' => 'ed-' . $key, 'items' => [['kind' => 'session', 'device' => ['id' => $key . '-dev', 'streamingKey' => $key]]]]);
	return [$carId, $planId];
};
$gRows = fn (string $planId) => $a->all('SELECT seq, flag, lap_ms, lap_source, telemetry_lap_id, is_pit, telemetry_fuel_before_l, telemetry_fuel_after_l FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $planId]);
// The sheet's shape: P for a pace row, R for a race lap.
$gFlags = fn (string $planId) => implode(',', array_map(fn ($r) => $r['flag'] === 'P' ? 'P' : 'R', $gRows($planId)));
$gLap = fn (int $n, int $startMs, int $endMs, array $extra = []) => $lapItem($n, $endMs, ['start_utc' => $startMs, 'lap_time_s' => ($endMs - $startMs) / 1000] + $extra);
$gStart = $t0 + 1000000;
$gFuel = fn (array $used, float $refuels) => ['stats' => [
	'calc_fuel_used_l' => ['min' => min($used), 'max' => max($used), 'avg' => 1, 'first' => $used[0], 'last' => $used[count($used) - 1], 'n' => 1000],
	'calc_fuel_trusted' => ['min' => 1, 'max' => 1, 'avg' => 1, 'first' => 1, 'last' => 1, 'n' => 1000],
	'calc_fuel_refuels' => $counter($refuels)]];

// An event with no Race Monitor race: the scheduled start. The grid lap, and a pace lap that ends just after the start, fill pace rows. The first lap after it is race lap 1.
[$g1Car, $g1] = $gSetup('GG1KEY', ['race_start_at' => Convert::dt($gStart)]);
$tA->ingest(['event_device_id' => 'ed-GG1KEY', 'items' => [$gLap(1, $t0, $t0 + 990000)]]);
check($gFlags($g1) === 'P', 'start gate: the lap from the grid (from before the start) fills a pace row');
$tA->ingest(['event_device_id' => 'ed-GG1KEY', 'items' => [$gLap(2, $t0 + 990000, $gStart + 600)]]);
check($gFlags($g1) === 'P,P', 'start gate: a pace lap that ends at the start crossing is a pace row');
$g1Status = $statusA->statusForPlan($a->find('strategy_plans', $g1));
check(($g1Status['pre_start']['lap'] ?? null) === 2 && ($g1Status['pre_start']['start_ms'] ?? null) === $gStart, 'start gate: the status says which lap was a pre-start lap and the start it was judged against');
$tA->ingest(['event_device_id' => 'ed-GG1KEY', 'items' => [$gLap(3, $gStart + 500, $gStart + 101000)]]);
$g1Rows = $gRows($g1);
check($gFlags($g1) === 'P,P,R' && (int) $g1Rows[2]['lap_ms'] === 100500 && $g1Rows[2]['flag'] === 'G', 'start gate: the first lap that starts after the start is race lap 1 (green, not the pace rows\' flag), after the pace rows');
check($statusA->statusForPlan($a->find('strategy_plans', $g1))['pre_start'] === null, 'start gate: nothing to say once a race lap filled');
$gate = new StartGate($a);
$g1Plan = $a->find('strategy_plans', $g1);
$gl = fn (int $startMs) => ['session_id' => null, 'start_at' => Convert::dt($startMs), 'end_at' => Convert::dt($startMs + 100000), 'lap_ms' => 100000];
check($gate->preStart($g1Plan, $gl($gStart - 1500)) === null && $gate->preStart($g1Plan, $gl($gStart - 2500)) === $gStart, 'start gate: a 2 s tolerance on the start');
[$g4Car, $g4] = $gSetup('GG4KEY');
$tA->ingest(['event_device_id' => 'ed-GG4KEY', 'items' => [$gLap(1, $t0, $t0 + 990000)]]);
check(count($gRows($g4)) === 1, 'start gate: a sheet with no start time known fills as before');
[$g5Car, $g5] = $gSetup('GG5KEY', ['mode' => 'practice', 'race_start_at' => Convert::dt($gStart)]);
$tA->ingest(['event_device_id' => 'ed-GG5KEY', 'items' => [$gLap(1, $t0, $t0 + 990000), $gLap(2, $gStart, $gStart + 100000)]]);
check($gFlags($g5) === 'P,R', 'start gate: on a practice sheet a lap from before the session started is a pace row');
[$g6Car, $g6] = $gSetup('GG6KEY', ['race_start_at' => Convert::dt($gStart)], ['podium_fuel_used_channel' => 'calc_fuel_used_l']);
$tA->ingest(['event_device_id' => 'ed-GG6KEY', 'items' => [$gLap(1, $t0, $gStart - 5000, $gFuel([0, 8.5], 0)), $gLap(2, $gStart, $gStart + 100000, $gFuel([8.5, 9.0, 0.0, 1.1], 1))]]);
$g6Rows = $gRows($g6);
check($gFlags($g6) === 'P,R' && (int) $g6Rows[1]['is_pit'] === 1 && (float) $g6Rows[1]['telemetry_fuel_before_l'] === 9.0 && (float) $g6Rows[1]['telemetry_fuel_after_l'] === 1.1,
	'start gate: a refuel on the first lap after the start is found against the pace row\'s count');

// An event with a Race Monitor race: our official lap 1 is the start. Laps wait for it, then fill from the lap paired with it.
$hNow = (int) floor(microtime(true) * 1000);
$hToday = gmdate('Y-m-d', intdiv($hNow, 1000));
$hSetup = function (string $key, string $race, int $schedMs, array $car = []) use ($a, $hToday, $tA, $hNow) {
	$event = $a->insert('events', ['name' => 'Hold ' . $key, 'start_date' => $hToday, 'end_date' => $hToday, 'race_monitor_race' => $race]);
	$carId = $a->insert('assets', ['kind' => 'car', 'nickname' => $key, 'base_km' => 0, 'podium_device' => $key] + $car);
	$entry = $a->insert('event_entries', ['event_id' => $event, 'asset_id' => $carId, 'race_number' => substr($race, -2)]);
	$planId = $a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $entry, 'name' => $key, 'race_length_ms' => 3600000, 'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5,
		'target_lap_ms' => 100000, 'telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($hNow - 7200000), 'timing_fill' => 1, 'timing_from_at' => Convert::dt($hNow - 7200000),
		'race_start_at' => Convert::dt($schedMs)]);
	$tA->ingest(['event_device_id' => 'ed-' . $key, 'items' => [['kind' => 'session', 'device' => ['id' => $key . '-dev', 'streamingKey' => $key]]]]);
	return [$carId, $planId];
};
$hOfficial = fn (string $planId, string $carId, string $race, int $lapMs, int $crossedMs) => (new Timing($a))->record($a->find('strategy_plans', $planId), $carId, substr($race, -2), 'rm:' . $race . ':1', 'Race', [['lap' => 1, 'lap_ms' => $lapMs, 'total_ms' => $lapMs, 'crossed_ms' => $crossedMs]]);

// Today's real race: a yellow start. Laps 1 to 3 count, under whatever flag; the grid lap, the formation lap and the pace lap before them are pace rows.
$hSched = $hNow - 900000;
[$h1Car, $h1] = $hSetup('HH1KEY', '8801', $hSched);
$a->insert('timing_flags', ['race' => '8801', 'session_key' => 'rm:8801:1', 'flag' => 'Yellow', 'started_at' => Convert::dt($hSched - 100000)], false);
$tA->ingest(['event_device_id' => 'ed-HH1KEY', 'items' => [$flagItem('track', 'fcy', 'yellow', $hSched - 100000, 'Yellow'),
	$gLap(1, $hSched - 2000000, $hSched - 399000), $gLap(2, $hSched - 399000, $hSched - 143000), $gLap(3, $hSched - 143000, $hSched + 131400),
	$gLap(4, $hSched + 131400, $hSched + 335200), $gLap(5, $hSched + 335200, $hSched + 492900)]]);
check($gRows($h1) === [] && ($statusA->statusForPlan($a->find('strategy_plans', $h1))['held'] ?? null) === 5, 'start gate: with our official lap 1 not here yet, the laps are held, not filled');
$hOfficial($h1, $h1Car, '8801', 210865, $hSched + 326800);
$h1Rows = $gRows($h1);
check($gFlags($h1) === 'P,P,P,R,R' && $h1Rows[3]['lap_source'] === 'official' && (int) $h1Rows[3]['lap_ms'] === 210865 && $h1Rows[3]['telemetry_lap_id'] !== null
	&& (int) $h1Rows[4]['lap_ms'] === 157700, 'start gate: the three laps before lap 1 are pace rows; official lap 1 and the telemetry lap that pairs with it (8 s apart) are race lap 1; the next is lap 2');
check(($statusA->statusForPlan($a->find('strategy_plans', $h1))['held'] ?? null) === 0, 'start gate: nothing held once lap 1 is in');
$tA->ingest(['event_device_id' => 'ed-HH1KEY', 'items' => [$gLap(6, $hSched + 492900, $hSched + 600000)]]);
check($gFlags($h1) === 'P,P,P,R,R,R', 'start gate: laps after lap 1 fill as they arrive');

// Red Mist primary on an event that also has a Race Monitor race: official lap 1 arrives under the Red Mist key and is the start all the same.
$hRedmist = function (string $planId, ?int $redmist, bool $keepRace = true) use ($a) {
	$a->execute('UPDATE events SET redmist_event = :rm' . ($keepRace ? '' : ', race_monitor_race = NULL') . ' WHERE team_id = :team_id AND id = (SELECT event_id FROM strategy_plans WHERE id = :p AND team_id = :team_id)', ['rm' => $redmist, 'p' => $planId]);
};
$hPace = fn (string $key) => $tA->ingest(['event_device_id' => 'ed-' . $key, 'items' => [$gLap(1, $hSched - 2000000, $hSched - 399000), $gLap(2, $hSched - 399000, $hSched - 143000), $gLap(3, $hSched - 143000, $hSched + 131400),
	$gLap(4, $hSched + 131400, $hSched + 335200), $gLap(5, $hSched + 335200, $hSched + 492900)]]);
$hRedmistLap1 = fn (string $planId, string $carId, string $key) => (new Timing($a))->record($a->find('strategy_plans', $planId), $carId, '77', $key, 'Race', [['lap' => 1, 'lap_ms' => 210865, 'total_ms' => 210865, 'crossed_ms' => $hSched + 326800]]);
$hHeld = fn (string $planId) => $statusA->statusForPlan($a->find('strategy_plans', $planId))['held'] ?? null;
[$rvCar, $rv] = $hSetup('RVRKEY', '8877', $hSched);
$hRedmist($rv, 540);
$hPace('RVRKEY');
check($gRows($rv) === [] && $hHeld($rv) === 5, 'start gate, Red Mist primary: before lap 1 the laps are held');
$hRedmistLap1($rv, $rvCar, 'redmist:540:35');
check($gFlags($rv) === 'P,P,P,R,R' && $hHeld($rv) === 0, 'start gate, Red Mist primary: official lap 1 under the Red Mist key is the start (three pace rows, then lap 1 and 2)');

// An event with only a Red Mist event is followed too: laps wait for lap 1, and its arrival releases them.
[$roCar, $ro] = $hSetup('ROOKEY', '8878', $hSched);
$hRedmist($ro, 541, false);
$hPace('ROOKEY');
check($gRows($ro) === [] && $hHeld($ro) === 5, 'start gate, Red Mist only: before lap 1 the laps are held');
$hRedmistLap1($ro, $roCar, 'redmist:541:7');
check($gFlags($ro) === 'P,P,P,R,R' && $hHeld($ro) === 0, 'start gate, Red Mist only: official lap 1 releases the held laps and is the start');

// The sheet follows Race Monitor's key, which became an alias of Red Mist's: lap 1 under Red Mist's key is the sheet's.
[$raCar, $ra] = $hSetup('RAAKEY', '8879', $hSched);
$hRedmist($ra, 542);
$a->update('strategy_plans', $ra, ['timing_session' => 'rm:8879:1']);
$a->execute("INSERT INTO timing_session_aliases (team_id, asset_id, alias_key, session_key, created_at) VALUES (:team_id, :c, 'rm:8879:1', 'redmist:542:9', UTC_TIMESTAMP())", ['c' => $raCar]);
$hPace('RAAKEY');
$hRedmistLap1($ra, $raCar, 'redmist:542:9');
check($gFlags($ra) === 'P,P,P,R,R' && $hHeld($ra) === 0, 'start gate: the sheet\'s session named by an alias still finds lap 1 under the kept key');

// Red Mist only, and its feed is alive but never scores our car: once its leader has 2 laps the held laps fill by the schedule.
[$rlCar, $rl] = $hSetup('RLLKEY', '8880', $hNow - 7200000);
$hRedmist($rl, 543, false);
$a->update('strategy_plans', $rl, ['race_length_ms' => 8 * 3600000]);
$a->insert('timing_flags', ['race' => 'redmist:543', 'session_key' => 'redmist:543:1', 'flag' => 'Green', 'started_at' => Convert::dt($hNow - 60000)], false);
(new Bridge($a))->report(['bridge_id' => 'bg-rl', 'cars' => [], 'race_monitor' => [], 'redmist' => [['event' => 543, 'session' => 1, 'state' => 'live', 'last_data_utc' => $hNow - 5000, 'leader_laps' => 1]]]);
$tA->ingest(['event_device_id' => 'ed-RLLKEY', 'items' => [$gLap(60, $hNow - 300000, $hNow - 200000)]]);
check($gRows($rl) === [], 'start gate, Red Mist only: with its leader on lap 1, fresh data and no lap of ours, laps are held');
(new Bridge($a))->report(['bridge_id' => 'bg-rl', 'cars' => [], 'race_monitor' => [], 'redmist' => [['event' => 543, 'session' => 1, 'state' => 'live', 'last_data_utc' => $hNow - 5000, 'leader_laps' => 60]]]);
$tA->ingest(['event_device_id' => 'ed-RLLKEY', 'items' => [$gLap(61, $hNow - 200000, $hNow - 100000)]]);
check(count($gRows($rl)) === 2, 'start gate, Red Mist only: once its leader has 2 laps the held laps fill by the schedule');

// The race as it ran today, with fuel: a 37-minute grid lap and the formation lap are pace rows ahead of lap 1. They count for
// fuel (Dash used) and for the car's mileage (the run sheet's track session counts every row), not as race laps.
$fSched = $hNow - 900000;
[$fCar, $fPlan] = $hSetup('HHFKEY', '8816', $fSched, ['podium_fuel_used_channel' => 'calc_fuel_used_l']);
$tA->ingest(['event_device_id' => 'ed-HHFKEY', 'items' => [$gLap(1, $fSched - 2620000, $fSched - 400000, $gFuel([0, 3.0], 0)), $gLap(2, $fSched - 400000, $fSched - 150000, $gFuel([3.0, 4.2], 0)),
	$gLap(3, $fSched - 150000, $fSched + 100000, $gFuel([4.2, 6.7], 0)), $gLap(4, $fSched + 100000, $fSched + 200000, $gFuel([6.7, 9.2], 0))]]);
check($gRows($fPlan) === [], 'pre-start: held until official lap 1');
$hOfficial($fPlan, $fCar, '8816', 250000, $fSched + 100000 - 2000);
$fRows = $a->all('SELECT flag, lap_ms, dash_fuel_used_l, lap_source FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $fPlan]);
check($gFlags($fPlan) === 'P,P,R,R' && (int) $fRows[0]['lap_ms'] === 2220000 && $fRows[2]['lap_source'] === 'official',
	'pre-start: the 37-minute grid lap and the formation lap are pace rows; official lap 1 is race lap 1');
check(array_map(fn ($r) => (float) $r['dash_fuel_used_l'], $fRows) === [3.0, 4.2, 6.7, 9.2], 'pre-start: the pace rows carry Dash used, so the fuel they burned counts');
$fPlanRow = $a->find('strategy_plans', $fPlan);
check((int) $a->value('SELECT laps FROM track_sessions WHERE team_id = :team_id AND id = :id', ['id' => $fPlanRow['session_id']]) === 4, 'pre-start: the car\'s mileage counts the pace rows (track session laps 4)');
check((int) $a->value("SELECT COUNT(*) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL AND flag <> 'P'", ['p' => $fPlan]) === 2, 'pre-start: green-lap counts leave the pace rows out');

// The crew's lap form: P rows keep P, and a lap the crew adds never takes a pace row's place.
$fP1 = $a->one('SELECT * FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p ORDER BY seq LIMIT 1', ['p' => $fPlan]);
check((int) $fP1['telemetry_flag'] === 1, 'pre-start: a pace row is marked as telemetry\'s flag');
$fSaved = LapRows::keepFilled(['flag' => 'G'] + $fP1, $fP1, $editor, null, 'G');
check($fSaved['flag'] === 'P', 'pre-start: a save from a browser that last saw the row as G keeps P');
$fChanged = LapRows::keepFilled(['flag' => 'G'] + $fP1, $fP1, $editor, null, 'P');
check($fChanged['flag'] === 'G' && (int) $fChanged['telemetry_flag'] === 0, 'pre-start: the crew changing a pace row they saw as P to G is their choice and stays');
$fAdded = ['id' => Uuid::v7(), 'seq' => 99, 'flag' => 'G', 'lap_ms' => 99000, 'dash_fuel_used_l' => null, 'entered_ms' => null, 'notes' => null, 'deleted_at' => null];
[$fWCar, $fW] = $gSetup('GGWKEY', ['race_start_at' => Convert::dt($gStart)]);
$tA->ingest(['event_device_id' => 'ed-GGWKEY', 'items' => [$gLap(1, $t0, $gStart - 5000)]]);
$fNone = [];
check(LapRows::absorbTwin($a, $fW, $fAdded, $fNone)['seq'] === 99 && $fNone === [], 'pre-start: a lap the crew adds with only pace rows waiting is not absorbed into a pace row');

// A refuel on the grid (a top-off, or "Refuelled now" pressed there) is kept on the pace row but is not a stop.
[$gRCar, $gR] = $gSetup('GGRKEY', ['race_start_at' => Convert::dt($gStart)], ['podium_fuel_used_channel' => 'calc_fuel_used_l']);
$tA->ingest(['event_device_id' => 'ed-GGRKEY', 'items' => [$gLap(1, $t0, $gStart - 300000, $gFuel([0, 2.0], 0)), $gLap(2, $gStart - 300000, $gStart - 5000, $gFuel([2.0, 2.4, 0.0, 0.3], 1)),
	$gLap(3, $gStart, $gStart + 100000, $gFuel([0.3, 2.8], 1))]]);
$gRRows = $a->all('SELECT flag, is_pit, telemetry_pit, dash_fuel_used_l, telemetry_fuel_before_l, telemetry_fuel_after_l FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $gR]);
check($gFlags($gR) === 'P,P,R' && (int) $gRRows[1]['is_pit'] === 0 && (int) $gRRows[1]['telemetry_pit'] === 0 && (float) $gRRows[1]['telemetry_fuel_before_l'] === 2.4
	&& (float) $gRRows[1]['telemetry_fuel_after_l'] === 0.3 && (float) $gRRows[1]['dash_fuel_used_l'] === 2.4 && (float) $gRRows[2]['dash_fuel_used_l'] === 2.8,
	'pre-start: a refuel on a pace row keeps its readings and is not ticked as a stop; lap 1\'s Dash used counts from the fill');

// A race lap the crew typed before a pre-start lap arrived: the pace row goes in ahead of it.
[$gTCar, $gT] = $gSetup('GGTKEY', ['race_start_at' => Convert::dt($gStart)]);
$a->insert('strategy_laps', ['plan_id' => $gT, 'seq' => 1, 'flag' => 'G', 'lap_ms' => 101000]);
$tA->ingest(['event_device_id' => 'ed-GGTKEY', 'items' => [$gLap(1, $t0, $gStart - 5000)]]);
$gTRows = $gRows($gT);
check($gFlags($gT) === 'P,R' && $gTRows[0]['telemetry_lap_id'] !== null && (int) $gTRows[1]['lap_ms'] === 101000, 'pre-start: a typed race lap moves down behind the pace row');

// Drivers on pace rows: the first pace row has no row before it, so no driver; once the crew names the pace rows' driver, lap 1 takes it.
[$gDCar, $gD] = $gSetup('GGDKEY', ['race_start_at' => Convert::dt($gStart)]);
$tA->ingest(['event_device_id' => 'ed-GGDKEY', 'items' => [$gLap(1, $t0, $gStart - 100000), $gLap(2, $gStart - 100000, $gStart - 5000)]]);
$gDDrivers = fn () => array_column($a->all('SELECT driver_person_id FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $gD]), 'driver_person_id');
check($gFlags($gD) === 'P,P' && $gDDrivers() === [null, null], 'pre-start: pace rows with no driver before them take none');
$gDDriver = $a->insert('people', ['first_name' => 'Pace', 'is_crew' => 1]);
$gDFirst = $a->value('SELECT id FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq = 1', ['p' => $gD]);
$a->update('strategy_laps', $gDFirst, ['driver_person_id' => $gDDriver], false);
LapDriver::cascade($a, $gD, $gDFirst);
$tA->ingest(['event_device_id' => 'ed-GGDKEY', 'items' => [$gLap(3, $gStart, $gStart + 100000)]]);
check($gFlags($gD) === 'P,P,R' && $gDDrivers() === [$gDDriver, $gDDriver, $gDDriver], 'pre-start: the driver named on the pace rows carries to lap 1');

// Laps 1 to 3 under yellow all fill.
[$h2Car, $h2] = $hSetup('HH2KEY', '8802', $hNow - 900000);
$a->insert('timing_flags', ['race' => '8802', 'session_key' => 'rm:8802:1', 'flag' => 'Yellow', 'started_at' => Convert::dt($hNow - 1000000)], false);
$tA->ingest(['event_device_id' => 'ed-HH2KEY', 'items' => [$flagItem('track', 'fcy', 'yellow', $hNow - 1000000, 'Yellow'),
	$gLap(1, $hNow - 1300000, $hNow - 700000), $gLap(2, $hNow - 700000, $hNow - 600000), $gLap(3, $hNow - 600000, $hNow - 500000), $gLap(4, $hNow - 500000, $hNow - 400000)]]);
$hOfficial($h2, $h2Car, '8802', 100000, $hNow - 600000 - 4000);
check($gFlags($h2) === 'P,R,R,R', 'start gate: a start under yellow fills laps 1 to 3 as race laps 1 to 3; the formation lap before lap 1 is a pace row');

// Lap 1 never comes: after 20 minutes the scheduled start is used, and the held laps fill in order.
[$h3Car, $h3] = $hSetup('HH3KEY', '8803', $hNow - 600000);
$tA->ingest(['event_device_id' => 'ed-HH3KEY', 'items' => [$gLap(1, $hNow - 590000, $hNow - 490000)]]);
check($gRows($h3) === [], 'start gate: a lap inside the 20 minutes is held');
$a->update('strategy_plans', $h3, ['race_start_at' => Convert::dt($hNow - 1500000)]);   // time passes
$tA->ingest(['event_device_id' => 'ed-HH3KEY', 'items' => [$gLap(2, $hNow - 490000, $hNow - 390000)]]);
$h3Rows = $gRows($h3);
check(count($h3Rows) === 2 && (int) $h3Rows[0]['seq'] === 1 && (int) $h3Rows[1]['seq'] === 2, 'start gate: past the timeout the held lap is released before the next one, in order');
[$h6Car, $h6] = $hSetup('HH6KEY', '8806', $hNow - 1500000);
$tA->ingest(['event_device_id' => 'ed-HH6KEY', 'items' => [$gLap(1, $hNow - 1700000, $hNow - 1600000), $gLap(2, $hNow - 1600000, $hNow - 1400000)]]);
check($gFlags($h6) === 'P,R', 'start gate: past the timeout, a lap that ended before the scheduled start is a pace row');

// A held lap with a refuel still ticks the stop when released (through the bridge's official lap).
[$h4Car, $h4] = $hSetup('HH4KEY', '8804', $hNow - 600000, ['podium_fuel_used_channel' => 'calc_fuel_used_l']);
$tA->ingest(['event_device_id' => 'ed-HH4KEY', 'items' => [$gLap(1, $hNow - 900000, $hNow - 590000, $gFuel([0, 8.5], 0)), $gLap(2, $hNow - 590000, $hNow - 490000, $gFuel([8.5, 9.0, 0.0, 1.1], 1))]]);
check($gRows($h4) === [], 'start gate: a refuel lap is held too');
(new Bridge($a))->timing(['items' => [['kind' => 'official_lap', 'race' => '8804', 'session_key' => 'rm:8804:1', 'car' => '04', 'lap' => 1, 'lap_ms' => 100000, 'total_ms' => 100000, 'crossed_utc' => $hNow - 490000 - 2000]]]);
$h4Rows = $gRows($h4);
check($gFlags($h4) === 'P,R' && (int) $h4Rows[1]['is_pit'] === 1 && (float) $h4Rows[1]['telemetry_fuel_before_l'] === 9.0 && (float) $h4Rows[1]['telemetry_fuel_after_l'] === 1.1, 'start gate: released with the refuel stop ticked');

// Records that cover missed laps: the missed laps before the start are blank pace rows.
[$m1Car, $m1] = $gSetup('RA1KEY', ['race_start_at' => Convert::dt($gStart)]);
$tA->ingest(['event_device_id' => 'ed-RA1KEY', 'items' => [$gLap(1, $t0, $gStart - 50000),
	$lapItem(3, $gStart + 100200, ['start_utc' => $gStart - 50000, 'lap_time_s' => 100.0, 'laps_skipped' => 1]), $gLap(4, $gStart + 100200, $gStart + 200200)]]);
check($gFlags($m1) === 'P,P,R,R', 'start gate: a record covering the last pace lap and lap 1 (a missed crossing) fills race lap 1, not lap 2');
check((int) $a->value("SELECT COUNT(*) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND telemetry_placeholder = 1 AND flag = 'P'", ['p' => $m1]) === 1, 'start gate: the missed pace lap is a blank pace row');
$mSched = $hNow - 900000;
[$m2Car, $m2] = $hSetup('HH7KEY', '8807', $mSched);
$a->update('strategy_plans', $m2, ['timing_fill' => 0]);
$tA->ingest(['event_device_id' => 'ed-HH7KEY', 'items' => [$gLap(1, $mSched - 2000000, $mSched + 100000),
	$lapItem(2, $mSched + 400000, ['start_utc' => $mSched + 100000, 'lap_time_s' => 200.0, 'laps_skipped' => 1]), $gLap(3, $mSched + 400000, $mSched + 500000)]]);
$hOfficial($m2, $m2Car, '8807', 200000, $mSched + 400000 - 3000);
check($gFlags($m2) === 'P,P,R,R' && (int) $gRows($m2)[2]['lap_ms'] === 200000, 'start gate: with a Race Monitor race, a record spanning a pace lap and lap 1 is race lap 1');

// Our own session's lap 1 only.
[$s1Car, $s1] = $hSetup('HH8KEY', '8808', $hNow - 900000);
$a->update('strategy_plans', $s1, ['timing_session' => 'rm:8808:2']);
$tA->ingest(['event_device_id' => 'ed-HH8KEY', 'items' => [$gLap(1, $hNow - 700000, $hNow - 500000)]]);
(new Timing($a))->record(null, $s1Car, '08', 'rm:8808:1', 'Qualifying', [['lap' => 1, 'lap_ms' => 200000, 'total_ms' => 200000, 'crossed_ms' => $hNow - 500000 - 1000]]);
check($gRows($s1) === [] && ($statusA->statusForPlan($a->find('strategy_plans', $s1))['held'] ?? null) === 1, 'start gate: another session\'s lap 1 in the same race is not our start');
(new Timing($a))->record(null, $s1Car, '08', 'rm:8808:2', 'Race', [['lap' => 1, 'lap_ms' => 200000, 'total_ms' => 200000, 'crossed_ms' => $hNow - 500000 - 1000]]);
check(count($gRows($s1)) === 1, 'start gate: the sheet\'s own session\'s lap 1 is');
[$s2Car, $s2] = $hSetup('HH9KEY', '8809', $hNow - 900000);
$tA->ingest(['event_device_id' => 'ed-HH9KEY', 'items' => [$gLap(1, $hNow - 700000, $hNow - 500000)]]);
(new Timing($a))->record(null, $s2Car, '09', 'rm:8809:0', 'Warmup', [['lap' => 1, 'lap_ms' => 200000, 'total_ms' => 200000, 'crossed_ms' => $hNow - 900000 - 7200000 + 100000]]);
check($gRows($s2) === [], 'start gate: with no session linked, a lap 1 from long before the scheduled start (a warmup) is not the start');

// The timeout waits while Race Monitor is alive for the race.
[$t1Car, $t1] = $hSetup('HHAKEY', '8810', $hNow - 1500000);
$a->insert('timing_flags', ['race' => '8810', 'session_key' => 'rm:8810:1', 'flag' => 'Yellow', 'started_at' => Convert::dt($hNow - 60000)], false);
$tA->ingest(['event_device_id' => 'ed-HHAKEY', 'items' => [$gLap(1, $hNow - 300000, $hNow - 200000)]]);
check($gRows($t1) === [], 'start gate: 25 minutes past the schedule with Race Monitor still sending, the lap is still held');
$a->execute("UPDATE timing_flags SET started_at = :at WHERE team_id = :team_id AND race = '8810'", ['at' => Convert::dt($hNow - 1200000)]);
$tA->ingest(['event_device_id' => 'ed-HHAKEY', 'items' => [$gLap(2, $hNow - 200000, $hNow - 100000)]]);
check(count($gRows($t1)) === 2, 'start gate: once Race Monitor has been quiet 10 minutes the schedule is used and the held laps fill');
[$t2Car, $t2] = $hSetup('HHBKEY', '8811', $hNow - 1500000);
$a->update('strategy_plans', $t2, ['race_length_ms' => 1000000]);
$a->insert('timing_flags', ['race' => '8811', 'session_key' => 'rm:8811:1', 'flag' => 'Yellow', 'started_at' => Convert::dt($hNow - 60000)], false);
$tA->ingest(['event_device_id' => 'ed-HHBKEY', 'items' => [$gLap(1, $hNow - 300000, $hNow - 200000)]]);
check(count($gRows($t2)) === 1, 'start gate: past the end of the session nothing is held, however alive Race Monitor is');

// Held laps are released by any ingest and by the status poll.
[$u1Car, $u1] = $hSetup('HHCKEY', '8812', $hNow - 600000);
$tA->ingest(['event_device_id' => 'ed-HHCKEY', 'items' => [$gLap(1, $hNow - 590000, $hNow - 490000)]]);
$a->update('strategy_plans', $u1, ['race_start_at' => Convert::dt($hNow - 1500000)]);
$tA->ingest(['event_device_id' => 'ed-HHCKEY', 'items' => [['kind' => 'sample', 'utc' => $hNow - 1000, 'data' => ['Utc' => $hNow - 1000, 'speed' => 1.0]]]]);
check(count($gRows($u1)) === 1, 'start gate: a batch with only samples releases the held laps');
[$u2Car, $u2] = $hSetup('HHDKEY', '8813', $hNow - 600000);
$tA->ingest(['event_device_id' => 'ed-HHDKEY', 'items' => [$gLap(1, $hNow - 590000, $hNow - 490000)]]);
$a->update('strategy_plans', $u2, ['race_start_at' => Convert::dt($hNow - 1500000)]);
$statusA->statusForPlan($a->find('strategy_plans', $u2));
check($gRows($u2) === [], 'start gate: the status poll only reads, it releases nothing');
$tA->ingest(['event_device_id' => 'ed-HHDKEY', 'items' => [['kind' => 'sample', 'utc' => $hNow - 1000, 'data' => ['Speed' => 1.0]]]]);
check(count($gRows($u2)) === 1, 'start gate: the next sample batch releases them');

// Lap 1 is in but nobody released yet, and a later lap arrives: the earlier laps go first, in order.
[$o1Car, $o1] = $hSetup('HHEKEY', '8814', $hNow - 900000);
$oSched = $hNow - 900000;
$tA->ingest(['event_device_id' => 'ed-HHEKEY', 'items' => [$gLap(1, $oSched + 100000, $oSched + 300000), $gLap(2, $oSched + 300000, $oSched + 400000)]]);
$a->insert('timing_laps', ['asset_id' => $o1Car, 'session_key' => 'rm:8814:1', 'car_number' => '14', 'lap_no' => 1, 'lap_ms' => 200000, 'crossed_at' => Convert::dt($oSched + 300000 - 1000)], false);
$tA->ingest(['event_device_id' => 'ed-HHEKEY', 'items' => [$gLap(3, $oSched + 400000, $oSched + 500000)]]);
check(array_map('intval', array_column($gRows($o1), 'lap_ms')) === [200000, 100000, 100000], 'start gate: a lap arriving while earlier ones are still held is placed after them');

// Reviewer scenarios: warmup lap 1, record paired with lap 1 carrying laps_skipped, long delay, bridge lag.
$rRows = fn ($p) => array_map(fn ($r) => [(int) $r['seq'], (int) $r['lap_ms'], $r['lap_source']], $gRows($p));
$rOff = fn (string $planId, string $carId, string $race, string $sess, array $laps) => (new Timing($a))->record($a->find('strategy_plans', $planId), $carId, substr($race, -2), 'rm:' . $race . ':' . $sess, 'S', $laps);
// N1: our car's lap 1 in a warmup session of the same race 2 h before the scheduled start.
$rSched = $hNow - 600000;
[$n1Car, $n1] = $hSetup('NN1KEY', '8911', $rSched);
$rOff($n1, $n1Car, '8911', '0', [['lap' => 1, 'lap_ms' => 100000, 'total_ms' => 100000, 'crossed_ms' => $rSched - 7200000]]);
$tA->ingest(['event_device_id' => 'ed-NN1KEY', 'items' => [$gLap(1, $hNow - 590000, $hNow - 490000)]]);
check(array_filter($rRows($n1), fn ($r) => $r[2] === 'telemetry') === [], 'start gate: N1: pace lap held while race lap 1 has not arrived (warmup lap 1 within 3h)');
// N2: the bridge missed the last pace crossing; the record ending at lap 1's crossing has laps_skipped 1.
[$n2Car, $n2] = $hSetup('NN2KEY', '8912', $rSched);
$tA->ingest(['event_device_id' => 'ed-NN2KEY', 'items' => [
	$gLap(1, $rSched - 300000, $rSched - 200000),
	$lapItem(3, $rSched + 100000, ['start_utc' => $rSched - 200000, 'lap_time_s' => 100.0, 'laps_skipped' => 1]),
	$gLap(4, $rSched + 100000, $rSched + 200000)]]);
$rOff($n2, $n2Car, '8912', '1', [['lap' => 1, 'lap_ms' => 101000, 'total_ms' => 101000, 'crossed_ms' => $rSched + 100000],
	['lap' => 2, 'lap_ms' => 100000, 'total_ms' => 201000, 'crossed_ms' => $rSched + 200000]]);
check($gFlags($n2) === 'P,P,R,R' && $rRows($n2)[2][2] === 'official', 'start gate: N2: official lap 1 is race lap 1 when its telemetry lap has laps_skipped from before the start');
// N3: start delayed 25 min, lap 1 not in yet; a pace lap ending after the scheduled start.
[$n3Car, $n3] = $hSetup('NN3KEY', '8913', $hNow - 1500000);
$a->insert('timing_flags', ['race' => '8913', 'session_key' => 'rm:8913:1', 'flag' => 'Yellow', 'started_at' => Convert::dt($hNow - 60000)], false);
$tA->ingest(['event_device_id' => 'ed-NN3KEY', 'items' => [$gLap(1, $hNow - 300000, $hNow - 200000)]]);
$tA->ingest(['event_device_id' => 'ed-NN3KEY', 'items' => [$gLap(2, $hNow - 200000, $hNow - 100000)]]);
$rOff($n3, $n3Car, '8913', '1', [['lap' => 1, 'lap_ms' => 100000, 'total_ms' => 100000, 'crossed_ms' => $hNow - 100000]]);
check($gFlags($n3) === 'P,R', 'start gate: N3: delayed start past 20 min: the pace lap is a pace row');
// N4: bridge lag: telemetry laps 0..3 held, then official laps 1..3 in one batch.
[$n4Car, $n4] = $hSetup('NN4KEY', '8914', $rSched);
$tA->ingest(['event_device_id' => 'ed-NN4KEY', 'items' => [$gLap(1, $rSched - 100000, $rSched), $gLap(2, $rSched, $rSched + 100000), $gLap(3, $rSched + 100000, $rSched + 200000), $gLap(4, $rSched + 200000, $rSched + 300000)]]);
$rOff($n4, $n4Car, '8914', '1', [['lap' => 1, 'lap_ms' => 100000, 'total_ms' => 1, 'crossed_ms' => $rSched + 100000], ['lap' => 2, 'lap_ms' => 100000, 'total_ms' => 2, 'crossed_ms' => $rSched + 200000], ['lap' => 3, 'lap_ms' => 100000, 'total_ms' => 3, 'crossed_ms' => $rSched + 300000]]);
check($gFlags($n4) === 'P,R,R,R', 'start gate: bridge lag, held laps then official laps in one batch: a pace row and three laps, none doubled');

// A long yellow start under one flag: no new flag rows, but the bridge says Race Monitor's last line was seconds ago.
[$n5Car, $n5] = $hSetup('NN5KEY', '8915', $hNow - 1500000);
$a->insert('timing_flags', ['race' => '8915', 'session_key' => 'rm:8915:1', 'flag' => 'Yellow', 'started_at' => Convert::dt($hNow - 1400000)], false);
(new Bridge($a))->report(['bridge_id' => 'bg-n5', 'cars' => [], 'race_monitor' => [['race' => '8915', 'state' => 'live', 'last_line_utc' => $hNow - 20000]]]);
$tA->ingest(['event_device_id' => 'ed-NN5KEY', 'items' => [$gLap(1, $hNow - 300000, $hNow - 200000)]]);
check($gRows($n5) === [] && $statusA->statusForPlan($a->find('strategy_plans', $n5))['held'] === 1, 'start gate: a delayed start under one flag, Race Monitor alive only by the bridge\'s last line, still holds');
(new Bridge($a))->report(['bridge_id' => 'bg-n5', 'cars' => [], 'race_monitor' => [['race' => '8915', 'state' => 'live', 'last_line_utc' => $hNow - 900000]]]);
$tA->ingest(['event_device_id' => 'ed-NN5KEY', 'items' => [$gLap(2, $hNow - 200000, $hNow - 100000)]]);
check(count($gRows($n5)) === 2, 'start gate: once that last line is 15 minutes old the held laps fill by the schedule');

// X1: a warmup that ended 25 minutes before the start, noted as the session the sheet saw.
[$x1Car, $x1] = $hSetup('XX1KEY', '8921', $rSched);
(new Timing($a))->record(null, $x1Car, '21', 'rm:8921:0', 'Warmup', [['lap' => 1, 'lap_ms' => 100000, 'total_ms' => 100000, 'crossed_ms' => $rSched - 3600000]]);
Timing::noteSession($a, $a->find('strategy_plans', $x1), 'rm:8921:0', 'GTO', intdiv($rSched - 1500000, 1000));
$tA->ingest(['event_device_id' => 'ed-XX1KEY', 'items' => [$gLap(1, $hNow - 590000, $hNow - 490000)]]);
check($rRows($x1) === [], 'start gate: a warmup\'s lap 1 is not the start even through the session the sheet saw');

// X2: Race Monitor is alive but never scores our car; the leader has 2 laps.
[$x2Car, $x2] = $hSetup('XX2KEY', '8922', $hNow - 7200000);
$a->update('strategy_plans', $x2, ['race_length_ms' => 8 * 3600000]);
$a->update('event_entries', $a->value('SELECT entry_id FROM strategy_plans WHERE id = :id AND team_id = :team_id', ['id' => $x2]), ['race_number' => '979']);
$a->insert('timing_flags', ['race' => '8922', 'session_key' => 'rm:8922:1', 'flag' => 'Green', 'started_at' => Convert::dt($hNow - 60000)], false);
(new Bridge($a))->report(['bridge_id' => 'bg-x2', 'cars' => [], 'race_monitor' => [['race' => '8922', 'session' => '1', 'state' => 'live', 'last_line_utc' => $hNow - 5000, 'leader_laps' => 1]]]);
$tA->ingest(['event_device_id' => 'ed-XX2KEY', 'items' => [$gLap(60, $hNow - 300000, $hNow - 200000)]]);
check($gRows($x2) === [], 'start gate: with the leader on lap 1 and no lap of ours, laps are held');
(new Bridge($a))->report(['bridge_id' => 'bg-x2', 'cars' => [], 'race_monitor' => [['race' => '8922', 'session' => '1', 'state' => 'live', 'last_line_utc' => $hNow - 5000, 'leader_laps' => 60]]]);
$tA->ingest(['event_device_id' => 'ed-XX2KEY', 'items' => [$gLap(61, $hNow - 200000, $hNow - 100000)]]);
check(count($gRows($x2)) === 2, 'start gate: once the leader has 2 laps and no lap of ours exists, the held laps fill by the schedule');
check($statusA->statusForPlan($a->find('strategy_plans', $x2))['no_official_lap'] === '979', 'start gate: the status names the car with no official lap');
// Nothing held: a poll or a sample batch takes no plan lock.

// Cost: once the start is decided and the pace rows are in, a sample batch costs about what it does with no hold.
$qCount = fn () => (int) db()->pdo()->query("SHOW SESSION STATUS LIKE 'Questions'")->fetch(PDO::FETCH_NUM)[1];
$x3s = $hNow - 900000;
[$x3Car, $x3] = $hSetup('XX3KEY', '8923', $x3s);
$tA->ingest(['event_device_id' => 'ed-XX3KEY', 'items' => [$gLap(1, $x3s - 400000, $x3s - 300000), $gLap(2, $x3s - 300000, $x3s - 200000), $gLap(3, $x3s - 200000, $x3s - 100000), $gLap(4, $x3s - 100000, $x3s), $gLap(5, $x3s, $x3s + 100000)]]);
$rOff($x3, $x3Car, '8923', '1', [['lap' => 1, 'lap_ms' => 100000, 'total_ms' => 1, 'crossed_ms' => $x3s + 100000]]);
$sampleBatch = ['event_device_id' => 'ed-XX3KEY', 'items' => [['kind' => 'sample', 'utc' => $hNow, 'data' => ['Speed' => 100]]]];
$tA->ingest($sampleBatch);
$c0 = $qCount();
$tA->ingest($sampleBatch);
$held = $qCount() - $c0 - 1;
[$x4Car, $x4] = $gSetup('XX4KEY');
$tA->ingest(['event_device_id' => 'ed-XX4KEY', 'items' => [['kind' => 'sample', 'utc' => $hNow, 'data' => ['Speed' => 100]]]]);
$c1 = $qCount();
$tA->ingest(['event_device_id' => 'ed-XX4KEY', 'items' => [['kind' => 'sample', 'utc' => $hNow + 1000, 'data' => ['Speed' => 100]]]]);
$base = $qCount() - $c1 - 1;
check($held <= $base + 6, "start gate: a sample batch after the start is decided costs about the no-hold baseline ({$held} vs {$base} queries)");
$x3Locks = array_column($a->all('SELECT seq FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p ORDER BY seq', ['p' => $x3]), 'seq');
check($gFlags($x3) === 'P,P,P,P,R', 'start gate: four pace rows, then lap 1');
// ── Live: standings, the public JSON and its links ──────────────────────────

use RaceWorks\Controllers\LiveController;
use RaceWorks\Core\Request;
use RaceWorks\Live;
use RaceWorks\TrackOutline;
use RaceWorks\TrackMap;
use RaceWorks\SpeedProfile;

Live::$cacheDir = sys_get_temp_dir() . '/rw-live-' . getmypid();
SpeedProfile::$cacheDir = Live::$cacheDir;
$lvNow = (int) floor(microtime(true) * 1000);
$lvToday = gmdate('Y-m-d', intdiv($lvNow, 1000));
$lvTrack = $a->insert('tracks', ['name' => 'Circuit of the Test', 'short_name' => 'COTT', 'timezone' => 'UTC']);
$lvCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Live car', 'base_km' => 0, 'podium_device' => 'LIVEKEY', 'default_number' => '979',
	'live_youtube_url' => 'https://www.youtube.com/live/8aOSqT4Tcws']);
$lvEvent = $a->insert('events', ['name' => 'Live race', 'start_date' => $lvToday, 'end_date' => $lvToday, 'race_monitor_race' => '7777', 'track_id' => $lvTrack]);
$lvEntry = $a->insert('event_entries', ['event_id' => $lvEvent, 'asset_id' => $lvCar, 'race_number' => '979']);
$lvKey = 'rm:7777:3';
$lvStanding = fn (array $over = [], int $at = 0) => $over + ['kind' => 'standing', 'race' => '7777', 'session_key' => $lvKey, 'session_name' => 'Saturday - 8 hour Race', 'car' => '979',
	'class' => 'GTO', 'position' => 12, 'position_of' => 78, 'class_position' => 3, 'class_of' => 14, 'laps' => 12,
	'ahead' => ['car' => '91', 'ms' => 2300], 'behind' => ['car' => '77', 'ms' => 1500], 'time_left_s' => 28430, 'laps_to_go' => null, 'at_utc' => $at ?: $lvNow - 2000];

// Standings: stored per car and session, the newest kept.
$r = (new Bridge($a))->timing(['items' => [$lvStanding(), $lvStanding(['car' => '000']), $lvStanding(['race' => '1'])]]);
check($r['ignored'] === 2 && (int) $a->value('SELECT COUNT(*) FROM timing_standings WHERE team_id = :team_id') === 1, 'standing: kept for our car; an unknown car or race is ignored');
(new Bridge($a))->timing(['items' => [$lvStanding(['position' => 11, 'laps' => 13], $lvNow - 1000)]]);
$lvRow = $a->one('SELECT * FROM timing_standings WHERE team_id = :team_id AND asset_id = :a', ['a' => $lvCar]);
check((int) $a->value('SELECT COUNT(*) FROM timing_standings WHERE team_id = :team_id') === 1 && (int) $lvRow['position_overall'] === 11 && (int) $lvRow['laps'] === 13 && $lvRow['ahead_car'] === '91' && (int) $lvRow['behind_ms'] === 1500, 'standing: the latest per car and session replaces the one before');
(new Bridge($a))->timing(['items' => [$lvStanding(['position' => 40, 'laps' => 2], $lvNow - 30000)]]);
check((int) $a->value('SELECT position_overall FROM timing_standings WHERE team_id = :team_id') === 11, 'standing: one that arrives late, older than the kept one, is dropped');
(new Bridge($a))->timing(['items' => [$lvStanding(['session_key' => 'rm:7777:4'], $lvNow - 1500), $lvStanding(['position' => 'x', 'ahead' => null, 'laps_to_go' => 9999999], $lvNow - 500)]]);
check((int) $a->value('SELECT COUNT(*) FROM timing_standings WHERE team_id = :team_id') === 2 && $a->value("SELECT ahead_car FROM timing_standings WHERE team_id = :team_id AND session_key = 'rm:7777:3'") === null, 'standing: one row per timing session; junk fields and a missing neighbour are stored as null');
check((int) $b->value('SELECT COUNT(*) FROM timing_standings WHERE team_id = :team_id') === 0, 'standing: another team has none');
// The browser sends no class for a car Red Mist gave "0"; the bridge sends "0": the stored class is the same, none.
(new Bridge($a))->timing(['items' => [$lvStanding(['session_key' => 'rm:7777:5', 'class' => ''], $lvNow - 900)]]);
(new Bridge($a))->timing(['items' => [$lvStanding(['session_key' => 'rm:7777:5', 'class' => '0'], $lvNow - 400)]]);
check((int) $a->value("SELECT COUNT(*) FROM timing_standings WHERE team_id = :team_id AND session_key = 'rm:7777:5' AND class_name IS NULL") === 1, 'standing: a class of "0" after none is still none');
$a->execute("DELETE FROM timing_standings WHERE team_id = :team_id AND session_key = 'rm:7777:5'");
(new Bridge($a))->timing(['items' => [$lvStanding(['position' => 11, 'laps' => 13, 'ahead' => ['car' => '91', 'ms' => 2300], 'laps_to_go' => null], $lvNow - 400)]]);

// Official laps, class best, flags and the driver, as RaceWorks already stores them.
$lvLap = fn (int $n, int $ms) => ['kind' => 'official_lap', 'race' => '7777', 'session_key' => $lvKey, 'session_name' => 'Saturday - 8 hour Race', 'car' => '979',
	'lap' => $n, 'lap_ms' => $ms, 'total_ms' => $n * 140000, 'crossed_utc' => $lvNow - 600000 + $n * 1000];
(new Bridge($a))->timing(['items' => [$lvLap(11, 146203), $lvLap(12, 141003), $lvLap(13, 150100),
	['kind' => 'class_best', 'race' => '7777', 'session_key' => $lvKey, 'class' => 'GTO', 'ms' => 139800, 'car' => '12', 'name' => 'Someone', 'for_car' => '979'],
	['kind' => 'official_flag', 'race' => '7777', 'session_key' => $lvKey, 'flag' => 'Yellow', 'start_utc' => $lvNow - 100000],
	['kind' => 'official_flag', 'race' => '7777', 'session_key' => $lvKey, 'flag' => 'Green', 'start_utc' => $lvNow - 50000]]]);
$lvPerson = $a->insert('people', ['first_name' => 'Preston', 'last_name' => 'Brown', 'is_crew' => 1]);
$lvPlan = $a->insert('strategy_plans', ['event_id' => $lvEvent, 'entry_id' => $lvEntry, 'name' => 'Live sheet', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
$a->insert('strategy_laps', ['plan_id' => $lvPlan, 'seq' => 1, 'driver_person_id' => $lvPerson, 'lap_ms' => 140000, 'fuel_in_car_l' => 61.5, 'notes' => 'SECRETNOTE']);

// Telemetry: channels, a fuel channel that must never show, flags, and one clean lap's GPS for the outline.
$lvChannels = [['name' => 'Latitude', 'units' => 'deg'], ['name' => 'Longitude', 'units' => 'deg'], ['name' => 'Speed', 'units' => 'mph'], ['name' => 'RPM', 'units' => ''],
	['name' => 'dash_fuel_l', 'units' => 'L'], ['name' => 'OilTemp', 'units' => 'C'], ['name' => 'PredTime', 'units' => 'min'], ['name' => 'LapDelta', 'units' => 's']];
$lvPoint = fn (int $i, int $n) => [30.1319 + 0.004 * sin(2 * M_PI * $i / $n), -97.6398 + 0.006 * cos(2 * M_PI * $i / $n)];
$lvSample = function (int $atMs, int $i, int $n) use ($lvPoint) {
	[$la, $lo] = $lvPoint($i, $n);
	return ['kind' => 'sample', 'utc' => $atMs, 'data' => ['Utc' => $atMs, 'Latitude' => $la, 'Longitude' => $lo, 'Speed' => 112.44, 'RPM' => 7450.4, 'dash_fuel_l' => 61.5, 'OilTemp' => 99, 'PredTime' => 2.4625, 'LapDelta' => -0.07]];
};
$lvItems = [['kind' => 'session', 'event_device_id' => 'lv-ed', 'device' => ['id' => 'lv-dev', 'name' => 'Live GT4', 'streamingKey' => 'LIVEKEY'], 'channels' => $lvChannels]];
$lvLapMs = 120000;
$lvStart = $lvNow - 20 * 60000;
for ($lap = 1; $lap <= 3; $lap++) {   // three whole laps of 120 one-second fixes, an hour into the day
	$s0 = $lvStart + ($lap - 1) * $lvLapMs;
	for ($i = 0; $i < 120; $i++) {
		$lvItems[] = $lvSample($s0 + $i * 1000, $i, 120);
	}
	$lvItems[] = ['kind' => 'lap', 'lap' => $lap, 'lap_time_s' => $lap === 2 ? 118.2 : 120.0, 'start_utc' => $s0, 'end_utc' => $s0 + $lvLapMs - 1, 'partial' => $lap === 1, 'laps_skipped' => 0];
}
$lvItems[] = $lvSample($lvNow - 3000, 7, 120);
$lvItems[] = ['kind' => 'flag', 'scope' => 'track', 'state' => 'code35', 'label' => 'Code 35', 'level' => 'purple', 'code' => 35, 'start_utc' => $lvNow - 60000];
$lvItems[] = ['kind' => 'flag', 'scope' => 'local', 'state' => 'yellow', 'label' => 'Yellow', 'level' => 'yellow', 'code' => 1, 'start_utc' => $lvNow - 30000];
(new Telemetry($a))->ingest(['event_device_id' => 'lv-ed', 'items' => $lvItems]);

// Links: off until made; a token and the car's number as the friendly name.
check(Live::resolve(db(), 'anything') === null && $a->value('SELECT live_token FROM assets WHERE team_id = :team_id AND id = :id', ['id' => $lvCar]) === null, 'live: a car has no public link until one is made');
Live::enable($a, $lvCar);
$lvCarRow = $a->find('assets', $lvCar);
$lvToken = $lvCarRow['live_token'];
check(\RaceWorks\Core\Token::valid($lvToken) && $lvCarRow['live_slug'] === '979', 'live: turning it on makes a 32-character token and claims the car\'s number as its name');
check(Live::resolve(db(), $lvToken)['id'] === $lvCar && Live::resolve(db(), '979')['id'] === $lvCar && Live::resolve(db(), $lvToken, true)['id'] === $lvCar && Live::resolve(db(), '979', true) === null, 'live: the token or the name finds the car; the overlay takes the token only');
Live::enable($a, $lvCar);
check($a->value('SELECT live_token FROM assets WHERE team_id = :team_id AND id = :id', ['id' => $lvCar]) === $lvToken, 'live: turning it on again keeps the token');
$lvCarB = $b->insert('assets', ['kind' => 'car', 'nickname' => 'B 979', 'base_km' => 0, 'default_number' => '979']);
Live::enable($b, $lvCarB);
$lvB = $b->find('assets', $lvCarB);
check($lvB['live_slug'] === null && \RaceWorks\Core\Token::valid($lvB['live_token']) && Live::resolve(db(), '979')['id'] === $lvCar, 'live: a number another team already uses is not claimed, and it still names the first car');
check(Live::slugTaken('979', $lvCarB) && !Live::slugTaken('979', $lvCar) && Live::cleanSlug(str_repeat('a', 32)) === null && Live::cleanSlug('Bad Name') === null && Live::cleanSlug(' 979 ') === '979', 'live: names are unique across teams and can\'t look like a token');
check(Live::resolve(db(), str_repeat('0', 32)) === null && Live::resolve(db(), 'nope') === null && Live::resolve(db(), "979'; --") === null, 'live: unknown links find nothing');

// The JSON.
$lvCarRow = $a->find('assets', $lvCar) + ['team_name' => 'Team A'];
$lvJson = Live::json($lvCarRow, $lvNow);
$lv = json_decode($lvJson, true);
check($lv['v'] === 1 && $lv['updated_utc'] === $lvNow && $lv['car'] === ['number' => '979', 'name' => 'Team A', 'class' => 'GTO'], 'live JSON: version, time and the car');
check($lv['driver'] === 'Preston Brown', 'live JSON: the driver is whoever the run sheet\'s latest lap names');
check($lv['session'] === ['name' => 'Saturday - 8 hour Race', 'kind' => 'race', 'time_left_s' => 28430, 'laps_to_go' => null], 'live JSON: the session');
check($lv['position'] === ['overall' => 11, 'overall_of' => 78, 'class' => 3, 'class_of' => 14], 'live JSON: positions and counts, overall and in class');
check($lv['lap'] === ['number' => 13, 'last_ms' => 150100, 'best_ms' => 141003, 'class_best_ms' => 139800, 'class_best_car' => '12', 'predicted_ms' => null, 'delta_ms' => null, 'pred_utc' => null], 'live JSON: laps, official last and best and the class best; no predicted lap while Code 35 and a yellow are out');
check($lv['gap'] === ['ahead' => ['car' => '91', 'ms' => 2300], 'behind' => ['car' => '77', 'ms' => 1500]], 'live JSON: gaps in class');
check($lv['flag'] === ['official' => 'Green', 'official_kind' => 'green', 'official_fresh' => true, 'local' => 'Yellow', 'code35' => true, 'track' => 'Purple'],
	'live JSON: the latest official flag with its kind and whether it is fresh, the FT200\'s flag-station flag, its track flag and Code 35');
check($lv['telemetry']['speed_mph'] === 112.4 && $lv['telemetry']['rpm'] === 7450 && $lv['telemetry']['utc'] === $lvNow - 3000, 'live JSON: speed, RPM and when');
check(abs($lv['map']['car']['lat'] - $lvPoint(7, 120)[0]) < 1e-5 && $lv['map']['car']['utc'] === $lvNow - 3000 && $lv['map']['track'] === 'cott', 'live JSON: the car\'s latest GPS fix and the track');
check(is_array($lv['map']['outline']) && count($lv['map']['outline']) >= 40 && count($lv['map']['outline']) <= 400, 'live JSON: the track outline from a clean lap, at most 400 points');
check($lv['video'] === ['youtube_url' => 'https://www.youtube.com/live/8aOSqT4Tcws', 'embed_url' => 'https://www.youtube.com/embed/8aOSqT4Tcws?autoplay=1&mute=1'], 'live JSON: the stream');

// Nothing else gets out: no fuel, pit or strategy, no other channel, no notes.
$lvAllKeys = function (array $a) use (&$lvAllKeys): array {
	$k = [];
	foreach ($a as $key => $v) {
		$k[] = (string) $key;
		if (is_array($v) && !array_is_list($v)) {
			$k = array_merge($k, $lvAllKeys($v));
		}
	}
	return $k;
};
check(array_keys($lv) === ['v', 'updated_utc', 'car', 'driver', 'session', 'flag', 'position', 'lap', 'gap', 'map', 'telemetry', 'video'], 'live JSON: exactly the contract\'s top-level fields');
check(array_keys($lv['telemetry']) === ['speed_mph', 'rpm', 'utc'], 'live JSON: telemetry is speed and RPM only');
$lvLeaky = array_filter($lvAllKeys($lv), fn ($k) => preg_match('/fuel|pit|strateg|stint|tire|tank|oil|temp|note|window/i', $k));
check($lvLeaky === [], 'live JSON: no field is named for fuel, pit, strategy, tires or another channel');
check(!preg_match('/dash_fuel|61\.5|OilTemp|SECRETNOTE|LIVEKEY|rwt_|podium/i', $lvJson), 'live JSON: no fuel level, other channel value, note or Podium device appears');
check(!str_contains($lvJson, $lvToken) && !str_contains($lvJson, $teamA), 'live JSON: neither the token nor the team\'s id is in it');

// "The car's event is on now" is one rule for the live page and the stream: the event's dates in its own zone, a day's
// grace. An event at a Chicago track ended Dec 7; at 01:00 UTC on Dec 9 it is still Dec 8 in Chicago, so it is on.
$ceTrack = $a->insert('tracks', ['name' => 'Chicago test track', 'timezone' => 'America/Chicago']);
$ceCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Zone car', 'base_km' => 0, 'default_number' => '500']);
$ceEvent = $a->insert('events', ['name' => 'Chicago weekend', 'start_date' => '2026-12-05', 'end_date' => '2026-12-07', 'track_id' => $ceTrack]);
$a->insert('event_entries', ['event_id' => $ceEvent, 'asset_id' => $ceCar, 'race_number' => '57']);
$ceCarRow = $a->find('assets', $ceCar) + ['team_name' => 'Team A'];
$ceTeamZone = (string) $a->value('SELECT timezone FROM teams WHERE id = :team_id');
$ceAt = fn (string $utc) => [
	Live::payload($a, $ceCarRow, (int) (strtotime($utc . ' UTC') * 1000))['car']['number'],
	\RaceWorks\Stream::zoneFor($a, $ceCar, $utc),
];
check($ceAt('2026-12-09 01:00:00') === ['57', 'America/Chicago'], 'event on now: Dec 8 evening in Chicago (Dec 9 UTC) is inside the grace day, for the live page and the stream: ' . json_encode($ceAt('2026-12-09 01:00:00')));
check($ceAt('2026-12-09 07:00:00') === ['500', $ceTeamZone], 'event on now: past midnight in Chicago on Dec 9 it is over (the car\'s own number, the team\'s zone): ' . json_encode($ceAt('2026-12-09 07:00:00')));

// The flag table's golden vectors, through the PHP readers (tests/flags.test.js runs the same file through the JS ones).
$flV = json_decode((string) file_get_contents(__DIR__ . '/fixtures/flag-vectors.json'), true);
foreach ($flV['names'] as $v) {
	check(Flags::kind($v['name']) === $v['kind'] && Flags::isCaution($v['name']) === $v['caution'] && Flags::isNeutral(Flags::kind($v['name'])) === $v['neutral'] && Flags::level($v['name']) === $v['level'] && LapFlags::level($v['name']) === $v['level'],
		'flag vectors: ' . json_encode($v['name']) . ' is ' . json_encode($v['kind']));
}
foreach ($flV['decide'] as $v) {
	$d = Flags::decide($v['official'], $v['ft200'], $v['code35'], $v['officialFresh'], $v['carNo']);
	check([$d['kind'], $d['source']] === [$v['kind'], $v['source']], 'flag precedence: ' . $v['why']);
	check(Live::underCaution($v['official'], $v['ft200'], $v['code35'], $v['officialFresh']) === Flags::isNeutral($v['kind']), 'predicted lap follows the decided flag: ' . $v['why']);
}
$flYield = Flags::levelsYieldingTo('code35');
sort($flYield);
check($flYield === ['green', 'white', 'yellow'], 'the levels an official flag gives up to Code 35 (a local flag with no level is not one)');
foreach ($flV['forCar'] as $v) {
	check(Flags::forCar($v['name'], $v['carNo']) === $v['shown'], 'flag vectors: ' . json_encode($v['name']) . ' for car ' . json_encode($v['carNo']));
}
check(Flags::json() === json_encode(json_decode((string) file_get_contents(RW_ROOT . '/config/flags.json'), true), JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_SLASHES), 'the page\'s inlined flag table is config/flags.json');
check(!str_contains(Flags::json(), '</'), 'the inlined flag table cannot close its script tag');
// The previous lap: official first, else the logger's latest whole lap; predicted lap and delta are null when 0 or absent.
$a->execute('DELETE FROM telemetry_flags WHERE team_id = :team_id');
$lvClear = Live::payload($a, $lvCarRow, $lvNow);
check($lvClear['flag'] === ['official' => 'Green', 'official_kind' => 'green', 'official_fresh' => true, 'local' => null, 'code35' => false, 'track' => null] && $lvClear['lap']['predicted_ms'] === 147750 && $lvClear['lap']['delta_ms'] === -70 && $lvClear['lap']['pred_utc'] === $lvNow - 3000, 'live JSON: under green the logger\'s predicted lap and delta are given');
// An official flag is trusted for LapFlags::GRACE_MS after the bridge's last word, then the FT200's track flag speaks.
$lvPeriod = fn (string $level, int $at) => ['kind' => 'flag', 'scope' => 'track', 'state' => $level, 'label' => ucfirst($level), 'level' => $level, 'code' => 1, 'start_utc' => $at];
(new Telemetry($a))->ingest(['event_device_id' => 'lv-ed', 'items' => [$lvPeriod('yellow', $lvNow - 20000)]]);
$lvQuietAt = $lvNow - 50000 + LapFlags::GRACE_MS;   // the official green was last heard of at lvNow - 50 s (its laps are older)
check(Live::payload($a, $lvCarRow, $lvQuietAt)['flag']['official_fresh'] === true && Live::payload($a, $lvCarRow, $lvQuietAt + 1)['flag']['official_fresh'] === false, 'live JSON: the official flag is fresh for the grace after the bridge\'s last flag or lap, not longer');
$a->insert('timing_flags', ['race' => '7777', 'session_key' => $lvKey, 'flag' => 'Red', 'started_at' => Convert::dt($lvNow - 30000)], false);
$lvRed = Live::payload($a, $lvCarRow, $lvNow + 600000)['flag'];
check($lvRed['official'] === 'Red' && $lvRed['official_fresh'] === true, 'live JSON: a red flag stands until the next flag: no lap or flag arrives while the field is stopped');
(new Telemetry($a))->ingest(['event_device_id' => 'lv-ed', 'items' => [$lvPeriod('green', $lvNow - 10000)]]);
$lvGreenTrack = Live::payload($a, $lvCarRow, $lvNow + 600000)['flag'];
check($lvGreenTrack['official'] === 'Red' && $lvGreenTrack['official_fresh'] === false, 'live JSON: a held red does not outlast the FT200 saying the track is green (the bridge may have died under it)');
$a->execute("DELETE FROM telemetry_flags WHERE team_id = :team_id AND level = 'green'");
$a->execute("UPDATE timing_flags SET flag = 'Green' WHERE team_id = :team_id AND flag = 'Red'");
check(Live::payload($a, $lvCarRow, $lvNow + 600000)['flag']['official_fresh'] === false, 'live JSON: the same silence after a green is not trusted');
$a->execute("DELETE FROM timing_flags WHERE team_id = :team_id AND started_at = :at", ['at' => Convert::dt($lvNow - 30000)]);
check(Live::payload($a, $lvCarRow, $lvNow)['flag']['track'] === 'Yellow', 'live JSON: the FT200\'s track flag is what the page falls back to');
$a->insert('timing_flags', ['race' => '7777', 'session_key' => $lvKey, 'flag' => 'Meatball #12', 'started_at' => Convert::dt($lvNow - 10000)], false);
$lvMb = Live::payload($a, $lvCarRow, $lvNow)['flag'];
check($lvMb['official'] === null && $lvMb['official_kind'] === null, 'live JSON: a meatball naming another car says nothing');
$a->execute("UPDATE timing_flags SET flag = 'Meatball #979' WHERE team_id = :team_id AND flag = 'Meatball #12'");
$lvMb = Live::payload($a, $lvCarRow, $lvNow)['flag'];
check($lvMb['official'] === 'Meatball #979' && $lvMb['official_kind'] === 'meatball', 'live JSON: a meatball naming our car shows');
$a->execute("DELETE FROM timing_flags WHERE team_id = :team_id AND flag LIKE 'Meatball%'");
check(Live::underCaution('Green', 'Yellow', false, false) === true && Live::underCaution('Green', 'Yellow', false, true) === false, 'a green three minutes old no longer hides a yellow track flag');
check(Live::underCaution('Red', null, false) === true && Live::underCaution('Yellow', null, false) === true && Live::underCaution(null, 'Checkered', false) === false, 'the predicted lap is blanked under red as under a caution, not under the finish');
$a->execute('DELETE FROM telemetry_flags WHERE team_id = :team_id');
$a->execute('UPDATE timing_laps SET lap_ms = lap_ms + 1 WHERE team_id = :team_id AND asset_id = :a', ['a' => $lvCar]);
check(Live::payload($a, $lvCarRow, $lvNow)['lap']['last_ms'] === 150101, 'live JSON: the previous lap is official timing\'s when it has one');
// The standings come under a key that is an alias of the session's: the laps are under the session's key; the flags and the bridge's class best under the alias.
$lvSess = (string) $a->value('SELECT session_key FROM timing_standings WHERE team_id = :team_id AND asset_id = :a ORDER BY at_ms DESC LIMIT 1', ['a' => $lvCar]);
$a->execute("INSERT INTO timing_session_aliases (team_id, asset_id, alias_key, session_key, created_at) VALUES (:team_id, :c, :k, 'redmist:600:1', UTC_TIMESTAMP())", ['c' => $lvCar, 'k' => $lvSess]);
$a->execute("UPDATE timing_laps SET session_key = 'redmist:600:1' WHERE team_id = :team_id AND asset_id = :a AND session_key = :k", ['a' => $lvCar, 'k' => $lvSess]);
$lvAlias = Live::payload($a, $lvCarRow, $lvNow);
check($lvAlias['lap']['last_ms'] === 150101 && $lvAlias['lap']['best_ms'] === 141004 && $lvAlias['lap']['class_best_ms'] === 139800 && $lvAlias['flag']['official'] === 'Green',
	'live JSON: standings under an alias still find the session\'s laps, class best and flags');
$a->execute('DELETE FROM timing_laps WHERE team_id = :team_id AND asset_id = :a', ['a' => $lvCar]);
check(Live::payload($a, $lvCarRow, $lvNow)['lap']['last_ms'] === 120000, 'live JSON: without an official lap the previous lap is the logger\'s latest whole one');
$a->execute("UPDATE telemetry_samples SET data_json = REPLACE(REPLACE(data_json, '\"PredTime\":2.4625', '\"PredTime\":0'), '\"LapDelta\":-0.07', '\"LapDelta\":0') WHERE team_id = :team_id");
$lvZero = Live::payload($a, $lvCarRow, $lvNow)['lap'];
check($lvZero['predicted_ms'] === null && $lvZero['delta_ms'] === null && $lvZero['pred_utc'] === null, 'live JSON: a predicted lap or delta of 0 is null');
check(!str_contains(json_encode(Live::payload($a, $lvCarRow, $lvNow)), 'PredTime') && !str_contains($lvJson, 'LapDelta'), 'live JSON: the logger\'s channel names are not in it');

// The overlay look and layout, per car.
check(Live::look($lvCarRow) === 'c' && Live::look(['live_look' => 'b']) === 'b' && Live::look(['live_look' => 'x']) === 'c', 'overlay: the look is C unless the car says B');
check(Live::cleanLayout('c', '') === [null, null] && Live::cleanLayout('c', '{}') === [null, null], 'overlay layout: blank is the look\'s defaults');
check(Live::cleanLayout('c', '{"hud": {"pos": "bl", "scale": 0.8, "x": -10}}') === ['{"hud":{"pos":"bl","scale":0.8,"x":-10}}', null], 'overlay layout: a valid placement is kept');
foreach (['not json', '[1]', '{"tower": {"pos": "middle"}}', '{"nope": {"pos": "tl"}}', '{"hud": {"pos": "middle"}}', '{"hud": {"scale": 5}}', '{"hud": {"x": "10"}}', '{"hud": {"colour": "red"}}', '{"hud": 1}', '{"hud": {"x": 99999}}'] as $bad) {
	check(Live::cleanLayout('c', $bad)[1] !== null, 'overlay layout: refused: ' . $bad);
}
check(Live::cleanLayout('b', '{"tower": {"pos": "br", "y": -20}, "map": {"scale": 1.5}}')[1] === null && Live::cleanLayout('b', '{"hud": {"pos": "bl"}}') === ['{"hud":{"pos":"bl"}}', null], 'overlay layout: either look\'s blocks are kept, so switching looks loses nothing');
$lvForm = function (array $in) use (&$lvErr) {
	return RaceWorks\Resources::get('assets')['prepare']($in + ['kind' => 'car', 'nickname' => 'x', 'live_slug' => null, 'live_youtube_url' => null, 'podium_device' => null], null, null, $lvErr);
};
$lvErr = [];
$lvSaved = $lvForm(['live_look' => 'b', 'live_layout' => '{"map": {"pos": "tl"}}']);
check($lvErr === [] && $lvSaved['live_layout'] === '{"map":{"pos":"tl"}}', 'overlay settings: a good layout saves in its cleaned form');
$lvErr = [];
$lvForm(['live_look' => 'c', 'live_layout' => '{"maps": {"pos": "tl"}}']);
check(isset($lvErr['live_layout']), 'overlay settings: a layout for blocks no look has is an error on the form');

// Stale data is left out.
$lvOld = json_decode(Live::json($lvCarRow, $lvNow + 40000), true);
check($lvOld['telemetry'] === null && $lvOld['map']['car'] === null && $lvOld['position']['overall'] === 11, 'live JSON: a telemetry sample over 30 s old is left out, the standing stays');
$lvLater = json_decode(Live::json($lvCarRow, $lvNow + 4 * 3_600_000), true);
check($lvLater['position']['overall'] === null && $lvLater['lap']['last_ms'] === null && $lvLater['driver'] === null && $lvLater['flag']['official'] === null, 'live JSON: four hours on, the finished session\'s standing, laps, flag and driver are gone');
$lvNobody = json_decode(Live::json($lvB + ['team_name' => 'Team B'], $lvNow), true);
check($lvNobody['position']['overall'] === null && $lvNobody['driver'] === null && $lvNobody['telemetry'] === null && $lvNobody['map']['outline'] === null && $lvNobody['video']['youtube_url'] === null, 'live JSON: a car with no data gives nulls, and shows nothing of another team\'s car');

// Caching: one build a second however many ask.
$lvPrimed = Live::json($lvCarRow, $lvNow);
$a->execute("UPDATE timing_standings SET position_overall = 5 WHERE team_id = :team_id AND session_key = 'rm:7777:3'");
check(Live::json($lvCarRow, $lvNow + 100) === $lvPrimed && json_decode(Live::json($lvCarRow, $lvNow + 900), true)['position']['overall'] === 11, 'live JSON cache: within a second the same answer is served without rebuilding');
$lvFile = Live::$cacheDir . '/live-' . $lvCar . '.json';
check(json_decode(Live::json($lvCarRow, $lvNow + 1100), true)['position']['overall'] === 5, 'live JSON cache: a second later it is rebuilt');
$lvCache = (new LiveController())->json(new Request('GET', '/api/live/979.json'), '979');
check($lvCache->status === 200 && ($lvCache->headers['Cache-Control'] ?? '') === 'public, max-age=1' && str_contains($lvCache->headers['Content-Type'], 'application/json') && ($lvCache->headers['Access-Control-Allow-Origin'] ?? '') === '*', 'live JSON: served with a one-second cache header');
check(json_decode($lvCache->body, true)['v'] === 1 && json_decode((new LiveController())->json(new Request('GET', '/x'), $lvToken)->body, true)['car']['number'] === '979', 'live JSON: reachable by name and by token');

// Our car's speed round the lap, from its clean laps (the maps' dots run on it between fixes).
$spPlan = $a->find('strategy_plans', $lvPlan);
$sp = SpeedProfile::forPlan($a, $spPlan, $lvNow);
check(is_array($sp) && count($sp) === SpeedProfile::BUCKETS && min($sp) === 50.3 && max($sp) === 50.3, 'speed profile: the two clean laps at 112.44 mph give 50.3 m/s all round (the partial lap is left out)');
check(is_file(SpeedProfile::$cacheDir . '/speed-profile-' . $lvTrack . '--' . $lvCar . '.json'), 'speed profile: kept per track, layout (none here) and car');
// Another layout at the same track (a shorter course, a year on): our laps there aren't the full course's.
$spShort = $a->insert('track_layouts', ['track_id' => $lvTrack, 'name' => 'Short', 'length_km' => 2.0, 'is_default' => 0]);
$spDay = gmdate('Y-m-d', intdiv($lvNow, 1000) + 365 * 86400);
$spEvent2 = $a->insert('events', ['name' => 'Short course', 'start_date' => $spDay, 'end_date' => $spDay, 'track_id' => $lvTrack, 'layout_id' => $spShort]);
$spEntry2 = $a->insert('event_entries', ['event_id' => $spEvent2, 'asset_id' => $lvCar, 'race_number' => '979']);
$spPlan2 = $a->find('strategy_plans', $a->insert('strategy_plans', ['event_id' => $spEvent2, 'entry_id' => $spEntry2, 'name' => 'Short sheet', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]));
check(SpeedProfile::forPlan($a, $spPlan2, $lvNow) === null && SpeedProfile::forPlan($a, $spPlan, $lvNow + 1000) === $sp, 'speed profile: laps on another layout of the track are not used (the layout\'s own key, so the full course\'s is kept)');
$spRes = (new RaceWorks\Controllers\TrackMapController())->speedProfile(new Request('GET', '/x'), $lvPlan);
check($spRes->status === 200 && json_decode($spRes->body, true)['speeds'] === $sp, 'speed profile: served as speed-profile.json');
// A lap out along a 2700 m straight and back 30 m north of it, slow (20 m/s) from 900 to 1800 m out, else 50 m/s;
// one with no speed channel takes it from the fixes.
$spK = 111320 * cos(deg2rad(30.0));
$spLine = [];
for ($i = 0; $i <= 90; $i++) {
	$spLine[] = [30.0, -97.0 + 30 * $i / $spK];
}
for ($i = 90; $i >= 1; $i--) {
	$spLine[] = [30.0 + 30 / 111320, -97.0 + 30 * $i / $spK];
}
$spAt = fn (float $m) => $m <= 2700 ? [30.0, -97.0 + $m / $spK] : ($m <= 2730 ? [30.0 + ($m - 2700) / 111320, -97.0 + 2700 / $spK] : [30.0 + 30 / 111320, -97.0 + max(0.0, 5430 - $m) / $spK]);
$spLap = function (bool $withSpeed) use ($spAt) {
	$fixes = [];
	for ($m = 0.0, $ms = 0; $m < 5430; $ms += 1000) {
		$v = $m >= 900 && $m < 1800 ? 20.0 : 50.0;
		$fixes[] = [...$spAt($m), $ms, $withSpeed ? $v : null];
		$m += $v;
	}
	return $fixes;
};
$spA = SpeedProfile::fromLaps([$spLap(true)], $spLine);
check(abs($spA[10] - 50) < 0.01 && abs($spA[50] - 20) < 0.01 && abs($spA[150] - 50) < 0.01, 'speed profile: placed on the outline by distance round the lap: fast, slow where the car was slow, fast');
$spB = SpeedProfile::fromLaps([$spLap(false)], $spLine);
check(abs($spB[10] - 50) < 0.5 && abs($spB[50] - 20) < 0.5, 'speed profile: with no speed channel, the speed comes from the fixes');
$spC = SpeedProfile::fromLaps([$spLap(true), array_map(fn ($f) => [$f[0], $f[1], $f[2], $f[3] + 10], $spLap(true))], $spLine);
check(abs($spC[50] - 25) < 0.01, 'speed profile: laps are averaged');
check(SpeedProfile::fromLaps([], $spLine) === null && SpeedProfile::fromLaps([array_slice($spLap(true), 0, 10)], $spLine) === null && SpeedProfile::fromLaps([$spLap(true)], []) === null, 'speed profile: no lap, too few fixes, or no outline gives none');
check(SpeedProfile::fromLaps([array_values(array_filter($spLap(true), fn ($f, $i) => $i % 3 === 0, ARRAY_FILTER_USE_BOTH))], $spLine) === null, 'speed profile: fixes over 60 m apart on average (they would miss the corners) give none, and the maps use the outline\'s corners');

// The outline is kept per track: built once, then read.
check(count(json_decode((string) $a->value('SELECT outline_json FROM track_outlines WHERE team_id = :team_id AND track_id = :t', ['t' => $lvTrack]), true)) === count($lv['map']['outline']), 'outline: kept per track');
$a->execute('DELETE FROM telemetry_laps WHERE team_id = :team_id');
check(TrackOutline::forTrack($a, $lvTrack, $lvNow)[0] === $lv['map']['outline'][0], 'outline: once built it needs no lap');
check(SpeedProfile::forPlan($a, $spPlan, $lvNow + 1000) === $sp && SpeedProfile::forPlan($a, $spPlan, $lvNow + (SpeedProfile::KEEP_S + 1) * 1000) === null, 'speed profile: kept for ten minutes, then rebuilt (no laps now: none)');
$lvTrack2 = $a->insert('tracks', ['name' => 'No laps here', 'timezone' => 'UTC']);
check(TrackOutline::forTrack($a, $lvTrack2, $lvNow) === null && $a->value('SELECT outline_json FROM track_outlines WHERE team_id = :team_id AND track_id = :t', ['t' => $lvTrack2]) === null, 'outline: no clean lap gives null, and the try is recorded');
$lvBig = [];
for ($i = 0; $i < 2000; $i++) {
	$lvBig[] = [30 + 0.01 * sin($i / 40), -97 + 0.01 * cos($i / 40)];
}
$lvSimple = TrackOutline::simplify($lvBig, 400);
check(count($lvSimple) <= 400 && count($lvSimple) > 50 && $lvSimple[0] === [round($lvBig[0][0], 5), round($lvBig[0][1], 5)] && count(TrackOutline::simplify(array_slice($lvBig, 0, 100), 400)) === 100, 'outline: simplified to at most 400 points, keeping the lap\'s start; a short lap is kept whole');

// The run sheet's track map: the outline and our car's GPS (TrackMap); other cars are placed in the browser.
$tmPlan = $a->find('strategy_plans', $lvPlan);
$tm = TrackMap::forPlan($a, $tmPlan, $lvNow);
check($tm['track'] === 'Circuit of the Test' && $tm['outline_source'] === 'telemetry' && $tm['outline'] === TrackOutline::forTrack($a, $lvTrack, $lvNow) && $tm['empty'] === null, 'track map: a track with no bundled outline uses the one kept from our telemetry');
check(abs($tm['car']['lat'] - $lvPoint(7, 120)[0]) < 1e-5 && abs($tm['car']['lon'] - $lvPoint(7, 120)[1]) < 1e-5 && $tm['car']['utc'] === $lvNow - 3000 && $tm['car']['speed_mps'] === 50.3 && $tm['now_ms'] === $lvNow, 'track map: our car\'s newest GPS fix, when, and its speed in m/s (112.44 mph)');
check(array_key_exists('predicted_ms', $tm['car']) && $tm['car']['predicted_ms'] === null && $tm['car']['delta_ms'] === null, 'track map: a car with no predicted lap (PredTime 0) reports none');
$a->execute("UPDATE telemetry_samples SET data_json = REPLACE(REPLACE(data_json, '\"PredTime\":0', '\"PredTime\":2.4625'), '\"LapDelta\":0', '\"LapDelta\":-0.07') WHERE team_id = :team_id");
$tmP = TrackMap::forPlan($a, $tmPlan, $lvNow);
check($tmP['car']['predicted_ms'] === 147750 && $tmP['car']['delta_ms'] === -70, 'track map: the car\'s predicted lap (PredTime minutes) and delta (LapDelta seconds) ride with its fix, for the lap clock\'s colour');
// A second fix a second earlier, with its PredTime, so the newest one is the sample without.
$a->execute('INSERT INTO telemetry_samples (session_id, at, team_id, data_json) SELECT session_id, at - INTERVAL 1 SECOND, team_id, data_json FROM telemetry_samples WHERE team_id = :team_id AND at = :at', ['at' => Convert::dt($tm['car']['utc'])]);
$a->execute("UPDATE telemetry_samples SET data_json = REPLACE(data_json, '\"PredTime\":2.4625', '\"PredTime\":null') WHERE team_id = :team_id AND at = :at", ['at' => Convert::dt($tm['car']['utc'])]);
$tmQ = TrackMap::forPlan($a, $tmPlan, $lvNow);
check($tmQ['car']['predicted_ms'] === 147750 && $tmQ['car']['predicted_utc'] < $tmQ['car']['utc'], 'track map: a newest sample without PredTime still reports the prediction of the sample before it, with that sample\'s time');
check(TrackMap::forPlan($a, $tmPlan, $lvNow + Live::SAMPLE_FRESH_MS + 5000)['car'] === null, 'track map: a fix older than the freshness window is not shown as where the car is');
$tmH = TrackMap::fixHistory($a, $tmPlan, $lvNow);
check(count($tmH) > 3 && $tmH === array_values($tmH) && $tmH[0][0] < $tmH[count($tmH) - 1][0] && $tmH[count($tmH) - 1][0] === $tm['car']['utc'] && count($tmH[0]) === 3, 'track map: the stored fixes come oldest first as [utc, lat, lon], ending at the car\'s newest');
check(TrackMap::fixHistory($a, $tmPlan, $lvNow + TrackMap::HISTORY_MS + 3600_000) === [], 'track map: fixes older than the history window are not returned');
check(TrackMap::slug(' Circuit of the Americas ') === 'circuit-of-the-americas' && TrackMap::bundledByName(['', 'COTA']) !== null && TrackMap::bundledByName(['Circuit of the Americas']) !== null && TrackMap::bundledByName(['Road Atlanta', '']) === null, 'track map: bundled outlines are found by the track\'s name or short name');
$tmCota = TrackMap::bundledByName(['COTA']);
check(count($tmCota) >= TrackOutline::MIN_POINTS && count($tmCota) <= TrackOutline::MAX_POINTS && abs($tmCota[0][0] - 30.1319) < 0.0005 && abs($tmCota[0][1] + 97.6399) < 0.0005, 'track map: the bundled COTA outline starts on the start/finish line');
check(TrackMap::bundledNear(30.1330, -97.6410) === $tmCota && TrackMap::bundledNear(34.1460, -83.8140) === null, 'track map: a bundled outline is also found by our car being on it');
$a->update('tracks', $lvTrack, ['short_name' => 'COTA']);
$tmB = TrackMap::forPlan($a, $tmPlan, $lvNow);
check($tmB['outline_source'] === 'bundled' && $tmB['outline'] === $tmCota, 'track map: a bundled outline (a whole GPS lap with no gaps) comes before one from telemetry');
$a->update('tracks', $lvTrack, ['short_name' => 'COTT']);
$tmEvent2 = $a->insert('events', ['name' => 'No outline', 'start_date' => $lvToday, 'end_date' => $lvToday, 'track_id' => $lvTrack2]);
$tmPlan2 = $a->insert('strategy_plans', ['event_id' => $tmEvent2, 'name' => 'No outline', 'race_length_ms' => 3600000, 'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
$tmNone = TrackMap::forPlan($a, $a->find('strategy_plans', $tmPlan2), $lvNow);
check($tmNone['outline'] === null && $tmNone['car'] === null && str_contains((string) $tmNone['empty'], 'No laps here'), 'track map: no outline and no car says why the map is empty');
$tmEvent3 = $a->insert('events', ['name' => 'No track', 'start_date' => $lvToday, 'end_date' => $lvToday]);
$tmPlan3 = $a->insert('strategy_plans', ['event_id' => $tmEvent3, 'entry_id' => null, 'name' => 'No track', 'race_length_ms' => 3600000, 'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
check(str_contains((string) TrackMap::forPlan($a, $a->find('strategy_plans', $tmPlan3), $lvNow)['empty'], 'event\'s track'), 'track map: an event with no track says to set one');
check(TrackMap::forPlan($b, $tmPlan, $lvNow)['car'] === null, 'track map: another team sees none of our car\'s GPS');
$tmPanel = partial('strategy/_track_map', ['plan' => $tmPlan, 'car' => '979']);
check(str_contains($tmPanel, 'data-url="/strategy/' . $lvPlan . '/map.json"') && str_contains($tmPanel, '<details class="track-map"') && str_contains($tmPanel, '/strategy/' . $lvPlan . '/map"') && !str_contains($tmPanel, '<script') && !str_contains($tmPanel, '<link'), 'track map: the run sheet\'s panel, collapsible, with its data URL and pop-out link, and no script or stylesheet tags of its own');
check(preg_match('#<div class="rw-help-src" hidden data-help="track-map-key"><div class="rw-help-body">(?:(?!</div></div>).)*<(?:p|ul) class="tm-notes#s', $tmPanel) === 1, 'track map: its explanation sits inside its help block, not above it');

// Revoking, replacing, and the pages.
$lvManage = fn (string $action) => (new LiveController())->manage(new Request('POST', '/garage/x/live', [], ['action' => $action]), $lvCar);
$lvOverlay = fn (string $key) => (new LiveController())->overlay(new Request('GET', '/x'), $key);
check(str_contains($lvOverlay($lvToken)->body, 'id="hud"') && str_contains($lvOverlay($lvToken)->body, '/api/live/' . $lvToken . '.json') && str_contains((new LiveController())->page(new Request('GET', '/x'), '979')->body, 'youtube.com/embed/8aOSqT4Tcws'), 'pages: the overlay and the live page render for a live link');
check(throws(fn () => $lvOverlay('979')), 'pages: the overlay does not open by the friendly name');
$a->update('assets', $lvCar, ['live_look' => 'b', 'live_layout' => '{"tower":{"pos":"bl"}}']);
$lvB1 = $lvOverlay($lvToken)->body;
check(str_contains($lvB1, 'id="tower"') && !str_contains($lvB1, 'id="hud"') && str_contains($lvB1, '"layout":{"tower":{"pos":"bl"}}'), 'pages: the overlay renders the car\'s look and hands its saved layout to the page');
$a->update('assets', $lvCar, ['live_look' => null, 'live_layout' => null]);
check(str_contains($lvOverlay($lvToken)->body, '"layout":{}'), 'pages: no saved layout is an empty object');
$lvPage = (new LiveController())->page(new Request('GET', '/x'), '979')->body;
check(!preg_match('/rwt_|LIVEKEY|61\.5|SECRETNOTE/', $lvPage) && !str_contains($lvPage, $lvToken), 'pages: the live page by name carries no token or private value');
Auth::useTeamForDisplay(db()->one('SELECT * FROM teams WHERE id = :id', ['id' => $teamA]));
Live::rotate($a, $lvCar);
$lvToken2 = $a->value('SELECT live_token FROM assets WHERE team_id = :team_id AND id = :id', ['id' => $lvCar]);
check($lvToken2 !== $lvToken && Live::resolve(db(), $lvToken) === null && Live::resolve(db(), $lvToken2)['id'] === $lvCar && Live::resolve(db(), '979')['id'] === $lvCar && !is_file($lvFile), 'revoke: a new overlay link stops the old token (and its cached copy) and keeps the name');
check(throws(fn () => $lvOverlay($lvToken)) && (new LiveController())->json(new Request('GET', '/x'), $lvToken)->status === 404, 'revoke: the old token\'s overlay and JSON are gone');
$lvTurnOff = $lvManage('revoke');
check($lvTurnOff->status === 303 && $a->value('SELECT live_token FROM assets WHERE team_id = :team_id AND id = :id', ['id' => $lvCar]) === null, 'revoke: turning it off clears the token');
check(Live::resolve(db(), '979') === null && Live::resolve(db(), $lvToken2) === null && (new LiveController())->json(new Request('GET', '/x'), '979')->status === 404 && throws(fn () => (new LiveController())->page(new Request('GET', '/x'), '979')), 'revoke: the live page, the name, the overlay and the JSON all stop at once');
check(Live::resolve(db(), (string) $lvB['live_token'])['id'] === $lvCarB, 'revoke: another team\'s link is untouched');
$lvManage('enable');
check(Live::resolve(db(), '979')['id'] === $lvCar && $a->value('SELECT live_token FROM assets WHERE team_id = :team_id AND id = :id', ['id' => $lvCar]) !== $lvToken2, 'revoke: turning it back on makes a different token');

// The stream's address.
check(Live::embedUrl('https://www.youtube.com/watch?v=8aOSqT4Tcws&t=5') === 'https://www.youtube.com/embed/8aOSqT4Tcws?autoplay=1&mute=1'
	&& Live::embedUrl('https://youtu.be/8aOSqT4Tcws') === 'https://www.youtube.com/embed/8aOSqT4Tcws?autoplay=1&mute=1'
	&& Live::embedUrl('https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv') === 'https://www.youtube.com/embed/live_stream?channel=UCabcdefghijklmnopqrstuv&autoplay=1&mute=1'
	&& Live::embedUrl('https://evil.example/watch?v=8aOSqT4Tcws') === null && Live::embedUrl('javascript:alert(1)') === null && Live::embedUrl('') === null && Live::embedUrl(null) === null, 'stream: YouTube links become embed addresses; anything else gives none');
$lv979 = Live::channels(array_map(fn ($n) => ['name' => $n], ['Battery', 'ecu_RPM', 'psm_speed', 'psm_wheelsp', 'Latitude', 'Longitude', 'Speed', 'PredTime', 'LapDelta', 'ecu_toil']));
check($lv979['lat'] === 'Latitude' && $lv979['lon'] === 'Longitude' && $lv979['speed'] === 'Speed' && $lv979['rpm'] === 'ecu_RPM' && $lv979['pred'] === 'PredTime' && $lv979['delta'] === 'LapDelta', 'channels: the 979\'s names (GPS Speed over psm_speed, ecu_RPM) are matched');
$lvRun = (array) Live::channels([['name' => 'GPS_Latitude'], ['name' => 'Lng'], ['name' => 'Speed', 'units' => 'km/h'], ['name' => 'EngineRPM']]);
check($lvRun['lat'] === 'GPS_Latitude' && $lvRun['lon'] === 'Lng' && $lvRun['rpm'] === 'EngineRPM' && abs($lvRun['speed_to_mph'] - 0.621371) < 1e-6, 'channels: the logger\'s names and the speed unit are found from the stored channels');
@array_map('unlink', glob(Live::$cacheDir . '/*') ?: []);
@rmdir(Live::$cacheDir);
// ── Refuelled now / Undo last refuel ─────────────────────────────────────────

$fcNow = (int) floor(microtime(true) * 1000);
$fcCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Cmd car', 'base_km' => 0, 'podium_device' => 'CMDKEY', 'default_number' => '66']);
$fcPlain = $a->insert('assets', ['kind' => 'car', 'nickname' => 'No device cmd', 'base_km' => 0]);
$fcId = FuelCommands::create($a, $fcCar, 'refuel', $editor);
$fcList = fn (Scope $s) => array_column((new Bridge($s))->follow()['cars'], 'commands', 'asset_id');
$fcCmds = $fcList($a)[$fcCar] ?? null;
check(is_array($fcCmds) && count($fcCmds) === 1 && $fcCmds[0]['id'] === $fcId && $fcCmds[0]['kind'] === 'refuel' && abs($fcCmds[0]['created_utc'] - $fcNow) < 60000,
	'commands: a pressed button is offered to the bridge with the car, id, kind and when it was pressed');
check($fcList($b) === array_column((new Bridge($b))->follow()['cars'], 'commands', 'asset_id') && !str_contains(json_encode((new Bridge($b))->follow()), $fcId), 'commands: another team never sees them');
check(FuelCommands::create($a, $fcCar, 'refuel', $editor) === $fcId && (int) $a->value('SELECT COUNT(*) FROM fuel_commands WHERE team_id = :team_id AND asset_id = :c', ['c' => $fcCar]) === 1,
	'commands: pressing the same button again while one is pending is the same command');
$fcUndo = FuelCommands::create($a, $fcCar, 'undo', $editor);
check($fcUndo !== $fcId && count($fcList($a)[$fcCar]) === 2, 'commands: a refuel and an undo are two commands');
$fcThrows = function (callable $f) { try { $f(); } catch (\InvalidArgumentException) { return true; } return false; };
check($fcThrows(fn () => FuelCommands::create($a, $fcPlain, 'refuel', $editor)) && $fcThrows(fn () => FuelCommands::create($a, $fcCar, 'explode', $editor)) && $fcThrows(fn () => FuelCommands::create($b, $fcCar, 'refuel', null)),
	'commands: a car with no Podium device, an unknown kind, or another team\'s car is refused');
(new Bridge($a))->report($bgReport(['commands' => [['id' => $fcId, 'status' => 'applied', 'message' => 'refuel counted, used restarted', 'applied_utc' => $fcNow]]]));
$fcRow = $a->find('fuel_commands', $fcId);
check($fcRow['status'] === 'applied' && $fcRow['message'] === 'refuel counted, used restarted' && $fcRow['applied_at'] !== null && $fcRow['created_by'] === $editor, 'commands: the bridge\'s ack marks it applied with its message');
check(array_column($fcList($a)[$fcCar], 'id') === [$fcUndo], 'commands: an acked command is no longer offered');
(new Bridge($b))->report($bgReport(['commands' => [['id' => $fcUndo, 'status' => 'applied', 'message' => 'not ours']]]));
check($a->find('fuel_commands', $fcUndo)['status'] === 'pending', 'commands: another team\'s report can\'t ack ours');
(new Bridge($a))->report($bgReport(['commands' => [['id' => $fcId, 'status' => 'failed', 'message' => 'a repeat'], ['id' => $fcUndo, 'status' => 'bogus', 'message' => 'x']]]));
check($a->find('fuel_commands', $fcId)['status'] === 'applied' && $a->find('fuel_commands', $fcUndo)['status'] === 'pending', 'commands: a repeated ack changes nothing, and an unknown status is ignored');
(new Bridge($a))->report($bgReport(['commands' => [['id' => $fcUndo, 'status' => 'failed', 'message' => 'no refuel to undo']]]));
check($a->find('fuel_commands', $fcUndo)['status'] === 'failed' && $a->find('fuel_commands', $fcUndo)['message'] === 'no refuel to undo', 'commands: a failed ack is kept with its reason');
$fcOld = FuelCommands::create($a, $fcCar, 'undo', $editor);
$a->execute('UPDATE fuel_commands SET created_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 2 HOUR) WHERE team_id = :team_id AND id = :id', ['id' => $fcOld]);
check(!isset($fcList($a)[$fcCar][0]) && $a->find('fuel_commands', $fcOld)['status'] === 'failed' && str_contains($a->find('fuel_commands', $fcOld)['message'], 'Expired, press again'),
	'commands: one the bridge never picked up fails after an hour instead of waiting forever');

// What the sheet shows about them.
$fcEntry = $a->insert('event_entries', ['event_id' => $event, 'asset_id' => $fcCar]);
$fcPlan = $a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $fcEntry, 'name' => 'Race cmd', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($t0)]);
$fcStatus = $statusA->statusForPlan($a->find('strategy_plans', $fcPlan))['fuel_commands'];
check(count($fcStatus) === 3 && $fcStatus[0]['kind'] === 'undo' && in_array('applied', array_column($fcStatus, 'status'), true) && isset($fcStatus[0]['message']), 'commands: the sheet\'s telemetry status lists the latest ones with their state');

// A press resent with its client id (the browser timed out, the server had stored it) is the same command, whatever its status.
$ciCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Client id car', 'base_km' => 0, 'podium_device' => 'CIKEY']);
$ciCount = fn () => (int) $a->value('SELECT COUNT(*) FROM fuel_commands WHERE team_id = :team_id AND asset_id = :c', ['c' => $ciCar]);
$ciPress = Uuid::v7();
$ciUndo = FuelCommands::create($a, $ciCar, 'undo', $editor, $ciPress);
(new Bridge($a))->report($bgReport(['commands' => [['id' => $ciUndo, 'status' => 'applied', 'message' => 'undone']]]));
check($a->find('fuel_commands', $ciUndo)['status'] === 'applied' && $a->find('fuel_commands', $ciUndo)['client_id'] === $ciPress, 'commands: the press\'s client id is stored');
check(FuelCommands::create($a, $ciCar, 'undo', $editor, $ciPress) === $ciUndo && FuelCommands::create($a, $ciCar, 'undo', $editor, strtoupper($ciPress)) === $ciUndo && $ciCount() === 1,
	'commands: the same client id again, after the first was applied, is that command, not a second undo');
$ciNext = FuelCommands::create($a, $ciCar, 'undo', $editor, Uuid::v7());
check($ciNext !== $ciUndo && $ciCount() === 2, 'commands: a new press (a new client id) after the first was applied is a second command');
check(FuelCommands::create($a, $ciCar, 'undo', $editor, 'not-a-uuid') === $ciNext && $ciCount() === 2, 'commands: a malformed client id is ignored (a pending same-kind command still absorbs it)');
check($fcThrows(fn () => FuelCommands::create($b, $ciCar, 'undo', null, $ciPress)), 'commands: another team can\'t reach a command by its client id');

// Undo: the stop the undone refuel ticked is unticked and Dash used restored.
$undoStats = fn (array $used, array $trust, array $refuels, ?array $undone) => array_filter([
	'calc_fuel_used_l' => ['min' => min($used), 'max' => max($used), 'avg' => 1, 'first' => $used[0], 'last' => $used[count($used) - 1], 'n' => 1000],
	'calc_fuel_trusted' => ['min' => min($trust), 'max' => max($trust), 'avg' => 1, 'first' => $trust[0], 'last' => $trust[count($trust) - 1], 'n' => 1000],
	'calc_fuel_refuels' => ['min' => $refuels[0], 'max' => $refuels[1], 'avg' => $refuels[1], 'first' => $refuels[0], 'last' => $refuels[1], 'n' => 1000],
	'calc_fuel_undone' => $undone === null ? null : ['min' => $undone[0], 'max' => $undone[1], 'avg' => $undone[1], 'first' => $undone[0], 'last' => $undone[1], 'n' => 1000]]);
$undoCar = function (string $n, string $dev, int $offset, string $bridge = 'A') use ($a, $event, $t0, $tA, $lapItem, $undoStats) {
	$car = $a->insert('assets', ['kind' => 'car', 'nickname' => $n, 'base_km' => 0, 'podium_device' => $dev, 'podium_fuel_used_channel' => 'calc_fuel_used_l']);
	$entry = $a->insert('event_entries', ['event_id' => $event, 'asset_id' => $car]);
	$plan = $a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $entry, 'name' => 'Race ' . $n, 'race_length_ms' => 3600000,
		'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($t0)]);
	$tA->ingest(['bridge_id' => $bridge, 'event_device_id' => 'ed-' . $dev, 'items' => [['kind' => 'session', 'device' => ['id' => $dev]]]]);
	$send = fn (int $lap, array $used, array $trust, array $refuels, ?array $undone, int $skipped = 0, bool $partial = false, string $by = null, string $ed = null, int $shift = 0) => $tA->ingest(['bridge_id' => $by ?? $bridge, 'event_device_id' => $ed ?? 'ed-' . $dev, 'items' => [
		$lapItem($lap, $t0 + $offset + $shift + $lap * 101000, ['laps_skipped' => $skipped, 'partial' => $partial, 'stats' => $undoStats($used, $trust, $refuels, $undone)])]]);
	$rows = fn () => array_map(fn ($r) => [$r['dash_fuel_used_l'] === null ? null : round((float) $r['dash_fuel_used_l'], 2), (int) $r['is_pit'], (int) $r['telemetry_pit'], $r['notes']],
		$a->all('SELECT dash_fuel_used_l, is_pit, telemetry_pit, notes FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $plan]));
	return [$plan, $send, $rows];
};
[$u1, $send1, $rows1] = $undoCar('990', 'undo-dev-1', 3_000_000);
$send1(1, [0, 2.6], [1, 1], [0, 0], [0, 0]);
$send1(2, [2.6, 3.0, 0.0, 1.0], [1, 1], [0, 1], [0, 0]);
$send1(3, [1.0, 3.6], [1, 1], [1, 1], [0, 0]);
check($rows1() === [[2.6, 0, 0, null], [3.0, 1, 1, 'refuel detected'], [3.6, 0, 0, null]], 'undo: the refuel lap is first ticked as a stop, as before');
$send1(4, [3.6, 9.2], [1, 1], [1, 1], [0, 1]);
check($rows1() === [[2.6, 0, 0, null], [4.0, 0, 0, null], [6.6, 0, 0, null], [9.2, 0, 0, null]],
	'undo: the stop the undone refuel ticked is unticked, and Dash used of the laps since is refilled from the restored count');
check(array_map(fn ($v) => (float) $v, $a->column('SELECT telemetry_fuel_used_l FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $u1])) === [2.6, 4.0, 6.6, 9.2],
	'undo: the kept counter is the restored count too');
check($a->one('SELECT telemetry_fuel_before_l, telemetry_fuel_after_l FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq = 2', ['p' => $u1]) === ['telemetry_fuel_before_l' => null, 'telemetry_fuel_after_l' => null], 'undo: the unticked stop forgets its before/after readings');
$send1(5, [9.2, 11.8], [1, 1], [1, 1], [1, 1]);
check($rows1()[4] === [11.8, 0, 0, null], 'undo: later laps carry on from the restored count with no further change');
$send1(6, [11.8, 12.3, 0.0, 0.6], [1, 1], [1, 2], [1, 1]);
check($rows1()[5] === [12.3, 1, 1, 'refuel detected'], 'undo: a real refuel afterwards is a stop again');

// A stop a person ticked is never undone for them.
[$u2, $send2, $rows2] = $undoCar('991', 'undo-dev-2', 4_000_000);
$send2(1, [0, 2.6], [1, 1], [0, 0], [0, 0]);
$send2(2, [2.6, 3.0, 0.0, 1.0], [1, 1], [0, 1], [0, 0]);
$a->execute('UPDATE strategy_laps SET telemetry_pit_crew = 1 WHERE team_id = :team_id AND plan_id = :p AND seq = 2', ['p' => $u2]);
$send2(3, [1.0, 3.6], [1, 1], [1, 1], [0, 0]);
$send2(4, [3.6, 9.2], [1, 1], [1, 1], [0, 1]);
check($rows2()[1][1] === 1, 'undo: a stop the crew ticked or unticked themselves stays as they left it');

// A refuel the sheet never ticked (during missed laps) is not matched to an earlier stop.
[$u3, $send3, $rows3] = $undoCar('992', 'undo-dev-3', 5_000_000);
$send3(1, [0, 2.6], [1, 1], [0, 0], [0, 0]);
$send3(2, [2.6, 3.0, 0.0, 1.0], [1, 1], [0, 1], [0, 0]);
$send3(5, [1.0, 7.0, 0.0, 0.5], [1, 1], [1, 2], [0, 0], 2);
$send3(6, [0.5, 3.1], [1, 1], [2, 2], [0, 1]);
check($rows3()[1][1] === 1 && $rows3()[1][2] === 1, 'undo: undoing a refuel that has no stop on the sheet leaves the earlier stop alone');

// A refuel and its undo in one lap: no stop at all.
[$u4, $send4, $rows4] = $undoCar('993', 'undo-dev-4', 6_000_000);
$send4(1, [0, 2.6], [1, 1], [0, 0], [0, 0]);
$send4(2, [2.6, 3.0, 0.0, 1.0, 4.5], [1, 1], [0, 1], [0, 1]);
check($rows4() === [[2.6, 0, 0, null], [4.5, 0, 0, null]], 'undo: a refuel undone within its lap leaves no stop and Dash used from the restored count');

// The count before the refuel was not trusted: after the undo Dash used waits for a trusted count.
[$u5, $send5, $rows5] = $undoCar('994', 'undo-dev-5', 7_000_000);
$send5(1, [0, 2.6], [0, 0], [0, 0], [0, 0]);
$send5(2, [2.6, 9.0, 0.0, 1.1], [0, 1], [0, 1], [0, 0]);
$send5(3, [1.1, 3.7], [1, 1], [1, 1], [0, 0]);
$send5(4, [3.7, 9.0], [0, 0], [1, 1], [0, 1]);
check($rows5() === [[null, 0, 0, null], [null, 0, 0, null], [null, 0, 0, null], [null, 0, 0, null]], 'undo: with no trusted reading from before the fill, the readings counted from it are cleared rather than left wrong');


// P1: a refuel or undo that lands in a partial lap reaches the next full lap.
[$u6, $send6, $rows6] = $undoCar('995', 'undo-dev-6', 8_000_000);
$send6(1, [0, 2.6], [1, 1], [0, 0], [0, 0]);
$send6(2, [2.6, 3.0, 0.0, 1.0], [1, 1], [0, 1], [0, 0], 0, true);
$send6(3, [1.0, 3.6], [1, 1], [1, 1], [0, 0]);
check($rows6() === [[2.6, 0, 0, null], [3.6, 1, 1, 'refuel detected']] || $rows6()[1][1] === 1, 'partial: a refuel in a partial lap ticks the stop on the next full lap (' . json_encode($rows6()) . ')');
check((float) $a->value('SELECT telemetry_fuel_before_l FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND telemetry_pit = 1', ['p' => $u6]) === 3.0, 'partial: the reading before the fill comes from the partial lap');
[$u7, $send7, $rows7] = $undoCar('996', 'undo-dev-7', 9_000_000);
$send7(1, [0, 2.6], [1, 1], [0, 0], [0, 0]);
$send7(2, [2.6, 3.0, 0.0, 1.0], [1, 1], [0, 1], [0, 0]);
$send7(3, [1.0, 7.0], [1, 1], [1, 1], [0, 1], 0, true);
$send7(4, [7.0, 9.6], [1, 1], [1, 1], [1, 1]);
check($rows7()[1][1] === 0 && $rows7()[1][2] === 0, 'partial: an undo in a partial lap unticks the stop on the next full lap');

// N4: the lap before the channel existed counts as zero undone.
[$u8, $send8, $rows8] = $undoCar('997', 'undo-dev-8', 10_000_000);
$send8(1, [0, 2.6], [1, 1], [0, 0], null);
$send8(2, [2.6, 3.0, 0.0, 1.0], [1, 1], [0, 1], null);
$send8(3, [1.0, 7.0], [1, 1], [1, 1], [0, 1]);
check($rows8()[1][1] === 0, 'undo: the first lap carrying calc_fuel_undone is compared with zero when the lap before had none');

// I5: another bridge's counter never unticks this bridge's stop.
[$u9, $send9, $rows9] = $undoCar('998', 'undo-dev-9', 11_000_000);
$send9(1, [0, 2.6], [1, 1], [0, 0], [0, 0]);
$send9(2, [2.6, 3.0, 0.0, 1.0], [1, 1], [0, 1], [0, 0]);
$send9(3, [1.0, 3.6], [1, 1], [1, 1], [0, 0]);
$tA->ingest(['bridge_id' => 'B', 'event_device_id' => 'ed-undo-dev-9-b', 'items' => [['kind' => 'session', 'device' => ['id' => 'undo-dev-9']]]]);
$send9(4, [0.0, 0.5], [1, 1], [1, 1], [0, 1], 0, false, 'B', 'ed-undo-dev-9-b');
check($rows9()[1][1] === 1 && $rows9()[1][2] === 1 && $rows9()[2][0] === 3.6, 'undo: an undo counted by another bridge does not untick this bridge\'s stop or rewrite its Dash used');

// I4: commands go to the car's fuel bridge only.
$cbCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Two laptops', 'base_km' => 0, 'podium_device' => 'cb-dev', 'podium_fuel_used_channel' => 'calc_fuel_used_l']);
$cbOffered = fn (?string $as) => array_column(array_column((new Bridge($a))->follow(null, $as)['cars'], 'commands', 'asset_id')[$cbCar] ?? [], 'id');
$cbCmd = FuelCommands::create($a, $cbCar, 'refuel', $editor);
check($cbOffered('A') === [$cbCmd] && $cbOffered('B') === [$cbCmd], 'commands: a car no bridge has sent for yet offers them to any bridge');
$tA->ingest(['bridge_id' => 'A', 'event_device_id' => 'ed-cb', 'items' => [['kind' => 'session', 'device' => ['id' => 'cb-dev']], $lapItem(1, $t0 + 12_000_000)]]);
$tA->ingest(['bridge_id' => 'B', 'event_device_id' => 'ed-cb', 'items' => [$lapItem(1, $t0 + 12_000_000)]]);
check($cbOffered('B') === [] && $cbOffered('A') === [$cbCmd] && $cbOffered(null) === [], 'commands: only the bridge sending the car\'s fuel counters is offered them');
(new Bridge($a))->report($bgReport(['bridge_id' => 'B', 'commands' => [['id' => $cbCmd, 'status' => 'applied', 'message' => 'from the wrong laptop']]]));
check($a->find('fuel_commands', $cbCmd)['status'] === 'pending', 'commands: the other bridge cannot ack them');
(new Bridge($a))->report($bgReport(['bridge_id' => 'A', 'commands' => [['id' => $cbCmd, 'status' => 'applied', 'message' => 'ok']]]));
check($a->find('fuel_commands', $cbCmd)['status'] === 'applied', 'commands: the fuel bridge\'s ack counts');

// M1: refuel, undo, refuel is three commands in order.
$m1Car = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Oops', 'base_km' => 0, 'podium_device' => 'm1-dev']);
$m1a = FuelCommands::create($a, $m1Car, 'refuel', $editor);
$m1b = FuelCommands::create($a, $m1Car, 'undo', $editor);
$m1c = FuelCommands::create($a, $m1Car, 'refuel', $editor);
$m1d = FuelCommands::create($a, $m1Car, 'refuel', $editor);
check(count(array_unique([$m1a, $m1b, $m1c])) === 3 && $m1d === $m1c
	&& array_column(array_column((new Bridge($a))->follow()['cars'], 'commands', 'asset_id')[$m1Car], 'kind') === ['refuel', 'undo', 'refuel'],
	'commands: refuel, undo, refuel are three commands in order; a repeat of the newest is the same command');



// Round 2: partial laps are skipped only within the session, and not across a long gap.
[$q1, $send10, $rows10] = $undoCar('999', 'undo-dev-10', 14_000_000);
$send10(1, [5.0, 7.8], [1, 1], [0, 0], [0, 0]);
$tA->ingest(['bridge_id' => 'A', 'event_device_id' => 'ed-undo-dev-10-race', 'items' => [['kind' => 'session', 'device' => ['id' => 'undo-dev-10']]]]);
$send10(1, [0.0, 0.5], [1, 1], [1, 1], [0, 0], 0, true, null, 'ed-undo-dev-10-race', 20_000_000);
$send10(2, [0.5, 3.1], [1, 1], [1, 1], [0, 0], 0, false, null, 'ed-undo-dev-10-race', 20_000_000);
check($rows10() === [[7.8, 0, 0, null], [3.1, 0, 0, null]], 'partial: a paddock fill between sessions is not a stop on the next session\'s sheet (' . json_encode($rows10()) . ')');
[$q2, $send11, $rows11] = $undoCar('1000', 'undo-dev-11', 30_000_000);
$send11(1, [0, 2.6], [1, 1], [0, 0], [0, 0]);
$send11(2, [0.0, 0.5], [1, 1], [1, 1], [0, 0], 0, true, null, null, 7_200_000);
$send11(3, [0.5, 3.1], [1, 1], [1, 1], [0, 0], 0, false, null, null, 7_200_000);
check(count($rows11()) === 2 && $rows11()[1][1] === 1, 'partial: a long repair stop (2 h) with a lap-counter reset still ticks its stop on the next full lap');
[$q3, $send12, $rows12] = $undoCar('1001', 'undo-dev-12', 40_000_000);
$send12(1, [0, 2.6], [1, 1], [0, 0], [0, 0]);
$send12(2, [0.0, 0.5], [1, 1], [1, 1], [0, 0], 0, true, null, null, 25_200_000);
$send12(3, [0.5, 3.1], [1, 1], [1, 1], [0, 0], 0, false, null, null, 25_200_000);
check(count($rows12()) === 2 && $rows12()[1][1] === 0, 'partial: skipping partial laps stops at the six hour bound');

// Round 2: the server's clock, and undo targets.
$srv = (new Bridge($a))->follow();
check(abs($srv['server_utc'] - (int) floor(microtime(true) * 1000)) < 5000, 'commands: GET /api/bridge carries the server\'s time');
$tgCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Target car', 'base_km' => 0, 'podium_device' => 'tg-dev']);
$tgReport = fn (int $refuels) => $bgReport(['bridge_id' => 'tg-bridge', 'cars' => [['asset_id' => $tgCar, 'fuel' => ['refuels' => $refuels, 'undone' => 0]]]]);
$tgTarget = fn () => array_column(array_column((new Bridge($a))->follow()['cars'], 'commands', 'asset_id')[$tgCar] ?? [], 'target', 'id');
$tg0 = FuelCommands::create($a, $tgCar, 'undo', $editor);
check($tgTarget() === [$tg0 => null], 'commands: with no report from the bridge an undo carries no target');
$a->execute("UPDATE fuel_commands SET status = 'failed' WHERE team_id = :team_id AND asset_id = :c", ['c' => $tgCar]);
(new Bridge($a))->report($tgReport(4));
$tg1 = FuelCommands::create($a, $tgCar, 'undo', $editor);
check($tgTarget() === [$tg1 => 4], 'commands: an undo carries the refuel count the bridge last reported');
$tg2 = FuelCommands::create($a, $tgCar, 'refuel', $editor);
$tg3 = FuelCommands::create($a, $tgCar, 'undo', $editor);
check($tgTarget() === [$tg1 => 4, $tg3 => null] && $a->find('fuel_commands', $tg2)['kind'] === 'refuel', 'commands: with commands still pending the count it will target is unknown, so no target');

// ── Pit stops from the bridge's pit_stop items ──────────────────────────────
$xCar = $a->insert('assets', ['kind' => 'car', 'nickname' => '979', 'base_km' => 0, 'podium_device' => 'x-dev', 'podium_fuel_used_channel' => 'calc_fuel_used_l']);
$xEntry = $a->insert('event_entries', ['event_id' => $event, 'asset_id' => $xCar]);
$xPlan = $a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $xEntry, 'name' => 'Race 979', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($t0)]);
$x0 = $t0 + 2_000_000;
$xLap = fn (int $n, ?float $refuels = null, array $extra = []) => $lapItem($n, $x0 + $n * 100000, $extra + ($refuels === null ? [] : ['stats' => [
	'calc_fuel_used_l' => ['min' => 0, 'max' => 5, 'avg' => 2, 'first' => 5, 'last' => 0.4, 'n' => 1000],
	'calc_fuel_trusted' => ['min' => 1, 'max' => 1, 'avg' => 1, 'first' => 1, 'last' => 1, 'n' => 1000],
	'calc_fuel_refuels' => $counter($refuels)]]));
$xStop = fn (int $startOff, int $endOff, bool $refuel = true) => ['kind' => 'pit_stop', 'car' => '979', 'session' => 'IMS', 'start_utc' => $x0 + $startOff, 'end_utc' => $x0 + $endOff,
	'refuel' => $refuel, 'refuel_count' => 1, 'trusted' => true, 'used_before_l' => 8.2, 'lat' => 30.13, 'lon' => -97.64, 'dist_from_line_m' => 20.0];
$xRows = fn () => array_map(fn ($r) => [(int) $r['seq'], (int) $r['is_pit'], (int) $r['telemetry_pit']],
	$a->all('SELECT seq, is_pit, telemetry_pit FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $xPlan]));
$xStops = fn () => (int) $a->value('SELECT COUNT(*) FROM telemetry_pit_stops WHERE team_id = :team_id AND asset_id = :c', ['c' => $xCar]);
$xHeld = fn () => (int) $a->value('SELECT COUNT(*) FROM telemetry_pit_stops WHERE team_id = :team_id AND asset_id = :c AND applied_at IS NULL', ['c' => $xCar]);

// The stop arrives before the lap it ends in: held, then applied when that lap's row arrives.
$res = $tA->ingest(['event_device_id' => 'ed-x', 'items' => [['kind' => 'session', 'device' => ['id' => 'x-dev']], $xLap(1), $xStop(130000, 150000)]]);
check(($res['pit_stops'] ?? null) === 1 && $xStops() === 1 && $xHeld() === 1, 'pit stop: stored, and held while no row covers its drive-off');
check($xRows() === [[1, 0, 0]], 'pit stop: the row before it is untouched');
// The logger's lap counter reset at the power kill: this lap is numbered 0.
$tA->ingest(['event_device_id' => 'ed-x', 'items' => [$xLap(2, null, ['lap' => 0])]]);
check($xRows() === [[1, 0, 0], [2, 1, 1]] && $xHeld() === 0, 'pit stop: applied to the row whose lap contains the drive-off, whatever its lap number');
check((float) $a->value('SELECT dash_fuel_used_l FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq = 2', ['p' => $xPlan]) === 8.2, 'pit stop: a refuel gives the row Dash used from before the fill');
$tA->ingest(['event_device_id' => 'ed-x', 'items' => [$xStop(130000, 150000)]]);
check($xStops() === 1 && $xRows() === [[1, 0, 0], [2, 1, 1]], 'pit stop: sent again, stored once and nothing changes');

// A stop arriving after its lap's row exists is applied at once.
$tA->ingest(['event_device_id' => 'ed-x', 'items' => [$xLap(3), $xLap(4)]]);
$tA->ingest(['event_device_id' => 'ed-x', 'items' => [$xStop(310000, 330000)]]);
check($xRows()[3] === [4, 1, 1] && $xHeld() === 0, 'pit stop: applied straight away when the row is there');
// The crew unticked it: final, a later stop in the same lap does not tick it again.
$a->execute('UPDATE strategy_laps SET is_pit = 0, telemetry_pit_crew = 1 WHERE team_id = :team_id AND plan_id = :p AND seq = 4', ['p' => $xPlan]);
$tA->ingest(['event_device_id' => 'ed-x', 'items' => [$xStop(340000, 360000)]]);
check($xRows()[3][1] === 0, 'pit stop: a crew untick is never overridden');

// The crew ticked the in-lap (the box is past the line): the out-lap is not ticked as a second stop.
$tA->ingest(['event_device_id' => 'ed-x', 'items' => [$xLap(5), $xLap(6)]]);
$a->execute('UPDATE strategy_laps SET is_pit = 1 WHERE team_id = :team_id AND plan_id = :p AND seq = 5', ['p' => $xPlan]);
$tA->ingest(['event_device_id' => 'ed-x', 'items' => [$xStop(510000, 540000)]]);
check($xRows()[4] === [5, 1, 0] && $xRows()[5] === [6, 0, 0], 'pit stop: a stop the crew already ticked on the lap before is not ticked twice');

// The refuel-count logic ticked the lap the fill was in: the same stop is not ticked again.
$tA->ingest(['event_device_id' => 'ed-x', 'items' => [$xLap(7, 1), $xLap(8, 1)]]);
check($xRows()[6][1] === 1 && $xRows()[7][1] === 0, 'pit stop: (setup) the refuel count ticked lap 7');
$tA->ingest(['event_device_id' => 'ed-x', 'items' => [$xStop(650000, 680000), $xStop(710000, 730000)]]);
check($xRows()[6][1] === 1 && $xRows()[7][1] === 0 && $xHeld() === 0, 'pit stop: a stop the refuel logic already ticked, on the lap or the one before, is done once');

// A stop whose drive-off is inside a partial lap (no row of its own) goes on the next lap's row.
$tA->ingest(['event_device_id' => 'ed-x', 'items' => [$xLap(9, null, ['partial' => true]), $xLap(10)]]);
$tA->ingest(['event_device_id' => 'ed-x', 'items' => [$xStop(810000, 840000)]]);
check(count($xRows()) === 9 && $xRows()[8] === [9, 1, 1] && $xHeld() === 0, 'pit stop: a drive-off in a partial lap ticks the next lap\'s row');

// A stop during a pace row (the car sat on the grid off the racing line) is applied but not ticked.
[$pgCar, $pg] = $gSetup('PGSKEY', ['race_start_at' => Convert::dt($gStart)]);
$tA->ingest(['event_device_id' => 'ed-PGSKEY', 'items' => [$gLap(1, $t0, $gStart - 5000),
	['kind' => 'pit_stop', 'start_utc' => $t0 + 60000, 'end_utc' => $t0 + 900000, 'refuel' => false, 'trusted' => true, 'dist_from_line_m' => 40.0],
	$gLap(2, $gStart, $gStart + 100000)]]);
check($gFlags($pg) === 'P,R' && (int) $a->value('SELECT COUNT(*) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND is_pit = 1', ['p' => $pg]) === 0
	&& (int) $a->value('SELECT COUNT(*) FROM telemetry_pit_stops WHERE team_id = :team_id AND asset_id = :c AND applied_at IS NOT NULL', ['c' => $pgCar]) === 1,
	'pit stop: a stop on a pace row is applied without ticking it');

// ── Pairing telemetry laps with official crossings (Race1, 2026-12-05) ──────
// The bridge ends a lap at the first sample showing the new lap count. When the
// car's link drops, that sample comes after the hole: the car crossed somewhere
// between the last sample before the hole and the lap's end. Times below are
// Race1's, moved to the last hour; official crossings arrive 2 s after the line,
// telemetry 3 s after its end, each lap after the last sample before its hole.
$prNow = (int) floor(microtime(true) * 1000);
$prReal = fn (string $hms) => (int) (strtotime('2026-12-05 ' . substr($hms, 0, 8) . ' UTC') * 1000) + (int) substr($hms . '.000', 9, 3);
$prSetup = function (string $key, string $race, string $lastReal) use ($hSetup, $prNow, $prReal, $a) {
	$shift = $prNow - 300000 - $prReal($lastReal);
	[$car, $planId] = $hSetup($key, $race, $prNow - 3000000, ['podium_fuel_used_channel' => 'calc_fuel_used_l']);
	// Official lap 1 at the start, so the gate is open and rows are by lap number.
	(new Timing($a))->record($a->find('strategy_plans', $planId), $car, substr($race, -2), 'rm:' . $race . ':1', 'Race', [['lap' => 1, 'lap_ms' => 150000, 'total_ms' => 150000, 'crossed_ms' => $prNow - 2940000]]);
	return [$car, $planId, fn (string $hms) => $prReal($hms) + $shift];
};
// $events: ['x', lap_no, lap_ms, crossed] official; ['t', lap_no, lap_s, end, sample gap s, extra] telemetry. Telemetry with the same 'batch' key go together.
$prReplay = function (string $key, string $race, string $car, string $planId, callable $at, array $events) use ($a, $tA, $lapItem) {
	// Each step runs at its arrival time on the server's clock. Official laps with the same 'post' go in one post
	// (a pit screen that was asleep sends its backlog at once); telemetry with the same 'batch' in one batch.
	$queue = [];
	foreach ($events as $e) {
		if ($e[0] === 'x') {
			$queue[] = [isset($e[4]['post']) ? $at($e[4]['post']) : $at($e[3]) + 2000, 'x', $e];
		} else {
			$queue[] = [isset($e[5]['batch']) ? $at($e[5]['batch']) : $at($e[3]) + 3000, 't', $e];
		}
	}
	usort($queue, fn ($p, $q) => $p[0] <=> $q[0]);
	$i = 0;
	while ($i < count($queue)) {
		[$when, $kind] = $queue[$i];
		Timing::$clockMs = $when;
		$group = [];
		while ($i < count($queue) && $queue[$i][1] === $kind && $queue[$i][0] === $when) {
			$group[] = $queue[$i][2];
			$i++;
		}
		if ($kind === 'x') {
			(new Timing($a))->record($a->find('strategy_plans', $planId), $car, substr($race, -2), 'rm:' . $race . ':1', 'Race',
				array_map(fn ($e) => ['lap' => $e[1], 'lap_ms' => $e[2], 'total_ms' => $e[2], 'crossed_ms' => $at($e[3])], $group));
			continue;
		}
		$items = [];
		foreach ($group as $t) {
			$end = $at($t[3]);
			$extra = $t[5] ?? [];
			foreach ($extra['samples'] ?? [] as [$hms, $data]) {
				$items[] = ['kind' => 'sample', 'utc' => $at($hms), 'data' => $data];
			}
			$sample = $extra['sample'] ?? [];
			unset($extra['batch'], $extra['sample'], $extra['samples']);
			$items[] = ['kind' => 'sample', 'utc' => $end - (int) round($t[4] * 1000), 'data' => ['LapCount' => $t[1] - 1] + $sample];
			$items[] = $lapItem($t[1], $end, ['lap_time_s' => $t[2], 'start_utc' => null] + $extra);
		}
		$tA->ingest(['event_device_id' => 'ed-' . $key, 'items' => $items]);
	}
	Timing::$clockMs = null;
};
$prRows = fn (string $planId) => array_column($a->all(
	'SELECT sl.seq, sl.is_pit, sl.telemetry_pit, sl.dash_fuel_used_l, tl.lap_no AS logger_lap FROM strategy_laps sl
	 LEFT JOIN telemetry_laps tl ON tl.id = sl.telemetry_lap_id AND tl.team_id = sl.team_id
	 WHERE sl.team_id = :team_id AND sl.plan_id = :p AND sl.deleted_at IS NULL ORDER BY sl.seq', ['p' => $planId]), null, 'seq');
$prLogger = fn (array $rows, array $seqs) => array_map(fn ($s) => isset($rows[$s]['logger_lap']) ? (int) $rows[$s]['logger_lap'] : null, $seqs);
$prOffset = fn (string $car, int $lapNo) => $a->value('SELECT clock_offset_ms FROM timing_laps WHERE team_id = :team_id AND asset_id = :c AND lap_no = :n', ['c' => $car, 'n' => $lapNo]);

// Laps 112 to 119. The car pits under yellow: it goes through the pit lane at lap 118's crossing, which the logger
// doesn't count, and stops at 20:41:02 (the box is past the line). Logger lap 90 is 118 and 119 together (460.9 s)
// and found the refuel; the link was down 97 s before it ended.
[$paCar, $pa, $paAt] = $prSetup('PRAKEY', '8811', '20:46:05.299');
$prReplay('PRAKEY', '8811', $paCar, $pa, $paAt, [
	['x', 112, 150499, '20:24:24.204'], ['x', 113, 149651, '20:26:53.862'], ['x', 114, 151282, '20:29:25.732'], ['x', 115, 149704, '20:31:54.816'],
	['x', 116, 149029, '20:34:23.875'], ['x', 117, 150619, '20:36:54.546'], ['x', 118, 167624, '20:39:42.656'], ['x', 119, 291925, '20:44:34.718'],
	['t', 84, 150.42, '20:24:30.990', 2.0], ['t', 85, 149.652, '20:27:12.589', 23.178], ['t', 86, 151.248, '20:31:40.824', 142.934],
	['t', 87, 149.742, '20:33:30.742', 99.355], ['t', 88, 149.052, '20:34:34.315', 50.039], ['t', 89, 150.54, '20:40:56.135', 245.036],
	['t', 90, 460.932, '20:46:05.299', 96.495, ['stats' => $refuelStats(16.1, 0.4, 1)]],
]);
$paRows = $prRows($pa);
check($prLogger($paRows, range(112, 119)) === [84, 85, 86, 87, 88, 89, null, 90],
	'Race1 lap 118: each logger lap is on the row of the crossing it ended at, though most ended after a link hole; lap 118 (a pit-lane crossing the logger didn\'t count) has none ('
	. json_encode($prLogger($paRows, range(112, 119))) . ')');
check((int) $paRows[119]['is_pit'] === 1 && (int) $paRows[119]['telemetry_pit'] === 1 && (int) $paRows[118]['is_pit'] === 0,
	'Race1 lap 118: the logger lap spanning two crossings (118 and 119) goes on the crossing it ended at, 119, with its refuel; 118 is not ticked');
check((int) $prOffset($paCar, 112) === 6786 && $prOffset($paCar, 113) === null && $paRows[113]['logger_lap'] !== null,
	'a pair keeps the clock offset only when the lap\'s end is tight to a sample; a late end after a hole is not the clock\'s offset');

// Laps 91 to 98: a stop at lap 96 (through the pit lane, so the logger misses one crossing: laps_skipped says 1 for two),
// then a 5-minute hole. Logger laps 69 and 70 arrive together when the link comes back.
[$pbCar, $pb, $pbAt] = $prSetup('PRBKEY', '8812', '19:45:43.695');
$prReplay('PRBKEY', '8812', $pbCar, $pb, $pbAt, [
	['x', 91, 149526, '19:24:18.688'], ['x', 92, 152308, '19:26:51.479'], ['x', 93, 150990, '19:29:23.100'], ['x', 94, 150137, '19:31:52.456'],
	['x', 95, 156059, '19:34:28.520'], ['x', 96, 352414, '19:40:21.959'], ['x', 97, 150600, '19:42:51.553'], ['x', 98, 150477, '19:45:21.548'],
	['t', 64, 149.448, '19:24:25.578', 1.848], ['t', 65, 152.418, '19:27:10.966', 60.494], ['t', 67, 150.09, '19:32:10.476', 172.868, ['laps_skipped' => 1]],
	['t', 69, 150.642, '19:45:07.296', 324.936, ['laps_skipped' => 1, 'batch' => '19:45:47.000']], ['t', 70, 150.528, '19:45:43.695', 25.643, ['batch' => '19:45:47.000']],
]);
$pbRows = $prRows($pb);
check($prLogger($pbRows, range(91, 98)) === [64, 65, null, 67, null, null, 69, 70],
	'a burst after a 5-minute hole: each lap goes on its own crossing, not the next rows in order (' . json_encode($prLogger($pbRows, range(91, 98))) . ')');

// Laps 36 to 42: logger lap 14 ended 250 s into a hole. Its lap time (a later lap's, read after the hole) points at 38,
// its count at 39 (the true one): it stays off the sheet rather than putting its readings on a guessed row.
[$pcCar, $pc, $pcAt] = $prSetup('PRCKEY', '8813', '17:11:26.800');
$prReplay('PRCKEY', '8813', $pcCar, $pc, $pcAt, [
	['x', 36, 149225, '16:56:12.334'], ['x', 37, 148467, '16:58:41.371'], ['x', 38, 149666, '17:01:10.343'], ['x', 39, 147791, '17:03:37.393'],
	['x', 40, 149336, '17:06:06.694'], ['x', 41, 151403, '17:08:38.080'], ['x', 42, 148851, '17:11:08.350'],
	['t', 11, 149.268, '16:56:17.992', 0.205], ['t', 12, 148.41, '17:00:19.371', 139.95, ['partial' => true]],
	['t', 14, 151.272, '17:05:14.475', 250.199, ['laps_skipped' => 1]], ['t', 16, 151.272, '17:10:19.220', 304.745, ['laps_skipped' => 1]],
	['t', 17, 148.848, '17:11:26.800', 61.426],
]);
$pcRows = $prRows($pc);
check($prLogger($pcRows, range(36, 42)) === [11, null, null, null, null, 16, 17] && $pcRows[38]['dash_fuel_used_l'] === null && $pcRows[39]['dash_fuel_used_l'] === null,
	'a lap whose lap time and count disagree on its crossing is left off the sheet: no Dash used on a guessed row (' . json_encode($prLogger($pcRows, range(36, 42))) . ')');

// Logger lap 18 ended 26 s into a hole and reaches the server before official timing's crossing 43: it waits off the
// sheet, then goes on 43's row when the crossing comes.
Timing::$clockMs = $pcAt('17:14:03.295');
$tA->ingest(['event_device_id' => 'ed-PRCKEY', 'items' => [['kind' => 'sample', 'utc' => $pcAt('17:13:34.460'), 'data' => ['LapCount' => 17]],
	$lapItem(18, $pcAt('17:14:00.295'), ['lap_time_s' => 148.77, 'start_utc' => null])]]);
$pcWaiting = $prRows($pc);
Timing::$clockMs = $pcAt('17:14:10.000');
(new Timing($a))->record($a->find('strategy_plans', $pc), $pcCar, '13', 'rm:8813:1', 'Race', [['lap' => 43, 'lap_ms' => 148777, 'total_ms' => 148777, 'crossed_ms' => $pcAt('17:13:35.696')]]);
Timing::$clockMs = null;
check(count($pcWaiting) === 42 && $prLogger($prRows($pc), [43]) === [18],
	'a lap that ended after a hole and comes before its crossing waits off the sheet, then goes on that crossing\'s row');

// How a lap picks among several crossings in its end span (fits: ms its lap time is off).
check(Timing::pickCrossing(['a' => 26, 'b' => 763, 'c' => 1392], null) === 'a' && Timing::pickCrossing(['a' => 131, 'b' => 1936], 'b') === 'a',
	'pick a crossing: a clear lap time fit, or a close one with the next far off even against the count');
check(Timing::pickCrossing(['a' => 1606, 'b' => 3481], 'b') === null && Timing::pickCrossing(['a' => 141, 'b' => 211], 'b') === 'b'
	&& Timing::pickCrossing(['a' => null, 'b' => null], null) === null,
	'pick a crossing: a weak fit that disagrees with the count picks none; with no clear fit the count decides; neither, none');
$upEnd = 1_000_000_000;
check(Timing::unpairedPlan(null, $upEnd, 20000, false, $upEnd, 300000) === 'fill' && Timing::unpairedPlan($upEnd + 30000, $upEnd, 20000, false, $upEnd, 300000) === 'leave'
	&& Timing::unpairedPlan($upEnd - 90000, $upEnd, 20000, false, $upEnd + 200000, 300000) === 'wait' && Timing::unpairedPlan($upEnd - 90000, $upEnd, 20000, false, $upEnd + 300000, 300000) === 'fill'
	&& Timing::unpairedPlan($upEnd - 90000, $upEnd, 20000, true, $upEnd, 300000) === 'fill',
	'an unpaired lap fills in order with official timing quiet, stays off once official timing is past it, and after a hole waits (on the server\'s clock) for its crossing');
// ── Which lap a stop goes on: the lap whose (previous crossing, its crossing] holds it ──
check(PitStops::stopRowIndex([100, 200, 300], 250) === 2 && PitStops::stopRowIndex([100, 200, 300], 150) === 1, 'stop lap: the lap whose interval holds the stop');
check(PitStops::stopRowIndex([100, 200, 300], 200) === 1, 'stop lap: a stop exactly at a crossing belongs to the lap that crossing ends');
check(PitStops::stopRowIndex([100, 200, 300], 301) === null, 'stop lap: after the last crossing it waits for the next lap');
check(PitStops::stopRowIndex([100, null, 300], 250) === 2 && PitStops::stopRowIndex([100, null, 300], 50) === 0, 'stop lap: rows with no crossing are skipped');

// Race1 at COTA, box past the line. Official timing posts the laps; the bridge sends laps, samples, refuels and stops.
$sCar = $a->insert('assets', ['kind' => 'car', 'nickname' => '979s', 'base_km' => 0, 'podium_device' => 'STOPKEY', 'podium_fuel_used_channel' => 'calc_fuel_used_l']);
$sEntry = $a->insert('event_entries', ['event_id' => $tmEvent, 'asset_id' => $sCar, 'race_number' => '979']);
$S0 = $T - 1_800_000;
$sPlan = $a->insert('strategy_plans', ['event_id' => $tmEvent, 'entry_id' => $sEntry, 'name' => 'Stops', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'timing_fill' => 1,
	'telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($S0 + 60000)]);
$sRows = fn () => array_map(fn ($r) => [(int) $r['seq'], (int) $r['is_pit'], (int) $r['telemetry_pit']],
	$a->all('SELECT seq, is_pit, telemetry_pit FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $sPlan]));
$sTicked = fn () => array_values(array_map(fn ($r) => $r[0], array_filter($sRows(), fn ($r) => $r[1] === 1)));
// Official lap n crosses at S0 + n × 100 s.
$sOfficial = fn (int ...$ns) => (new Timing($a))->record($a->find('strategy_plans', $sPlan), $sCar, '979', 'rm:stop:1', 'Race',
	array_map(fn ($n) => ['lap' => $n, 'lap_ms' => 100000, 'total_ms' => $n * 100000, 'crossed_ms' => $S0 + $n * 100000], $ns));
$sStats = fn (float $refuels) => ['calc_fuel_used_l' => ['min' => 0.4, 'max' => 9.0, 'avg' => 4, 'first' => 9.0, 'last' => 0.4, 'n' => 1000],
	'calc_fuel_trusted' => ['min' => 1, 'max' => 1, 'avg' => 1, 'first' => 1, 'last' => 1, 'n' => 1000], 'calc_fuel_refuels' => $counter($refuels)];
// A telemetry lap the logger timed off the official line (no pairing): it fills the next row in order.
$sLap = fn (int $n, int $endMs, float $refuels) => ['kind' => 'lap', 'lap' => $n, 'lap_time_s' => 100.0, 'start_utc' => $endMs - 100000, 'end_utc' => $endMs,
	'partial' => false, 'laps_skipped' => 0, 'stats' => $sStats($refuels)];
$sSample = fn (int $at, float $refuels) => ['kind' => 'sample', 'utc' => $at, 'data' => ['calc_fuel_refuels' => $refuels, 'calc_fuel_used_l' => 1.0, 'calc_fuel_trusted' => 1]];
$sStop = fn (int $start, int $end, bool $refuel = true) => ['kind' => 'pit_stop', 'start_utc' => $start, 'end_utc' => $end, 'refuel' => $refuel, 'refuel_count' => 1,
	'trusted' => true, 'used_before_l' => 9.0, 'dist_from_line_m' => 20.0];
$tA->ingest(['event_device_id' => 'ed-stop', 'items' => [['kind' => 'session', 'device' => ['id' => 'STOPKEY', 'streamingKey' => 'STOPKEY']],
	$sLap(0, $S0 + 50000, 0)]]);   // before fill: the count to compare the next lap with
$sOfficial(1, 2, 3);
check($sRows() === [[1, 0, 0], [2, 0, 0], [3, 0, 0]], 'stop lap: (setup) official laps 1 to 3');

// The refuel happened 20 s after lap 3 crossed (box past the line): it belongs to lap 4, which hasn't posted.
// Telemetry's lap with the refuel is off the official crossings and lands on row 1 in order: that row is not the stop.
$tA->ingest(['event_device_id' => 'ed-stop', 'items' => [$sSample($S0 + 310000, 0), $sSample($S0 + 320000, 1), $sLap(1, $S0 + 430000, 1)]]);
check($sTicked() === [], 'stop lap: a refuel after the last crossing ticks nothing yet, whichever row its telemetry lap filled');
$sOfficial(4);
check($sTicked() === [4] && $sRows()[3] === [4, 1, 1], 'stop lap: box past the line, the refuel goes on the next lap to post (the long lap)');
// The bridge's pit_stop item for the same stop: same lap, ticked once.
$tA->ingest(['event_device_id' => 'ed-stop', 'items' => [$sStop($S0 + 305000, $S0 + 340000)]]);
check($sTicked() === [4], 'stop lap: the refuel and the pit_stop of one stop tick one lap once');

// Box before the line: the car stops, then crosses. The stop is inside the lap that crossing ends.
$sOfficial(5, 6);
$tA->ingest(['event_device_id' => 'ed-stop', 'items' => [$sStop($S0 + 560000, $S0 + 590000)]]);
check($sTicked() === [4, 6], 'stop lap: box before the line, the stop goes on the lap whose crossing follows it');
// A stop that starts exactly at a crossing belongs to the lap that crossing ends.
$sOfficial(7, 8, 9);
$tA->ingest(['event_device_id' => 'ed-stop', 'items' => [$sStop($S0 + 800000, $S0 + 830000)]]);
check($sTicked() === [4, 6, 8], 'stop lap: a stop at the crossing goes on the lap ending there');
// A refuel arriving after the long lap has posted goes straight onto it.
$sOfficial(10, 11, 12);
$tA->ingest(['event_device_id' => 'ed-stop', 'items' => [$sSample($S0 + 1010000, 1), $sSample($S0 + 1020000, 2), $sLap(2, $S0 + 1150000, 2)]]);
check($sTicked() === [4, 6, 8, 11], 'stop lap: a refuel after its lap posted ticks that lap at once');
// The crew unticks it; the bridge's stop for that refuel then arrives (its times put it a lap earlier): no tick comes back.
$a->execute('UPDATE strategy_laps SET is_pit = 0, telemetry_pit_crew = 1 WHERE team_id = :team_id AND plan_id = :p AND seq = 11', ['p' => $sPlan]);
$tA->ingest(['event_device_id' => 'ed-stop', 'items' => [$sStop($S0 + 990000, $S0 + 998000)]]);
check($sTicked() === [4, 6, 8], 'stop lap: a refuel the crew unticked is not ticked again when its bridge stop comes late');
$a->execute('UPDATE strategy_laps SET is_pit = 1, telemetry_pit_crew = 0 WHERE team_id = :team_id AND plan_id = :p AND seq = 11', ['p' => $sPlan]);
// The crew already ticked the long lap: no second tick, and the tick stays theirs.
$sOfficial(13, 14);
$a->execute('UPDATE strategy_laps SET is_pit = 1 WHERE team_id = :team_id AND plan_id = :p AND seq = 13', ['p' => $sPlan]);
$tA->ingest(['event_device_id' => 'ed-stop', 'items' => [$sSample($S0 + 1220000, 2), $sSample($S0 + 1230000, 3), $sLap(3, $S0 + 1360000, 3), $sStop($S0 + 1215000, $S0 + 1250000)]]);
check($sTicked() === [4, 6, 8, 11, 13] && $sRows()[12] === [13, 1, 0], 'stop lap: a lap the crew ticked is not ticked again and stays the crew\'s');
check((int) $a->value('SELECT COUNT(*) FROM telemetry_pit_stops WHERE team_id = :team_id AND asset_id = :c AND applied_at IS NULL', ['c' => $sCar]) === 0, 'stop lap: nothing left waiting');

// The stop's time within its lap goes on the row it lands on (for the burn split), and each stop record names that row.
$sStamp = fn (int $seq) => $a->one('SELECT id, stop_offset_ms, stop_ms FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq = :s', ['p' => $sPlan, 's' => $seq]);
$sRecs = fn (string $rowId) => $a->all('SELECT source, refuel_count, used_after_l FROM telemetry_pit_stops WHERE team_id = :team_id AND asset_id = :c AND strategy_lap_id = :r ORDER BY start_at', ['c' => $sCar, 'r' => $rowId]);
$r4 = $sStamp(4);
check([(int) $r4['stop_offset_ms'], (int) $r4['stop_ms']] === [5000, 35000], 'stop time: the long lap gets the bridge stop\'s time, 5 s after the line and 35 s stopped');
$recs4 = $sRecs($r4['id']);
check(count($recs4) === 1 && $recs4[0]['source'] === 'bridge' && (int) $recs4[0]['refuel_count'] === 1, 'stop time: the refuel kept first becomes the bridge stop\'s record, which names the row it went on');
$r6 = $sStamp(6);
check([(int) $r6['stop_offset_ms'], (int) $r6['stop_ms']] === [60000, 30000], 'stop time: box before the line, 60 s into the lap');
$r13 = $sStamp(13);
check([(int) $r13['stop_offset_ms'], (int) $r13['stop_ms']] === [15000, 35000], 'stop time: kept on a lap the crew ticked too');
$recs13 = $sRecs($r13['id']);
check(count($recs13) === 1 && $recs13[0]['source'] === 'bridge' && (int) $recs13[0]['refuel_count'] === 3 && (float) $recs13[0]['used_after_l'] === 0.4,
	'stop time: a refuel inside the bridge\'s stop keeps its count and fuel after on that one record');
check($sStamp(5)['stop_offset_ms'] === null, 'stop time: none on a lap with no stop');

// The driver's dash reset after a stop (the MRK press): one per car and time, the stop's latest press standing.
$sStateLaps = fn () => (new \ReflectionMethod(\RaceWorks\LapLog::class, 'laps'))->invoke(new \RaceWorks\LapLog(), $sPlan);
$sReset = fn (string $rowId) => array_values(array_filter($sStateLaps(), fn ($l) => $l['id'] === $rowId))[0]['telemetry_dash_reset_l'];
$sPresses = fn () => (int) $a->value('SELECT COUNT(*) FROM telemetry_dash_resets WHERE team_id = :team_id AND asset_id = :c', ['c' => $sCar]);
$sPress = fn (int $at, float $used, ?int $pit) => ['kind' => 'dash_reset', 'car' => '979', 'utc' => $at, 'used_l' => $used, 'total_l' => 500.0, 'speed_mph' => 56.5, 'pit_start_utc' => $pit];
$res = $tA->ingest(['event_device_id' => 'ed-stop', 'items' => [$sPress($S0 + 345000, 0.505, $S0 + 305000)]]);
check(($res['dash_resets'] ?? null) === 1 && (float) $sReset($r4['id']) === 0.505 && $sReset($sStamp(5)['id']) === null, 'dash reset: a press after the stop\'s item goes on the row of the stop it names');
$tA->ingest(['event_device_id' => 'ed-stop', 'items' => [$sPress($S0 + 341000, 0.9, $S0 + 305000)]]);
check((float) $sReset($r4['id']) === 0.505, 'dash reset: an earlier press arriving late doesn\'t replace the latest');
// A bridge that crashed resends what it had sent: the same press (car, time) is the same press, its latest copy winning.
$tA->ingest(['event_device_id' => 'ed-stop', 'items' => [$sPress($S0 + 345000, 0.505, $S0 + 305000), $sPress($S0 + 345000, 0.51, $S0 + 305000)]]);
check((float) $sReset($r4['id']) === 0.51 && $sPresses() === 2, 'dash reset: a resent press is the same press, its latest copy winning');
$tA->ingest(['event_device_id' => 'ed-stop', 'items' => [$sPress($S0 + 345000, 0.51, $S0 + 560000)]]);
check((float) $sReset($r4['id']) === 0.9 && (float) $sReset($r6['id']) === 0.51, 'dash reset: a copy naming another stop moves it there');
$tA->ingest(['event_device_id' => 'ed-stop', 'items' => [$sPress($S0 + 345000, 0.505, $S0 + 305000)]]);
// A press naming no stop (before the race) is kept but goes on no row; one claiming an impossible burn is ignored.
$res = $tA->ingest(['event_device_id' => 'ed-stop', 'items' => [$sPress($S0 + 9000, 0.3, null), $sPress($S0 + 9500, 250.0, null)]]);
check(($res['dash_resets'] ?? null) === 1 && ($res['ignored'] ?? null) === 1, 'dash reset: a press with no stop is kept, an impossible one ignored');
// A press during the stop comes just before its pit_stop item, which carries the press it saw (an earlier one): the latest stands.
$tA->ingest(['event_device_id' => 'ed-stop', 'items' => [$sPress($S0 + 595000, -0.02, $S0 + 560000),
	$sStop($S0 + 560000, $S0 + 590000) + ['dash_reset_utc' => $S0 + 592000, 'used_at_dash_reset_l' => 0.058]]]);
check((float) $sReset($r6['id']) === -0.02 && (float) $sReset($r4['id']) === 0.505, 'dash reset: the pit_stop\'s own press and a later item: the latest stands, a small negative included');

// Undo last refuel: a refuel still waiting for its lap is cancelled.
$sStatsU = fn (float $refuels, float $undone) => $sStats($refuels) + ['calc_fuel_undone' => $counter($undone)];
$sLapU = fn (int $n, int $endMs, float $refuels, float $undone) => ['stats' => $sStatsU($refuels, $undone)] + $sLap($n, $endMs, $refuels);
$tA->ingest(['event_device_id' => 'ed-stop', 'items' => [$sSample($S0 + 1410000, 3), $sSample($S0 + 1420000, 4), $sLapU(4, $S0 + 1530000, 4, 0)]]);
check((int) $a->value('SELECT COUNT(*) FROM telemetry_pit_stops WHERE team_id = :team_id AND asset_id = :c AND applied_at IS NULL', ['c' => $sCar]) === 1, 'undo: (setup) a refuel waiting for lap 15');
$tA->ingest(['event_device_id' => 'ed-stop', 'items' => [$sLapU(5, $S0 + 1630000, 4, 1)]]);
$sOfficial(15, 16);
check($sTicked() === [4, 6, 8, 11, 13], 'undo: a waiting refuel that was undone never ticks its lap');
check((int) $a->value('SELECT COUNT(*) FROM telemetry_pit_stops WHERE team_id = :team_id AND asset_id = :c AND applied_at IS NULL', ['c' => $sCar]) === 0, 'undo: the undone refuel no longer waits');
// A refuel put on an official-only row (not the row its telemetry lap filled) is found through its record and unticked.
$sOfficial(17, 18);
$tA->ingest(['event_device_id' => 'ed-stop', 'items' => [$sSample($S0 + 1710000, 4), $sSample($S0 + 1720000, 5), $sLapU(6, $S0 + 1830000, 5, 1)]]);
check($sTicked() === [4, 6, 8, 11, 13, 18], 'undo: (setup) the refuel ticked lap 18');
$tA->ingest(['event_device_id' => 'ed-stop', 'items' => [$sLapU(7, $S0 + 1930000, 5, 2)]]);
check($sTicked() === [4, 6, 8, 11, 13], 'undo: the stop is found through its record and unticked');

// A stop behind a row with no crossing time waits, and after a while the sheet says so on that row.
$a->insert('strategy_laps', ['plan_id' => $sPlan, 'seq' => 19, 'flag' => 'G']);
$a->insert('strategy_laps', ['plan_id' => $sPlan, 'seq' => 20, 'flag' => 'G', 'entered_ms' => $S0 + 2_100_000]);
$wStop = fn (int $start, string $created) => $a->insert('telemetry_pit_stops', ['session_id' => $a->value('SELECT id FROM telemetry_sessions WHERE team_id = :team_id AND asset_id = :c LIMIT 1', ['c' => $sCar]), 'asset_id' => $sCar, 'source' => 'bridge',
	'start_at' => Convert::dt($start), 'end_at' => Convert::dt($start + 30000), 'created_at' => $created]);
$wNote = fn () => $a->value('SELECT notes FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq = 19', ['p' => $sPlan]);
$wFresh = $wStop($S0 + 2_050_000, gmdate('Y-m-d H:i:s'));
(new PitStops($a))->applyPitStops($sCar);
check($wNote() === null && $sTicked() === [4, 6, 8, 11, 13], 'stop waiting: a new stop behind a row with no crossing waits, no note yet');
$a->execute('UPDATE telemetry_pit_stops SET created_at = UTC_TIMESTAMP() - INTERVAL 10 MINUTE WHERE id = :id AND team_id = :team_id', ['id' => $wFresh]);
(new PitStops($a))->applyPitStops($sCar);
check(is_string($wNote()) && str_contains($wNote(), 'waits: this lap has no crossing time') && $sTicked() === [4, 6, 8, 11, 13], 'stop waiting: after 5 minutes the row it waits behind says so');
$a->execute('UPDATE strategy_laps SET entered_ms = :at WHERE team_id = :team_id AND plan_id = :p AND seq = 19', ['p' => $sPlan, 'at' => $S0 + 2_000_000]);
(new PitStops($a))->applyPitStops($sCar);
check($wNote() === null && $sTicked() === [4, 6, 8, 11, 13, 20], 'stop waiting: once the row gets a crossing the stop is placed and the note goes');

// The clock offset (the car's clock less official timing's) is from the latest matched laps, not from before the race.
$ocCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'oc', 'base_km' => 0]);
$ocLap = fn (int $n, int $at, int $offset) => $a->insert('timing_laps', ['asset_id' => $ocCar, 'session_key' => 'rm:oc', 'car_number' => '1', 'lap_no' => $n, 'lap_ms' => 100000,
	'crossed_at' => Convert::dt($at), 'clock_offset_ms' => $offset], false);
$ocLap(1, $T - 9_000_000, 0);
for ($i = 2; $i <= 6; $i++) { $ocLap($i, $T - 4_000_000 + $i * 100000, 12000); }
check((new Timing($a))->latestClockOffset($ocCar) === 12000, 'clock offset: the median of the latest matched laps');
check((new Timing($a))->latestClockOffset($sCar) === 0 && (new Timing($a))->latestClockOffset(Uuid::v7()) === 0, 'clock offset: none matched is 0');
// Lap 14's hole again, with a refuel: the car stopped and the refuel count went up just before the link dropped
// (17:01:04, between crossings 37 and 38). The lap stays off the sheet, but its refuel is kept and ticks 38.
[$pdCar, $pd, $pdAt] = $prSetup('PRDKEY', '8814', '17:10:19.220');
$prReplay('PRDKEY', '8814', $pdCar, $pd, $pdAt, [
	['x', 36, 149225, '16:56:12.334'], ['x', 37, 148467, '16:58:41.371'], ['x', 38, 149666, '17:01:10.343'], ['x', 39, 147791, '17:03:37.393'],
	['x', 40, 149336, '17:06:06.694'], ['x', 41, 151403, '17:08:38.080'],
	['t', 11, 149.268, '16:56:17.992', 0.205], ['t', 12, 148.41, '17:00:19.371', 139.95, ['partial' => true]],
	['t', 14, 151.272, '17:05:14.475', 250.199, ['laps_skipped' => 1, 'stats' => $refuelStats(16.1, 0.4, 1), 'sample' => ['calc_fuel_refuels' => 1]]],
	['t', 16, 151.272, '17:10:19.220', 304.745, ['laps_skipped' => 1]],
]);
$pdRows = $prRows($pd);
check($prLogger($pdRows, [38, 39]) === [null, null] && (int) $pdRows[38]['is_pit'] === 1 && (int) $pdRows[39]['is_pit'] === 0
	&& (int) $a->value("SELECT COUNT(*) FROM telemetry_pit_stops WHERE team_id = :team_id AND asset_id = :c AND source = 'refuel' AND applied_at IS NOT NULL", ['c' => $pdCar]) === 1,
	'a lap left off the sheet still keeps the refuel it found: the stop goes on the lap holding its time');

// Log 16 again, with official timing's crossings 40 and 41 posted together after it (a pit screen that slept):
// its end span holds both, so it waits for the span to close and pairs with 41, not with 40 for being first in.
[$peCar, $pe, $peAt] = $prSetup('PREKEY', '8815', '17:11:26.800');
$prReplay('PREKEY', '8815', $peCar, $pe, $peAt, [
	['x', 36, 149225, '16:56:12.334'], ['x', 37, 148467, '16:58:41.371'], ['x', 38, 149666, '17:01:10.343'], ['x', 39, 147791, '17:03:37.393'],
	['x', 40, 149336, '17:06:06.694', ['post' => '17:10:30.000']], ['x', 41, 151403, '17:08:38.080', ['post' => '17:10:30.000']],
	['x', 42, 148851, '17:11:08.350'],
	['t', 11, 149.268, '16:56:17.992', 0.205], ['t', 12, 148.41, '17:00:19.371', 139.95, ['partial' => true]],
	['t', 14, 151.272, '17:05:14.475', 250.199, ['laps_skipped' => 1]], ['t', 16, 151.272, '17:10:19.220', 304.745, ['laps_skipped' => 1]],
	['t', 17, 148.848, '17:11:26.800', 61.426],
]);
check($prLogger($prRows($pe), range(36, 42)) === [11, null, null, null, null, 16, 17],
	'crossings posted together after the lap: it pairs with the one it ended at (' . json_encode($prLogger($prRows($pe), range(36, 42))) . ')');

// Log 45: 751 s into a hole, laps_skipped 2, left off the sheet (its lap time says 72, its count 71). The car stopped
// at lap 70 and the refuel count went 20 -> 21 at 18:24:55, before the hole: that stop is kept and ticks 70.
[$pfCar, $pf, $pfAt] = $prSetup('PRFKEY', '8816', '18:44:23.074');
$pfFuel = fn (float $used, float $refuels) => ['calc_fuel_used_l' => $counter($used), 'calc_fuel_trusted' => $counter(1), 'calc_fuel_refuels' => $counter($refuels)];
$prReplay('PRFKEY', '8816', $pfCar, $pf, $pfAt, [
	['x', 64, 152063, '18:10:34.375'], ['x', 65, 152153, '18:13:06.408'], ['x', 66, 151190, '18:15:37.371'], ['x', 67, 151779, '18:18:09.398'],
	['x', 68, 150777, '18:20:38.949'], ['x', 69, 159096, '18:23:18.109'], ['x', 70, 275654, '18:27:54.379'], ['x', 71, 266109, '18:32:21.528'],
	['x', 72, 237243, '18:36:18.384'], ['x', 73, 158181, '18:38:56.414'], ['x', 74, 155050, '18:41:31.631'], ['x', 75, 151113, '18:44:01.417'],
	['t', 38, 152.07, '18:10:41.206', 2.358, ['stats' => $pfFuel(20.0, 20)]],
	['t', 42, 150.66, '18:22:27.068', 115.25, ['partial' => true, 'stats' => $pfFuel(29.1, 20)]],
	['t', 45, 226.818, '18:38:02.484', 751.264, ['laps_skipped' => 2, 'stats' => $refuelStats(29.1, 0.1, 21),
		'samples' => [['18:24:55.432', ['LapCount' => 42, 'calc_fuel_refuels' => 21]]], 'sample' => ['calc_fuel_refuels' => 21]]],
	['t', 47, 154.908, '18:43:17.773', 306.678, ['laps_skipped' => 1, 'stats' => $pfFuel(4.0, 21)]],
	['t', 48, 151.23, '18:44:23.074', 63.562, ['stats' => $pfFuel(6.5, 21)]],
]);
$pfRows = $prRows($pf);
check($prLogger($pfRows, [70, 71, 72, 74, 75]) === [null, null, null, 47, 48] && (int) $pfRows[70]['is_pit'] === 1
	&& (int) $a->value("SELECT COUNT(*) FROM telemetry_pit_stops WHERE team_id = :team_id AND asset_id = :c AND source = 'refuel' AND applied_at IS NOT NULL", ['c' => $pfCar]) === 1,
	'a lap left off the sheet after skipped laps keeps the refuel whose count went up before the hole: lap 70 is the stop ('
	. json_encode($prLogger($pfRows, [70, 71, 72, 74, 75])) . ' pit70=' . $pfRows[70]['is_pit'] . ')');
check((int) $a->value(
	'SELECT COUNT(*) FROM telemetry_laps tl WHERE tl.team_id = :team_id AND tl.asset_id = :c AND tl.lap_no = 45', ['c' => $pfCar]) === 1
	&& (new \ReflectionMethod(Telemetry::class, 'pendingLaps'))->invoke($tA, $a->find('strategy_plans', $pf), $pfCar) === [],
	'a lap official timing has crossed well past is no longer re-tried with each batch');

// More laps waiting than one batch re-tries: the newest are tried, oldest first among them, so laps that can't be placed
// don't keep a new one from filling.
$pgSession = $a->value('SELECT id FROM telemetry_sessions WHERE team_id = :team_id AND asset_id = :c LIMIT 1', ['c' => $pfCar]);
$pgBase = $pfAt('18:50:00.000');
for ($n = 0; $n <= Telemetry::PENDING_MAX; $n++) {
	$a->insert('telemetry_laps', ['session_id' => $pgSession, 'asset_id' => $pfCar, 'bridge_id' => '', 'lap_no' => 1000 + $n, 'lap_ms' => 150000,
		'end_at' => Convert::dt($pgBase + $n * 1000), 'partial' => 0, 'laps_skipped' => 0], false);
}
$pgPending = array_map(fn ($l) => (int) $l['lap_no'], (new \ReflectionMethod(Telemetry::class, 'pendingLaps'))->invoke($tA, $a->find('strategy_plans', $pf), $pfCar));
check(count($pgPending) === Telemetry::PENDING_MAX && $pgPending[0] === 1001 && end($pgPending) === 1000 + Telemetry::PENDING_MAX,
	'past the retry cap the newest laps are re-tried, in order, and the oldest waits (' . ($pgPending[0] ?? '-') . '..' . (end($pgPending) ?: '-') . ')');

// ── Planned notes: a note on a lap with no row yet ───────────────────────────
$pnRouter = new \RaceWorks\Core\Router();
(require __DIR__ . '/../src/routes.php')($pnRouter);
$pnRoute = $pnRouter->match(new \RaceWorks\Core\Request('POST', '/strategy/abc/planned-note'));
check($pnRoute !== null && ($pnRoute['options']['perm'] ?? null) === 'strategy.edit' && empty($pnRoute['options']['public']) && ($pnRoute['options']['csrf'] ?? true) !== false,
	'planned notes: the endpoint is a POST that needs strategy.edit and the form token');
check(\RaceWorks\Core\Perm::roleCan('engineer', 'strategy.edit') && !\RaceWorks\Core\Perm::roleCan('viewer', 'strategy.edit'), 'planned notes: crew roles that can edit the sheet can write them, a viewer cannot');

$pnPlan = $a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $entry, 'name' => 'PN', 'race_length_ms' => 900000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
$pnNote = fn (int $seq) => $a->value('SELECT note FROM lap_notes_planned WHERE team_id = :team_id AND plan_id = :p AND seq = :q', ['p' => $pnPlan, 'q' => $seq]);
check(PlannedNotes::set($a, $pnPlan, 5, '  box this lap  ') && $pnNote(5) === 'box this lap', 'planned notes: a note is stored trimmed, per plan and seq');
PlannedNotes::set($a, $pnPlan, 5, 'driver change');
check($pnNote(5) === 'driver change' && (int) $a->value('SELECT COUNT(*) FROM lap_notes_planned WHERE team_id = :team_id AND plan_id = :p', ['p' => $pnPlan]) === 1, 'planned notes: setting a seq again replaces its note');
check(throws(fn () => $a->insert('lap_notes_planned', ['plan_id' => $pnPlan, 'seq' => 5, 'note' => 'dup'], false)), 'planned notes: one note per plan and seq');
check(PlannedNotes::forPlan($a, $pnPlan) === [5 => 'driver change'] && PlannedNotes::forPlan($b, $pnPlan) === [], 'planned notes: another team sees none of them');
check((int) $a->value("SELECT COUNT(*) FROM audit_log WHERE team_id = :team_id AND entity_type = 'lap_notes_planned' AND entity_id = :id", ['id' => $a->value('SELECT id FROM lap_notes_planned WHERE team_id = :team_id AND seq = 5')]) === 2, 'planned notes: setting and changing one is in the change log');
PlannedNotes::set($a, $pnPlan, 5, '   ');
check($pnNote(5) === null, 'planned notes: a blank note clears it');
check(strlen((string) (PlannedNotes::set($a, $pnPlan, 6, str_repeat('x', 400)) ? $pnNote(6) : '')) === 255, 'planned notes: a note is cut to the notes column\'s 255');
PlannedNotes::set($a, $pnPlan, 6, null);

// Every path that creates a row folds the seq's planned note into it, in the same transaction.
$pnLaps = fn () => $a->all('SELECT seq, notes FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $pnPlan]);
$pnCount = fn () => (int) $a->value('SELECT COUNT(*) FROM lap_notes_planned WHERE team_id = :team_id AND plan_id = :p', ['p' => $pnPlan]);

// The lap form (saveLaps): the note is appended after what was typed; a lap with none keeps its own.
PlannedNotes::set($a, $pnPlan, 1, 'check mirrors');
PlannedNotes::set($a, $pnPlan, 2, 'cold tires');
PlannedNotes::set($a, $pnPlan, 9, 'later');
[$saved] = $sl($pnPlan, [$slLap(Uuid::v7(), 1, ['notes' => 'late exit']), $slLap(Uuid::v7(), 2), $slLap(Uuid::v7(), 3, ['notes' => 'mine'])]);
$rows = $pnLaps();
check(count($saved) === 3 && $rows[0]['notes'] === 'late exit · check mirrors' && $rows[1]['notes'] === 'cold tires' && $rows[2]['notes'] === 'mine', 'planned notes: a lap typed in the form gets the planned note after its own notes');
check($pnNote(1) === null && $pnNote(2) === null && $pnNote(9) === 'later' && $pnCount() === 1, 'planned notes: a used note is deleted and other laps\' notes stay');
$firstId = $a->value('SELECT id FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq = 1 AND deleted_at IS NULL', ['p' => $pnPlan]);
check(PlannedNotes::set($a, $pnPlan, 1, 'again') === 'row' && $pnNote(1) === null && $pnLaps()[0]['notes'] === 'late exit · check mirrors · again',
	'planned notes: a note saved after its lap\'s row appeared is appended to that row\'s notes, not kept or lost');
PlannedNotes::set($a, $pnPlan, 1, '  ');
check($pnLaps()[0]['notes'] === 'late exit · check mirrors · again' && $pnNote(1) === null, 'planned notes: clearing a seq that has a row leaves the row\'s notes alone');
$sl($pnPlan, [$slLap($firstId, 1, ['notes' => 'edited'])]);
check($pnLaps()[0]['notes'] === 'edited', 'planned notes: the row\'s own edit replaces its notes as usual');

// A note still being typed when its lap's row arrived (the sheet moves the editor onto the row): merged into the row's
// notes as they are when it is saved, so a note the server added meanwhile stays.
$pnRow = fn (int $seq) => $a->value('SELECT notes FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq = :q AND deleted_at IS NULL', ['p' => $pnPlan, 'q' => $seq]);
$sl($pnPlan, [$slLap(Uuid::v7(), 4)]);
$a->execute("UPDATE strategy_laps SET notes = 'refuel detected' WHERE team_id = :team_id AND plan_id = :p AND seq = 4", ['p' => $pnPlan]);
check(PlannedNotes::set($a, $pnPlan, 4, 'Hit by 120 this lap', '') === 'row' && $pnRow(4) === 'refuel detected · Hit by 120 this lap',
	'planned notes: a moved note added to a row the server wrote "refuel detected" on meanwhile keeps that note');
PlannedNotes::set($a, $pnPlan, 5, 'box');
$sl($pnPlan, [$slLap(Uuid::v7(), 5, ['notes' => 'refuel detected'])]);
check($pnRow(5) === 'refuel detected · box', 'planned notes: (setup) the planned note folded into the arriving row');
PlannedNotes::set($a, $pnPlan, 5, 'box now', 'box');
check($pnRow(5) === 'refuel detected · box now', 'planned notes: the typed text takes the place of the planned text it was edited from, the row\'s own note stays');
PlannedNotes::set($a, $pnPlan, 5, '', 'box now');
check($pnRow(5) === 'refuel detected', 'planned notes: typed text cleared: only the row\'s own note is left');
$pnCases = json_decode(file_get_contents(__DIR__ . '/fixtures/without-planned.json'), true)['cases'];
$pnBad = array_values(array_filter($pnCases, fn ($c) => PlannedNotes::withoutPlanned($c['notes'], $c['planned']) !== $c['want']));
check(count($pnCases) >= 10 && $pnBad === [], 'planned notes: withoutPlanned runs the shared case table (as the JS twin does)' . ($pnBad ? ': ' . $pnBad[0]['why'] : ''));
// Text a person typed is never cut or dropped: each typed piece is capped at 255 where it is typed, a lap's notes hold 1000
// (migration 050), so the pieces of one lap fit side by side. Past 1000, automatic and planned text give way.
$pnT250 = str_repeat('T', 250);
$sl($pnPlan, [$slLap(Uuid::v7(), 40)]);
PlannedNotes::set($a, $pnPlan, 40, str_repeat('T', 256), '');
check($pnRow(40) === str_repeat('T', 255), 'notes: 256 typed characters store 255');
$sl($pnPlan, [$slLap(Uuid::v7(), 6)]);
$a->execute("UPDATE strategy_laps SET notes = 'refuel detected' WHERE team_id = :team_id AND plan_id = :p AND seq = 6", ['p' => $pnPlan]);
PlannedNotes::set($a, $pnPlan, 6, $pnT250, '');
check($pnRow(6) === 'refuel detected · ' . $pnT250, 'notes: 250 typed onto a "refuel detected" row: both whole');
$pnFull = str_repeat('r', 250) . ' · bo';
$sl($pnPlan, [$slLap(Uuid::v7(), 7)]);
$a->execute('UPDATE strategy_laps SET notes = :n WHERE team_id = :team_id AND plan_id = :p AND seq = 7', ['p' => $pnPlan, 'n' => $pnFull]);
PlannedNotes::set($a, $pnPlan, 7, 'Hit by 120', 'box now');
check($pnRow(7) === $pnFull . ' · Hit by 120', 'notes: typing onto a row of 255: both kept, nothing cut');
$pnFill = $a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $entry, 'name' => 'PN long', 'race_length_ms' => 900000, 'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
$pnLongPlanned = str_repeat('p', 253);
PlannedNotes::set($a, $pnFill, 1, $pnLongPlanned);
$sl($pnFill, [$slLap(Uuid::v7(), 1, ['notes' => 'Driver says the brakes are fading into T1'])]);
check($a->value('SELECT notes FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq = 1', ['p' => $pnFill]) === 'Driver says the brakes are fading into T1 · ' . $pnLongPlanned,
	'notes: a lap-form note with a 253-character planned note: both whole');
// Review round 4 (merge4): two full typed pieces never cut each other.
$pnForm = 'F' . str_repeat('f', 198) . 'Z';
check(PlannedNotes::appendTyped($pnForm, str_repeat('t', 100)) === $pnForm . ' · ' . str_repeat('t', 100)
	&& PlannedNotes::foldPlanned(str_repeat('o', 200), str_repeat('n', 100)) === str_repeat('o', 200) . ' · ' . str_repeat('n', 100)
	&& PlannedNotes::foldPlanned('Driver says the brakes are fading into T1', str_repeat('p', 254)) === 'Driver says the brakes are fading into T1 · ' . str_repeat('p', 254)
	&& PlannedNotes::appendTyped(str_repeat('a', 255), str_repeat('t', 255)) === str_repeat('a', 255) . ' · ' . str_repeat('t', 255),
	'notes: a lap-form note, a planned note and a typed note of up to 255 each are kept whole together');
$pnFm = PlannedNotes::foldPlanned(str_repeat('o', 200), str_repeat('n', 100));
check(PlannedNotes::foldPlanned($pnFm, str_repeat('n', 100)) === $pnFm, 'notes: folding the same planned note again changes nothing');
// Past the 1000 a lap holds (four full pieces): the automatic or planned text gives way, never the typed.
check(PlannedNotes::appendTyped(str_repeat('🏁', 1000), 'ok') === str_repeat('🏁', 995) . ' · ok' && PlannedNotes::foldPlanned(str_repeat('f', 1000), 'planned') === str_repeat('f', 1000)
	&& mb_strlen(PlannedNotes::foldPlanned(str_repeat('f', 900), str_repeat('p', 255))) === 1000,
	'notes: past 1000 characters (code points) the planned or automatic text gives way');
// The lap save keeps a whole cell of up to 1000 (a moved editor whose row note was edited too saves the whole cell).
$pnWhole = 'refuel ok · ' . str_repeat('T', 249) . 'END';
$sl($pnPlan, [$slLap(Uuid::v7(), 21, ['notes' => $pnWhole])]);
check($pnRow(21) === $pnWhole, 'notes: a whole-cell save of 264 characters is stored whole');
$sl($pnPlan, [$slLap(Uuid::v7(), 22, ['notes' => str_repeat('n', 1000)])]);
check(mb_strlen((string) $pnRow(22)) === 1000, 'notes: the column holds 1000 characters');

// An insert that fails takes the delete with it.
try {
	$a->transaction(function ($sc) use ($pnPlan, $pnNote) {
		PlannedNotes::insertLap($sc, ['plan_id' => $pnPlan, 'seq' => 9, 'flag' => 'BAD-FLAG-VALUE']);
	});
} catch (\Throwable $e) {
}
check($pnNote(9) === 'later', 'planned notes: when the row can\'t be inserted the planned note is kept');

// Official timing: the lap row, and the blank rows it leaves for missed laps.
$pnCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'PN', 'base_km' => 0]);
$pnEvent = $a->insert('events', ['name' => 'PN timing', 'start_date' => gmdate('Y-m-d', intdiv($T, 1000) - 86400), 'end_date' => gmdate('Y-m-d', intdiv($T, 1000) + 86400)]);
$pnEntry = $a->insert('event_entries', ['event_id' => $pnEvent, 'asset_id' => $pnCar, 'race_number' => '64']);
$pnTPlan = $a->insert('strategy_plans', ['event_id' => $pnEvent, 'entry_id' => $pnEntry, 'name' => 'PNT', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'timing_fill' => 1, 'timing_from_at' => Convert::dt($T - 3600000)]);
PlannedNotes::set($a, $pnTPlan, 1, 'official one');
PlannedNotes::set($a, $pnTPlan, 3, 'on a missed lap');
PlannedNotes::set($a, $pnTPlan, 4, 'official four');
$pnTRows = fn () => $a->all('SELECT seq, notes, telemetry_placeholder FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $pnTPlan]);
(new Timing($a))->record($a->find('strategy_plans', $pnTPlan), $pnCar, '64', 'rm:64:1', 'Race', array_map(fn (int $n) => ['lap' => $n, 'lap_ms' => 100000, 'total_ms' => $n * 100000, 'crossed_ms' => $T + $n * 100000], [1, 4]));
$rows = $pnTRows();
check(count($rows) === 4 && $rows[0]['notes'] === 'official one' && $rows[2]['notes'] === 'on a missed lap' && (int) $rows[2]['telemetry_placeholder'] === 1 && $rows[3]['notes'] === 'official four',
	'planned notes: official timing\'s row, and the blank row it leaves for a missed lap, take theirs (' . json_encode($rows) . ')');
check((int) $a->value('SELECT COUNT(*) FROM lap_notes_planned WHERE team_id = :team_id AND plan_id = :p', ['p' => $pnTPlan]) === 0, 'planned notes: official timing used them up');

// Telemetry fill: laps from the logger, and the blank rows it leaves for laps it skipped.
$pnLCar = $a->insert('assets', ['kind' => 'car', 'nickname' => '982', 'base_km' => 0, 'podium_device' => 'PNKEY']);
$pnLEvent = $a->insert('events', ['name' => 'PN logger', 'start_date' => '2026-11-29', 'end_date' => '2026-12-01']);
$pnLEntry = $a->insert('event_entries', ['event_id' => $pnLEvent, 'asset_id' => $pnLCar]);
$pnLPlan = $a->insert('strategy_plans', ['event_id' => $pnLEvent, 'entry_id' => $pnLEntry, 'name' => 'PNL', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'telemetry_fill' => 1, 'telemetry_from_at' => Convert::dt($t0)]);
foreach ([1 => 'logger one', 3 => 'blank three', 4 => 'logger four'] as $q => $txt) {
	PlannedNotes::set($a, $pnLPlan, $q, $txt);
}
$tA->ingest(['event_device_id' => 'ed-pnl', 'items' => [['kind' => 'session', 'device' => ['id' => 'pnl-dev', 'streamingKey' => 'PNKEY']],
	$lapItem(1, $t0 + 100500), $lapItem(2, $t0 + 201000), $lapItem(4, $t0 + 400000, ['laps_skipped' => 1])]]);
$pnLRows = array_column($a->all('SELECT seq, notes FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $pnLPlan]), 'notes', 'seq');
check($pnLRows === [1 => 'logger one', 2 => null, 3 => 'blank three', 4 => 'logger four'],
	'planned notes: telemetry\'s rows, and the blank row it leaves for a skipped lap, take theirs (' . json_encode($pnLRows) . ')');
check((int) $a->value('SELECT COUNT(*) FROM lap_notes_planned WHERE team_id = :team_id AND plan_id = :p', ['p' => $pnLPlan]) === 0, 'planned notes: telemetry used them up');

// The crew's lap form on a row telemetry already made (with a planned note folded in) keeps that text.
$pnFormPlan = $a->insert('strategy_plans', ['event_id' => $event, 'entry_id' => $entry, 'name' => 'PNF', 'race_length_ms' => 900000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'timing_fill' => 1, 'timing_from_at' => Convert::dt($T - 3600000)]);
PlannedNotes::set($a, $pnFormPlan, 1, 'planned one');
PlannedNotes::set($a, $pnFormPlan, 2, 'planned two');
(new Timing($a))->record($a->find('strategy_plans', $pnFormPlan), $pnCar, '64', 'rm:64:9', 'Race', array_map(fn (int $n) => ['lap' => $n, 'lap_ms' => 100000, 'total_ms' => $n * 100000, 'crossed_ms' => $T + $n * 100000], [1, 2]));
$sl($pnFormPlan, [$slLap(Uuid::v7(), 1, ['notes' => 'typed one', 'lap_ms' => 99000]), $slLap(Uuid::v7(), 2)]);
$fRows = array_column($a->all('SELECT seq, notes FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $pnFormPlan]), 'notes', 'seq');
check($fRows === [1 => 'planned one · typed one', 2 => 'planned two'], 'planned notes: a note typed in the lap form goes after the planned note already on that row, and a form lap with none keeps it (' . json_encode($fRows) . ')');

foreach (['foldPlanned', 'appendTyped'] as $pnFn) {
	check(PlannedNotes::$pnFn('box', 'box') === 'box' && PlannedNotes::$pnFn('late exit · box', 'box') === 'late exit · box' && PlannedNotes::$pnFn('box · late', 'box') === 'box · late · box' && PlannedNotes::$pnFn(null, 'box') === 'box' && PlannedNotes::$pnFn('a', 'b') === 'a · b',
		'planned notes: ' . $pnFn . ' adds text once, not again when the notes already are or end with it');
}
check(PlannedNotes::without('refuel detected', 'refuel detected') === null
	&& PlannedNotes::without('refuel detected · box', 'refuel detected') === 'box'
	&& PlannedNotes::without('box · refuel detected · cold', 'refuel detected') === 'box · cold'
	&& PlannedNotes::without('box', 'refuel detected') === 'box' && PlannedNotes::without(null, 'x') === null,
	'planned notes: without() takes an automatic note out of a joined note, whole or in part');

// Deleting a lap does not move notes: they stick to the seq.
PlannedNotes::set($a, $pnPlan, 20, 'stays on 20');
$sl($pnPlan, [$slLap(Uuid::v7(), 3, ['deleted' => true])]);
check($pnNote(20) === 'stays on 20', 'planned notes: deleting a lap leaves other seqs\' notes where they are');
// ── Backfilling Used dash from bridge readings ───────────────────────────────

// Race1's first stint: the injector count at the line for laps the link missed (1, 12), next to laps it filled (4)
// and the refuel stop (25).
$dbEvent = $a->insert('events', ['name' => 'Backfill', 'start_date' => '2026-12-05', 'end_date' => '2026-12-05']);
$dbPlan = $a->insert('strategy_plans', ['event_id' => $dbEvent, 'name' => 'Race1 backfill', 'race_length_ms' => 28800000, 'tank_capacity_l' => 86, 'fuel_per_lap_l' => 3.8, 'target_lap_ms' => 150000]);
$dbRow = fn (int $seq, array $more = []) => $a->insert('strategy_laps', ['plan_id' => $dbPlan, 'seq' => $seq, 'flag' => 'G'] + $more);
foreach ([1, 2, 12, 27] as $seq) {
	$dbRow($seq);
}
$dbRow(4, ['dash_fuel_used_l' => 18.50, 'telemetry_fuel_done' => 1]);
$dbRow(25, ['is_pit' => 1]);
$dbRow(26, ['deleted_at' => '2026-12-05 16:31:00']);
$dbReadings = [
	['seq' => 1, 'dash_used_l' => 9.46, 'estimated' => false, 'gap_s' => 0.1],
	['seq' => 4, 'dash_used_l' => 18.52, 'estimated' => false, 'gap_s' => 2.1],
	['seq' => 12, 'dash_used_l' => 37.61, 'estimated' => true, 'gap_s' => 9.6],
	['seq' => 2, 'dash_used_l' => 12.51, 'estimated' => true, 'gap_s' => 31.0],
	['seq' => 25, 'dash_used_l' => 71.26],
	['seq' => 26, 'dash_used_l' => 3.85],
	['seq' => 27, 'dash_used_l' => 6.50],
	['seq' => 999, 'dash_used_l' => 50.0],
];
$dbDash = fn () => $a->all('SELECT seq, dash_fuel_used_l AS d, telemetry_fuel_done AS t FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $dbPlan]);
$dbRev = fn () => (int) $a->value('SELECT revision FROM strategy_plans WHERE id = :p AND team_id = :team_id', ['p' => $dbPlan]);
$dbBefore = [$dbDash(), $dbRev()];
$dbDry = DashBackfill::run($a, $dbPlan, $dbReadings, false);
$dbActions = array_map(fn ($r) => $r['seq'] . ':' . ($r['reason'] ?? 'fill'), $dbDry);
check($dbActions === ['1:fill', '4:has a value', '12:fill', '2:estimated from samples more than 30 s from the line', '25:pit row', '26:no row', '27:fill', '999:no row'],
	'a backfill fills only blank, non-pit rows that exist, and drops estimates far from a sample (' . implode(' ', $dbActions) . ')');
check([$dbDash(), $dbRev()] === $dbBefore, 'a dry run writes nothing');

// The crew types lap 27's reading between the dry run and the real one: theirs stays.
$a->execute('UPDATE strategy_laps SET dash_fuel_used_l = 6.00 WHERE team_id = :team_id AND plan_id = :p AND seq = 27', ['p' => $dbPlan]);
$dbApplied = DashBackfill::run($a, $dbPlan, $dbReadings, true);
$dbAfter = array_column($dbDash(), null, 'seq');
check(array_column(array_filter($dbApplied, fn ($r) => $r['action'] === 'fill'), 'seq') === [1, 12]
	&& $dbAfter[1]['d'] === '9.46' && (int) $dbAfter[1]['t'] === 1 && $dbAfter[12]['d'] === '37.61' && (int) $dbAfter[12]['t'] === 1
	&& $dbAfter[27]['d'] === '6.00' && $dbAfter[4]['d'] === '18.50' && $dbAfter[2]['d'] === null && $dbAfter[25]['d'] === null
	&& $dbRev() === $dbBefore[1] + 1,
	'applying fills the blank cells as telemetry\'s, keeps a value typed since the dry run, and bumps the plan once (' . json_encode($dbAfter) . ')');
check((int) $a->value("SELECT COUNT(*) FROM audit_log WHERE team_id = :team_id AND entity_type = 'strategy_laps' AND action = 'update' AND changes LIKE '%dash_fuel_used_l%' AND entity_id IN (SELECT id FROM strategy_laps WHERE plan_id = :p)", ['p' => $dbPlan]) === 2,
	'each filled cell is in the audit log');
check($a->value('SELECT dash_fuel_source FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq = 12', ['p' => $dbPlan]) === 'telemetry',
	'a backfilled cell is marked as telemetry\'s, so the fuel anchor counts it as the counter, not a typed reading');
$dbAgain = DashBackfill::run($a, $dbPlan, $dbReadings, true);
check(!in_array('fill', array_column($dbAgain, 'action'), true) && $dbRev() === $dbBefore[1] + 1, 'running it again changes nothing');
$dbOther = null;
try {
	DashBackfill::run($b, $dbPlan, $dbReadings, false);
} catch (\InvalidArgumentException $e) {
	$dbOther = $e->getMessage();
}
check($dbOther !== null, "another team's plan can't be backfilled");


// ── Per-user preferences: the run sheet layout (migration 044) ───────────────
$upCols = array_column(db()->all("SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_prefs'"), 'c');
check(count(array_intersect(['user_id', 'pref_key', 'json', 'updated_at'], $upCols)) === 4, 'user prefs: migration 044 makes user_prefs (user_id, pref_key, json, updated_at)');
$upKey = db()->all("SELECT NON_UNIQUE FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_prefs' AND INDEX_NAME = 'PRIMARY' ORDER BY SEQ_IN_INDEX");
check(count($upKey) === 2 && (int) $upKey[0]['NON_UNIQUE'] === 0, 'user prefs: one row per user and key');

$upMakeUser = function (string $email) use ($teamA): array {
	$uid = Uuid::v7();
	$now = gmdate('Y-m-d H:i:s');
	db()->insert('users', ['id' => $uid, 'email' => $email, 'name' => $email, 'password_hash' => 'x', 'created_at' => $now, 'updated_at' => $now]);
	db()->insert('team_members', ['id' => Uuid::v7(), 'team_id' => $teamA, 'user_id' => $uid, 'role' => 'viewer', 'created_at' => $now, 'updated_at' => $now]);
	$raw = bin2hex(random_bytes(32));
	db()->insert('user_sessions', ['id' => Uuid::v7(), 'user_id' => $uid, 'team_id' => $teamA, 'token_hash' => hash('sha256', $raw), 'ip_address' => '127.0.0.1', 'user_agent' => 't',
		'created_at' => $now, 'last_seen_at' => $now, 'expires_at' => gmdate('Y-m-d H:i:s', time() + 3600)]);
	return [$uid, $raw];
};
[$upU1, $upRaw1] = $upMakeUser('prefs1@example.com');
[$upU2, $upRaw2] = $upMakeUser('prefs2@example.com');

// One simulated request through the whole app: signed in as $raw (or not), with or without the form token.
$upCall = function (string $method, ?string $raw, ?string $body, bool $csrf = true) {
	Auth::reset();
	$_SERVER['HTTP_COOKIE'] = $raw !== null ? 'rw_session=' . $raw : '';
	$server = ['HTTP_ACCEPT' => 'application/json', 'CONTENT_TYPE' => 'application/json'];
	if ($csrf && $raw !== null) {
		$server['HTTP_X_CSRF_TOKEN'] = hash_hmac('sha256', 'csrf|' . hash('sha256', $raw), app_key());
	}
	$req = new Request($method, '/me/prefs/sheet-layout', [], [], $server);
	if ($body !== null) {
		(new ReflectionProperty($req, 'rawBody'))->setValue($req, $body);
	}
	return \RaceWorks\Core\App::handle($req);
};
$upJson = fn ($resp) => json_decode($resp->body, true);
$upSaved = ['preset' => 'custom', 'boxes' => ['race' => true, 'gaps' => false], 'timeline' => false, 'panels' => ['stats' => false], 'columns' => ['notes' => true, 'incl' => false]];

check($upCall('GET', null, null)->status === 401, 'prefs endpoint: signed out is refused');
check(throws(fn () => $upCall('POST', null, json_encode(['layout' => $upSaved]), false)), 'prefs endpoint: signed out can\'t save');
check($upJson($upCall('GET', $upRaw1, null))['layout'] === null, 'prefs endpoint: nothing saved reads as null');
check(throws(fn () => $upCall('POST', $upRaw1, json_encode(['layout' => $upSaved]), false)), 'prefs endpoint: a save without the form token is refused (419)');
check($upCall('POST', $upRaw1, json_encode(['layout' => $upSaved]))->status === 200, 'prefs endpoint: a signed-in user with the token saves (no editor lock needed)');
$upGot = $upJson($upCall('GET', $upRaw1, null))['layout'];
check($upGot['preset'] === 'custom' && $upGot['boxes'] === ['race' => true, 'gaps' => false] && $upGot['timeline'] === false && $upGot['columns']['incl'] === false, 'prefs endpoint: what was saved comes back (' . json_encode($upGot) . ')');
check($upJson($upCall('GET', $upRaw2, null))['layout'] === null, 'prefs endpoint: another user does not see it');
$upCall('POST', $upRaw2, json_encode(['layout' => ['preset' => 'focused']]));
check($upJson($upCall('GET', $upRaw1, null))['layout']['preset'] === 'custom' && $upJson($upCall('GET', $upRaw2, null))['layout']['preset'] === 'focused', 'prefs endpoint: each user keeps their own layout');
$upCall('POST', $upRaw1, json_encode(['layout' => ['preset' => 'dense']]));
check((int) db()->value('SELECT COUNT(*) FROM user_prefs WHERE user_id = :u', ['u' => $upU1]) === 1 && $upJson($upCall('GET', $upRaw1, null))['layout'] === ['preset' => 'dense'], 'prefs endpoint: saving again replaces the row');

// Bad documents and the size limit.
check($upCall('POST', $upRaw1, json_encode(['layout' => ['preset' => 'wild']]))->status === 422, 'prefs endpoint: an unknown preset is refused');
check($upCall('POST', $upRaw1, json_encode(['layout' => ['preset' => 'custom', 'boxes' => ['a b' => true]]]))->status === 422, 'prefs endpoint: a bad key name is refused');
check($upCall('POST', $upRaw1, json_encode(['layout' => ['preset' => 'custom', 'boxes' => ['race' => 'yes']]]))->status === 422, 'prefs endpoint: a non-boolean choice is refused');
check($upCall('POST', $upRaw1, '{"nope":1}')->status === 422 && $upCall('POST', $upRaw1, 'not json')->status === 422, 'prefs endpoint: a body without a layout is refused');
$upBig = ['preset' => 'custom', 'columns' => array_fill_keys(array_map(fn ($i) => 'c' . $i, range(1, 65)), true)];
check($upCall('POST', $upRaw1, json_encode(['layout' => $upBig]))->status === 422, 'prefs endpoint: more than 64 choices in a group is refused');
check($upCall('POST', $upRaw1, json_encode(['layout' => ['preset' => 'dense'], 'pad' => str_repeat('x', 5000)]))->status === 413, 'prefs endpoint: a body over 4 KB is refused');
check($upJson($upCall('GET', $upRaw1, null))['layout'] === ['preset' => 'dense'], 'prefs endpoint: refused saves leave the stored layout alone');
check(\RaceWorks\UserPrefs::clean('other-key', ['preset' => 'dense']) === null, 'prefs: only known keys are stored');

// The routes: any signed-in role, form token required (the defaults).
$upRouter = new \RaceWorks\Core\Router();
(require __DIR__ . '/../src/routes.php')($upRouter);
foreach (['GET', 'POST'] as $m) {
	$route = $upRouter->match(new Request($m, '/me/prefs/sheet-layout'));
	check($route !== null && empty($route['options']['public']) && ($route['options']['csrf'] ?? true) !== false && !isset($route['options']['perm']), "prefs routes: {$m} needs sign-in, any role, and the form token");
}
// The control screen's layout (sheet-screen): versioned, any preset name, dockview's layout inside checked for shape and size only.
$scCall = function (string $method, ?string $raw, ?string $body) {
	Auth::reset();
	$_SERVER['HTTP_COOKIE'] = $raw !== null ? 'rw_session=' . $raw : '';
	$server = ['HTTP_ACCEPT' => 'application/json', 'CONTENT_TYPE' => 'application/json'];
	if ($raw !== null) {
		$server['HTTP_X_CSRF_TOKEN'] = hash_hmac('sha256', 'csrf|' . hash('sha256', $raw), app_key());
	}
	$req = new Request($method, '/me/prefs/sheet-screen', [], [], $server);
	if ($body !== null) {
		(new ReflectionProperty($req, 'rawBody'))->setValue($req, $body);
	}
	return \RaceWorks\Core\App::handle($req);
};
$scDock = ['grid' => ['root' => ['type' => 'branch', 'data' => [['type' => 'leaf', 'data' => ['views' => ['laps'], 'activeView' => 'laps', 'id' => '1'], 'size' => 800]], 'size' => 600], 'width' => 800, 'height' => 600, 'orientation' => 'HORIZONTAL'],
	'panels' => ['laps' => ['id' => 'laps', 'contentComponent' => 'laps', 'title' => 'Lap list']], 'activeGroup' => '1'];
$scFocus = ['cars' => ['01a251ab-dea7-71ac-99df-e668c9daf452' => '44', '01a251ab-deac-739e-9184-6e9629665e06' => '7'], 'set' => 'list', 'list' => ['7', '12']];
$scDoc = ['v' => 1, 'active' => 'timing', 'compact' => true, 'focus' => $scFocus, 'docks' => ['timing' => $scDock]];
check($scCall('GET', null, null)->status === 401, 'screen prefs: signed out is refused');
check($upJson($scCall('GET', $upRaw1, null))['layout'] === null, 'screen prefs: nothing saved reads as null');
check($scCall('POST', $upRaw1, json_encode(['layout' => $scDoc]))->status === 200, 'screen prefs: a layout saves');
check($upJson($scCall('GET', $upRaw1, null))['layout'] === $scDoc, 'screen prefs: it comes back as saved');
check($upJson($upCall('GET', $upRaw1, null))['layout'] === ['preset' => 'dense'], 'screen prefs: kept apart from the long page\'s layout');
check($upJson($scCall('GET', $upRaw2, null))['layout'] === null, 'screen prefs: another user does not see it');
check(\RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'engineer']) === ['v' => 1, 'active' => 'engineer', 'compact' => false, 'docks' => []], 'screen prefs: compact and docks default to off and none, and no focus is kept');
check(\RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'engineer', 'focus' => ['set' => 'near']]) === ['v' => 1, 'active' => 'engineer', 'compact' => false, 'focus' => ['cars' => [], 'set' => 'near', 'list' => []], 'docks' => []], 'screen prefs: a focus with only its set: our car on every sheet, no watch list');
check(\RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'engineer', 'focus' => ['set' => 'near', 'plan' => '01a251ab-dea7-71ac-99df-e668c9daf452', 'car' => '44']])['focus']['cars'] === ['01a251ab-dea7-71ac-99df-e668c9daf452' => '44'], 'screen prefs: a focus saved as one sheet and car reads as that sheet\'s car');
check(\RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'engineer', 'cards' => ['fuel', 'race', 'gaps']]) === ['v' => 1, 'active' => 'engineer', 'compact' => false, 'docks' => [], 'cards' => ['fuel', 'race', 'gaps']], 'screen prefs: the Summary cards keep their order');
check(\RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'engineer', 'cards' => []])['cards'] === [], 'screen prefs: an empty card list (every card hidden) is kept');
// The Driver report's and Stints' extra picks (public/js/extra-picks.js), per event.
$scEv = '01a229e5-92f3-795d-a429-787bf4bc880d';
$scPick = fn ($picks) => \RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'engineer', 'picks' => $picks]);
check(($scPick([$scEv => ['drivers' => ['77|J. Smith', '12|Ana Núñez'], 'cars' => ['77']]])['picks'] ?? null) === [$scEv => ['drivers' => ['77|J. Smith', '12|Ana Núñez'], 'cars' => ['77']]], 'screen prefs: extra drivers (car|name) and cars are kept per event');
check(!array_key_exists('picks', $scPick([$scEv => ['cars' => []]])), 'screen prefs: an event with no picks is not kept');
check($scPick(['not-an-event' => ['cars' => ['77']]]) === null && $scPick([$scEv => ['cars' => ['77', '77']]]) === null && $scPick([$scEv => ['drivers' => ['J. Smith']]]) === null
	&& $scPick([$scEv => ['tires' => ['1']]]) === null && $scPick([$scEv => ['cars' => array_map('strval', range(1, 13))]]) === null, 'screen prefs: picks refused: a bad event id, a repeat, a driver without its car, an unknown kind, over 12');
check(!array_key_exists('cards', \RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'engineer'])), 'screen prefs: no cards saved means the default set');
check(\RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'timing', 'cards' => ['race', 'tires'], 'cardsSeen' => ['race', 'pace', 'tires']])['cardsSeen'] === ['race', 'pace', 'tires'], 'screen prefs: the cards a saved list has been brought up to date with are kept');
$lyDock = ['grid' => ['root' => ['type' => 'leaf', 'data' => ['views' => ['laps']], 'size' => 100], 'width' => 100, 'height' => 100, 'orientation' => 'HORIZONTAL'], 'panels' => ['laps' => ['id' => 'laps', 'contentComponent' => 'laps']]];
$lyScreen = fn (array $extra) => \RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'u1', 'docks' => [], 'layouts' => [array_merge(['id' => 'u1', 'name' => 'Pit stop', 'base' => 'engineer', 'dock' => $lyDock, 'cards' => ['race', 'tires'], 'columns' => ['laps' => ['jugsToFull']], 'summarySized' => true], $extra)]]);
$lyKept = $lyScreen([]);
check($lyKept !== null && $lyKept['layouts'][0]['name'] === 'Pit stop' && $lyKept['layouts'][0]['cards'] === ['race', 'tires'] && $lyKept['layouts'][0]['columns'] === ['laps' => ['jugsToFull']] && $lyKept['layouts'][0]['summarySized'] === true && $lyKept['active'] === 'u1', 'saved layouts: a named layout keeps its dock, cards, columns and the Summary flag');
check($lyScreen(['name' => '']) === null && $lyScreen(['name' => str_repeat('x', 41)]) === null && $lyScreen(['name' => ' padded']) === null && $lyScreen(['name' => "two\nlines"]) === null && $lyScreen(['name' => 'Ok name']) !== null && $lyScreen(['name' => str_repeat('é', 40)]) !== null, 'saved layouts: a name is 1 to 40 characters on one line, not padded');
$vsDoc = fn ($vs) => \RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'engineer', 'docks' => [], 'vs' => $vs]);
check(($vsDoc(['battle' => 'none', 'track-map' => 'class'])['vs'] ?? null) === ['battle' => 'none', 'track-map' => 'class'] && $vsDoc(['battle' => 'screen']) === null && $vsDoc(['Bad Id' => 'near']) === null && $vsDoc(['near']) === null && !isset($vsDoc([])['vs']), 'sheet-screen prefs: each window\'s own vs set is kept; an unknown set or window id refuses the document');
check($lyScreen(['id' => 'x1']) === null && $lyScreen(['id' => 'u']) === null && $lyScreen(['base' => 'Bad Base']) === null && $lyScreen(['dock' => 'no']) === null && $lyScreen(['cards' => ['race', 'race']]) === null && $lyScreen(['columns' => ['laps' => ['bad key']]]) === null && $lyScreen(['summarySized' => 'yes']) === null, 'saved layouts: a bad id, base, dock, card list, column list or flag refuses the whole document');
$lyTwo = fn (array $b) => \RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'engineer', 'docks' => [], 'layouts' => [['id' => 'u1', 'name' => 'Pit stop', 'base' => 'engineer', 'dock' => $lyDock], array_merge(['id' => 'u2', 'name' => 'Quali', 'base' => 'timing', 'dock' => $lyDock], $b)]]);
check($lyTwo([]) !== null && $lyTwo(['name' => 'pit STOP']) === null && $lyTwo(['id' => 'u1']) === null, 'saved layouts: names are unique ignoring case, and so are ids');
$lyMany = fn (int $n) => \RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'engineer', 'docks' => [], 'layouts' => array_map(fn ($i) => ['id' => 'u' . $i, 'name' => 'L' . $i, 'base' => 'engineer', 'dock' => $lyDock], range(1, $n))]);
check($lyMany(20) !== null && count($lyMany(20)['layouts']) === 20 && $lyMany(21) === null, 'saved layouts: at most 20');
check(\RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'engineer', 'docks' => [], 'mine' => ['engineer' => ['dock' => $lyDock, 'cards' => ['race']]]])['mine']['engineer']['cards'] === ['race']
	&& \RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'engineer', 'docks' => [], 'mine' => ['engineer' => ['dock' => 'x']]]) === null, 'saved layouts: a person\'s own version of a built-in keeps its dock and cards, and must have a dock');
check(\RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'engineer', 'docks' => [], 'built' => ['engineer' => 'a1b2c3d4']])['built'] === ['engineer' => 'a1b2c3d4'], 'screen prefs: the preset fingerprints are kept');
check(\RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'engineer', 'docks' => [], 'built' => ['engineer' => 'not-a-hash']]) === null && \RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'engineer', 'docks' => [], 'built' => ['Bad Id' => 'a1b2c3d4']]) === null && \RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'engineer', 'docks' => [], 'built' => ['a1b2c3d4']]) === null, 'screen prefs: a bad fingerprint, name or list is refused');
ob_start();
help_begin();
echo '<p>inside</p>';
help_end('lint-probe');
$helpOut = (string) ob_get_clean();
check($helpOut === '<div class="rw-help-src" hidden data-help="lint-probe"><div class="rw-help-body"><p>inside</p></div></div>', 'help blocks: help_begin()...help_end() keeps exactly what was echoed, hidden in the window until its "?" opens it');
ob_start();
help_begin();
echo '<p>x</p>';
help_end('part-probe', 'laps');
check(strpos((string) ob_get_clean(), '<div class="rw-help-src" hidden data-help="part-probe" data-window-part="laps">') === 0, 'help blocks: a block can belong to a window, so it moves with it whole');
check(\RaceWorks\UserPrefs::clean('sheet-help', ['v' => 1, 'all' => false, 'open' => []]) === null, 'help prefs: help keeps no saved state any more');
check(\RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'timing', 'cardsSeen' => ['race', 'race']]) === null, 'screen prefs: cardsSeen with a repeat is refused');
check(\RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'timing', 'cardsSeen' => 'race']) === null, 'screen prefs: cardsSeen that is not a list is refused');
check(\RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'timing', 'columns' => ['laps' => ['tires', 'notes'], 'other' => []]])['columns'] === ['laps' => ['tires', 'notes']], 'screen prefs: the hidden lap table columns are kept per window, empty lists dropped');
check(!array_key_exists('columns', \RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'timing', 'columns' => []])), 'screen prefs: no hidden columns means today\'s columns');
foreach (['a list' => ['tires'], 'a window id that is not an id' => ['Laps!' => ['tires']], 'columns not a list' => ['laps' => 'tires'], 'a repeat' => ['laps' => ['tires', 'tires']], 'a bad key' => ['laps' => ['ti res']], 'a key that is not a string' => ['laps' => [1]], 'over 40 columns' => ['laps' => array_map(fn ($i) => 'c' . $i, range(1, 41))], 'over 8 windows' => array_combine(array_map(fn ($i) => 'w' . $i, range(1, 9)), array_fill(0, 9, ['tires']))] as $why => $bad) {
	check(\RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'timing', 'columns' => $bad]) === null, 'screen prefs: columns refused, ' . $why);
}
check(\RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'timing', 'sized' => ['timing', 'engineer']])['sized'] === ['timing', 'engineer'], 'screen prefs: the layouts whose Summary was sized by hand are kept');
foreach (['not a list' => ['timing' => true], 'a repeat' => ['timing', 'timing'], 'a bad id' => ['Timing!'], 'not a string' => [1]] as $why => $bad) {
	check(\RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'timing', 'sized' => $bad]) === null, 'screen prefs: sized refused, ' . $why);
}
check(\RaceWorks\UserPrefs::clean('sheet-layout', ['preset' => 'custom', 'boxOrder' => ['gaps', 'race'], 'boxes' => ['race' => true]])['boxOrder'] === ['gaps', 'race'], 'long page prefs: the box order is kept');
foreach ([
	'cards that are not a list' => ['race' => true],
	'a card id that is not a string' => [7],
	'a card id with a space' => ['a b'],
	'a card id that is empty' => [''],
	'a card id that is too long' => [str_repeat('a', 33)],
	'a repeated card id' => ['race', 'fuel', 'race'],
	'over 16 cards' => array_map(fn ($i) => 'c' . $i, range(1, 17)),
] as $why => $bad) {
	check(\RaceWorks\UserPrefs::clean('sheet-screen', ['v' => 1, 'active' => 'timing', 'cards' => $bad]) === null, 'screen prefs: refused, ' . $why);
	check(\RaceWorks\UserPrefs::clean('sheet-layout', ['preset' => 'custom', 'boxOrder' => $bad]) === null, 'long page prefs: box order refused, ' . $why);
}
// Tire pressures fold state ("sheet-folds" prefs).
$tfPlan = '01a251ab-dea7-71ac-99df-e668c9daf452';
$tfLap = '01a251ab-dea7-71ac-99df-000000000001';
$tfSections = ['start' => false, 'stop:first' => true, 'stop:' . $tfLap => false];
$tfClean = \RaceWorks\UserPrefs::clean('sheet-folds', [$tfPlan => $tfSections]);
check($tfClean !== null && $tfClean === [$tfPlan => $tfSections], 'tire folds: a sheet\'s sections are kept');
check(\RaceWorks\UserPrefs::clean('sheet-folds', []) === [], 'tire folds: none chosen is an empty document');
check(\RaceWorks\UserPrefs::clean('sheet-layout', ['preset' => 'dense', 'tireFolds' => [$tfPlan => $tfSections]]) === ['preset' => 'dense'], 'tire folds: not part of the layout document');
foreach ([
	'a sheet id that is not an id' => ['not-a-sheet' => ['start' => true]],
	'an unknown section' => [$tfPlan => ['stop:nope' => true]],
	'a section that is not a bool' => [$tfPlan => ['start' => 'yes']],
	'sections that are not a map' => [$tfPlan => 'start'],
	'over 8 sheets' => array_combine(array_map(fn ($i) => sprintf('01a251ab-dea7-71ac-99df-%012d', $i), range(1, 9)), array_fill(0, 9, ['start' => true])),
	'over 16 sections' => [$tfPlan => array_combine(array_map(fn ($i) => sprintf('stop:01a251ab-dea7-71ac-99df-%012d', $i), range(1, 17)), array_fill(0, 17, true))],
] as $why => $bad) {
	check(\RaceWorks\UserPrefs::clean('sheet-folds', $bad) === null, 'tire folds: refused, ' . $why);
}
$tfFull = array_combine(array_map(fn ($i) => sprintf('01a251ab-dea7-71ac-99df-%012d', $i), range(1, 8)), array_fill(0, 8, array_combine(array_map(fn ($i) => sprintf('stop:01a251ab-dea7-71ac-99df-%012d', $i), range(1, 16)), array_fill(0, 16, true))));
$tfFullDoc = \RaceWorks\UserPrefs::clean('sheet-folds', $tfFull);
check($tfFullDoc !== null && strlen((string) json_encode($tfFullDoc)) <= \RaceWorks\UserPrefs::maxBytes('sheet-folds'), 'tire folds: the most that is accepted fits the prefs size limit');
check($scCall('POST', $upRaw1, json_encode(['layout' => ['v' => 1, 'active' => 'timing', 'cards' => ['race', 'race']]]))->status === 422, 'screen prefs endpoint: a repeated card is refused (422)');
$scMany = array_combine(array_map(fn ($i) => sprintf('01a251ab-dea7-71ac-99df-%012d', $i), range(1, 21)), array_map('strval', range(1, 21)));
foreach ([
	'another version' => ['v' => 2, 'active' => 'timing'],
	'no version' => ['active' => 'timing'],
	'a bad preset name' => ['v' => 1, 'active' => 'Time ing'],
	'a non-boolean compact' => ['v' => 1, 'active' => 'timing', 'compact' => 'yes'],
	'a dock that is not an object' => ['v' => 1, 'active' => 'timing', 'docks' => ['timing' => 'x']],
	'a bad dock name' => ['v' => 1, 'active' => 'timing', 'docks' => ['../x' => $scDock]],
	'too many docks' => ['v' => 1, 'active' => 'timing', 'docks' => array_fill_keys(array_map(fn ($i) => 'p' . $i, range(1, 33)), $scDock)],
	'a long string' => ['v' => 1, 'active' => 'timing', 'docks' => ['timing' => ['panels' => ['x' => str_repeat('y', 501)]]]],
	'a focus that is not an object' => ['v' => 1, 'active' => 'timing', 'focus' => 'near'],
	'an unknown comparison set' => ['v' => 1, 'active' => 'timing', 'focus' => ['set' => 'everyone']],
	'a focus car that is not a car number' => ['v' => 1, 'active' => 'timing', 'focus' => ['set' => 'near', 'car' => '<b>']],
	'a focus sheet that is not an id' => ['v' => 1, 'active' => 'timing', 'focus' => ['set' => 'near', 'plan' => '../x']],
	'a focus car map that is not a map' => ['v' => 1, 'active' => 'timing', 'focus' => ['set' => 'near', 'cars' => ['44']]],
	'a focus car map keyed by something other than a sheet' => ['v' => 1, 'active' => 'timing', 'focus' => ['set' => 'near', 'cars' => ['../x' => '44']]],
	'a focus car map with a bad car' => ['v' => 1, 'active' => 'timing', 'focus' => ['set' => 'near', 'cars' => ['01a251ab-dea7-71ac-99df-e668c9daf452' => '<b>']]],
	'focus cars for over 20 sheets' => ['v' => 1, 'active' => 'timing', 'focus' => ['set' => 'near', 'cars' => $scMany]],
	'a watch list entry that is not a car number' => ['v' => 1, 'active' => 'timing', 'focus' => ['set' => 'list', 'list' => ['7', 'x y']]],
	'a watch list over 20 cars' => ['v' => 1, 'active' => 'timing', 'focus' => ['set' => 'list', 'list' => array_map('strval', range(1, 21))]],
	'nesting past 32 levels' => ['v' => 1, 'active' => 'timing', 'docks' => ['timing' => array_reduce(range(1, 40), fn ($c) => ['a' => $c], [])]],
] as $why => $bad) {
	check(\RaceWorks\UserPrefs::clean('sheet-screen', $bad) === null, 'screen prefs: refused, ' . $why);
}
check($scCall('POST', $upRaw1, json_encode(['layout' => ['v' => 2, 'active' => 'timing']]))->status === 422, 'screen prefs endpoint: a bad document is refused (422)');
$scBig = ['v' => 1, 'active' => 'timing', 'docks' => ['timing' => ['panels' => array_fill_keys(array_map(fn ($i) => 'w' . $i, range(1, 700)), str_repeat('z', 400))]]];
check(strlen(json_encode(['layout' => $scBig])) > 245760 && $scCall('POST', $upRaw1, json_encode(['layout' => $scBig]))->status === 413, 'screen prefs endpoint: a body over 240 KB is refused');
check($upJson($scCall('GET', $upRaw1, null))['layout'] === $scDoc, 'screen prefs endpoint: refused saves leave the stored layout alone');
foreach (['GET', 'POST'] as $m) {
	$route = $upRouter->match(new Request($m, '/me/prefs/sheet-screen'));
	check($route !== null && empty($route['options']['public']) && ($route['options']['csrf'] ?? true) !== false && !isset($route['options']['perm']), "screen prefs routes: {$m} needs sign-in, any role, and the form token");
}

// Deleting a login takes its preferences with it.
db()->run('DELETE FROM users WHERE id = :u', ['u' => $upU2]);
check((int) db()->value('SELECT COUNT(*) FROM user_prefs WHERE user_id = :u', ['u' => $upU2]) === 0, 'user prefs: deleting a login deletes its preferences');
Auth::reset();
$_SERVER['HTTP_COOKIE'] = '';
Auth::useTeamForDisplay(db()->one('SELECT * FROM teams WHERE id = :id', ['id' => $teamA]));

// ── Track sectors and corners (migration 046, src/TrackSectors.php, /api/tracks) ──
use RaceWorks\TrackCorners;
use RaceWorks\TrackSectors;

check((int) db()->value("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = :d AND table_name IN ('track_sector_marks', 'track_corners')", ['d' => $name]) === 2, 'sectors: migration 046 creates the marks and corners tables');
$tsTrack = $a->insert('tracks', ['name' => 'Circuit of the Americas', 'short_name' => 'COTA', 'timezone' => 'America/Chicago']);
$tsTrackNoMap = $a->insert('tracks', ['name' => 'Nowhere Raceway', 'timezone' => 'America/Chicago']);
$tsOutline = TrackMap::bundledByName(['COTA']);
$tsFlat = TrackSectors::flatten($tsOutline);
check($tsFlat !== null && $tsFlat['length'] > 5000 && $tsFlat['length'] < 6500, 'sectors: the bundled COTA outline is about 5.5 km round');
check(TrackSectors::flatten([[1.0, 2.0], [1.0, 2.1]]) === null, 'sectors: fewer than 3 outline points has no length');

// The point a fraction of the lap round, as the editor would click it (a little off the line).
$tsAt = function (float $frac, float $offLat = 0.00003) use ($tsFlat) {
	$d = $frac * $tsFlat['length'];
	$pts = $tsFlat['pts'];
	for ($i = count($pts) - 1; $i >= 0; $i--) {
		if ($tsFlat['cum'][$i] <= $d) {
			$j = ($i + 1) % count($pts);
			$segEnd = $i === count($pts) - 1 ? $tsFlat['length'] : $tsFlat['cum'][$i + 1];
			$t = ($d - $tsFlat['cum'][$i]) / ($segEnd - $tsFlat['cum'][$i]);
			$x = $pts[$i][0] + ($pts[$j][0] - $pts[$i][0]) * $t;
			$y = $pts[$i][1] + ($pts[$j][1] - $pts[$i][1]) * $t;
			return ['lat' => $tsFlat['lat0'] + $y / 111320 + $offLat, 'lon' => $tsFlat['lon0'] + $x / (111320 * $tsFlat['k'])];
		}
	}
};
$tsP = TrackSectors::project($tsFlat, $tsAt(0.4)['lat'], $tsAt(0.4)['lon']);
check(abs($tsP['m'] / $tsFlat['length'] - 0.4) < 0.002 && $tsP['offset_m'] < 5, 'sectors: a click near the line projects to its distance along the lap');
$tsSnap = TrackSectors::project($tsFlat, $tsP['lat'], $tsP['lon']);
check(abs($tsSnap['m'] - $tsP['m']) < 0.01 && $tsSnap['offset_m'] < 0.01, 'sectors: a snapped point projects onto itself');
$tsLine = TrackSectors::project($tsFlat, $tsOutline[0][0], $tsOutline[0][1]);
check($tsLine['m'] < 0.01 || $tsFlat['length'] - $tsLine['m'] < 0.01, 'sectors: the start/finish line is distance 0');

// Saving: out of order, with names, snapped, replacing what was there.
$tsDoc = ['boundaries' => [
	['name' => 'Back straight', 'lat' => $tsAt(0.66)['lat'], 'lon' => $tsAt(0.66)['lon']],
	['name' => '', 'lat' => $tsAt(0.33)['lat'], 'lon' => $tsAt(0.33)['lon']],
], 'corners' => [
	['number' => 2, 'name' => 'Esses', 'lat' => $tsAt(0.1)['lat'], 'lon' => $tsAt(0.1)['lon'], 'confirmed' => true],
	['number' => 1, 'name' => ' ', 'lat' => $tsAt(0.05)['lat'], 'lon' => $tsAt(0.05)['lon'], 'confirmed' => false],
]];
$tsNow = 1_800_000_000_000;
check(TrackSectors::save($a, $a->find('tracks', $tsTrack), $tsDoc, $tsNow) === [], 'sectors: a valid set saves');
$tsFull = TrackSectors::document($a, $a->find('tracks', $tsTrack), $tsNow, false);
check(count($tsFull['boundaries']) === 2 && $tsFull['boundaries'][0]['n'] === 1 && $tsFull['boundaries'][0]['distance_m'] < $tsFull['boundaries'][1]['distance_m'], 'sectors: boundaries come back in lap order whatever order they were placed in');
check(abs($tsFull['boundaries'][0]['frac'] - 0.33) < 0.003 && abs($tsFull['boundaries'][1]['frac'] - 0.66) < 0.003 && $tsFull['boundaries'][0]['name'] === null && $tsFull['boundaries'][1]['name'] === 'Back straight', 'sectors: distances are worked out from the outline, a blank name is null');
check(count($tsFull['sectors']) === 3 && $tsFull['sectors'][0]['start_m'] === 0.0 && $tsFull['sectors'][2]['end_m'] === $tsFull['length_m'], 'sectors: two boundaries make three sectors from the line round to the line');
check(abs(array_sum(array_column($tsFull['sectors'], 'length_m')) - $tsFull['length_m']) < 0.2 && abs(array_sum(array_column($tsFull['sectors'], 'share')) - 1) < 0.001, 'sectors: the sectors add up to the lap');
check($tsFull['boundaries'][0]['frac'] === round($tsFull['boundaries'][0]['distance_m'] / $tsFull['length_m'], 6) || abs($tsFull['boundaries'][0]['frac'] - $tsFull['boundaries'][0]['distance_m'] / $tsFull['length_m']) < 1e-4, 'sectors: frac is distance over the lap length');
$tsSnapped = TrackSectors::project($tsFlat, (float) $tsFull['boundaries'][0]['lat'], (float) $tsFull['boundaries'][0]['lon']);
check($tsSnapped['offset_m'] < 0.5, 'sectors: a saved boundary sits on the outline (snapped when placed)');
check(count($tsFull['corners']) === 2 && $tsFull['corners'][0]['number'] === 1 && $tsFull['corners'][0]['name'] === null && $tsFull['corners'][1]['name'] === 'Esses', 'sectors: corners come back in lap order with blank names null');
check(count(TrackSectors::document($a, $a->find('tracks', $tsTrack), $tsNow, true)['corners']) === 1, 'sectors: only confirmed corners are served on air');
check(count($tsFull['outline']) <= 400 && $tsFull['outline_source'] === 'bundled' && $tsFull['slug'] === 'cota', 'sectors: the document carries the outline (at most 400 points) and the track slug');

// A sector's name belongs to the boundary that closes it (the last one to the track), so another line never renames a stretch.
$tsPt0 = fn (float $frac) => ['lat' => $tsAt($frac)['lat'], 'lon' => $tsAt($frac)['lon']];
$tsNm = fn (array $marks, ?string $last) => ['boundaries' => array_map(fn ($m) => $tsPt0($m[0]) + ['sector_name' => $m[1]], $marks), 'last_sector_name' => $last];
check(TrackSectors::save($a, $a->find('tracks', $tsTrack), $tsNm([[0.66, 'B'], [0.33, ' A ']], 'C'), $tsNow) === [], 'sectors: named sectors save');
$tsNamed = TrackSectors::document($a, $a->find('tracks', $tsTrack), $tsNow, false);
check(array_column($tsNamed['sectors'], 'name') === ['A', 'B', 'C'] && $tsNamed['sector_names'] === ['A', 'B', 'C'], 'sectors: names follow lap order whatever order the lines were sent in; sector_names is the same list');
$tsIds = array_column($tsNamed['boundaries'], 'id');
$tsSplit = $tsNm([[0.15, ''], [0.33, 'A'], [0.66, 'B']], 'C');
$tsSplit['boundaries'][1]['id'] = $tsIds[0];
check(TrackSectors::save($a, $a->find('tracks', $tsTrack), $tsSplit, $tsNow) === [], 'sectors: a line added inside the first sector saves');
$tsSplitDoc = TrackSectors::document($a, $a->find('tracks', $tsTrack), $tsNow, false);
check(array_column($tsSplitDoc['sectors'], 'name') === [null, 'A', 'B', 'C'], 'sectors: splitting a sector leaves the new piece unnamed and every other name on its own stretch');
check(TrackSectors::save($a, $a->find('tracks', $tsTrack), $tsNm([[0.15, ''], [0.33, 'A'], [0.66, 'B']], null), $tsNow) === [] && TrackSectors::document($a, $a->find('tracks', $tsTrack), $tsNow, false)['sector_names'] === [null, 'A', 'B'], 'sectors: no last name, trailing nulls are left off sector_names');
check(TrackSectors::save($a, $a->find('tracks', $tsTrack), $tsDoc, $tsNow) === [] && array_column(TrackSectors::document($a, $a->find('tracks', $tsTrack), $tsNow, false)['sectors'], 'name') === [null, null, null], 'sectors: saving without names clears them');

// Validation: nothing is written when anything is wrong.
$tsBefore = TrackSectors::document($a, $a->find('tracks', $tsTrack), $tsNow, false);
$tsTry = fn (array $doc) => TrackSectors::save($a, $a->find('tracks', $tsTrack), $doc, $tsNow);
check($tsTry(['boundaries' => [['lat' => $tsAt(0.5)['lat'], 'lon' => $tsAt(0.5)['lon']], ['lat' => $tsAt(0.5, 0.00001)['lat'], 'lon' => $tsAt(0.5)['lon']]]]) !== [], 'sectors: two boundaries on the same spot are refused');
check($tsTry(['boundaries' => [['lat' => $tsOutline[0][0], 'lon' => $tsOutline[0][1]]]]) !== [], 'sectors: a boundary on the start/finish line is refused (it is the implicit first one)');
check($tsTry(['boundaries' => [['lat' => 'x', 'lon' => 1]]]) !== [] && $tsTry(['boundaries' => [['lat' => 95, 'lon' => 1]]]) !== [], 'sectors: a boundary with no usable position is refused');
check($tsTry(['corners' => [['number' => 3, 'lat' => 30.1, 'lon' => -97.6], ['number' => 3, 'lat' => 30.2, 'lon' => -97.6]]]) !== [], 'sectors: two corners with one number are refused');
check($tsTry(['corners' => [['number' => 0, 'lat' => 30.1, 'lon' => -97.6]]]) !== [] && $tsTry(['corners' => [['number' => 'x', 'lat' => 30.1, 'lon' => -97.6]]]) !== [], 'sectors: a corner number must be a whole number from 1');
check($tsTry(['boundaries' => array_fill(0, 31, ['lat' => 30.1, 'lon' => -97.6])]) !== [] && $tsTry(['boundaries' => 'x']) !== [], 'sectors: too many boundaries, or not a list, is refused');
$tsM = fn (float $m) => $tsAt($m / $tsFlat['length']);
$tsPt = fn (array $p) => ['lat' => $p['lat'], 'lon' => $p['lon']];
check($tsTry(['boundaries' => [$tsPt($tsM(20))]]) !== [] && $tsTry(['boundaries' => [$tsPt($tsM($tsFlat['length'] - 20))]]) !== [], 'sectors: a boundary 20 m from the line, either side, is refused (the bridge needs 30 m)');
check($tsTry(['boundaries' => [$tsPt($tsM(1000)), $tsPt($tsM(1025))]]) !== [], 'sectors: two boundaries 25 m apart are refused');
check($tsTry(['boundaries' => [$tsPt($tsM(1000)), $tsPt($tsM(1040))]]) === [], 'sectors: boundaries 40 m apart, and 1 km from the line, save');
check(TrackSectors::document($a, $a->find('tracks', $tsTrack), $tsNow, false) !== $tsBefore, 'sectors: (that save changed the stored set)');
$tsTry($tsDoc);
$tsBefore = TrackSectors::document($a, $a->find('tracks', $tsTrack), $tsNow, false);
check(TrackSectors::document($a, $a->find('tracks', $tsTrack), $tsNow, false) === $tsBefore, 'sectors: a refused save leaves what was stored');

// Two editors: a save carrying a stale version is refused and changes nothing.
$tsV1 = TrackSectors::version($a, $a->find('tracks', $tsTrack));
check($tsTry($tsDoc + ['version' => $tsV1]) === [], 'sectors: a save with the current version goes through');
$tsTry(['boundaries' => [$tsPt($tsM(1000))]]);
$tsV2 = TrackSectors::version($a, $a->find('tracks', $tsTrack));
check($tsV2 !== $tsV1, 'sectors: the version moves when the stored set does');
check($tsTry($tsDoc + ['version' => $tsV1]) === [TrackSectors::CONFLICT] && TrackSectors::version($a, $a->find('tracks', $tsTrack)) === $tsV2, 'sectors: a save with an out-of-date version is refused and writes nothing');
$tsTry($tsDoc);
check($tsTry(['boundaries' => [], 'corners' => []]) === [] && TrackSectors::document($a, $a->find('tracks', $tsTrack), $tsNow, false)['sectors'][0]['share'] === 1.0, 'sectors: saving nothing clears them, leaving one sector, the whole lap');
$tsTry($tsDoc);
// The version is checked under a lock on the track row: while another connection holds it, a save waits (here: times out) instead of passing the check.
$tsOther = new \RaceWorks\Core\Db($host, 3306, $name, $user, $pass);
$tsOther->pdo()->beginTransaction();
$tsOther->all('SELECT id FROM tracks WHERE id = :t FOR UPDATE', ['t' => $tsTrack]);
db()->run('SET SESSION innodb_lock_wait_timeout = 1');
$tsBlocked = false;
try {
	$tsTry($tsDoc + ['version' => TrackSectors::version($a, $a->find('tracks', $tsTrack))]);
} catch (\Throwable $e) {
	$tsBlocked = str_contains($e->getMessage(), 'Lock wait timeout');
}
$tsOther->pdo()->rollBack();
db()->run('SET SESSION innodb_lock_wait_timeout = 50');
check($tsBlocked, 'sectors: save locks the track row before it checks the version');

// A row id from the editor is kept when free; one already held (by this or another team) is never reused.
$tsMine = $a->value('SELECT id FROM track_sector_marks WHERE team_id = :team_id AND track_id = :t LIMIT 1', ['t' => $tsTrack]);
$tsTheirs = $b->insert('tracks', ['name' => 'B track', 'timezone' => 'Europe/London']);
$b->insert('track_sector_marks', ['id' => '01a2aaaa-0000-7000-8000-000000000001', 'track_id' => $tsTheirs, 'lat' => 1, 'lon' => 1], false);
check($tsTry(['boundaries' => [['id' => '01a2aaaa-0000-7000-8000-000000000001', 'lat' => $tsAt(0.4)['lat'], 'lon' => $tsAt(0.4)['lon']]]]) === [] && (int) $b->value('SELECT COUNT(*) FROM track_sector_marks WHERE team_id = :team_id') === 1 && $a->value('SELECT COUNT(*) FROM track_sector_marks WHERE team_id = :team_id AND track_id = :t', ['t' => $tsTrack]) == 1, 'sectors: an id another team already holds is not reused, and its row is untouched');
check($tsTry(['boundaries' => [['id' => '01a2bbbb-0000-7000-8000-000000000002', 'lat' => $tsAt(0.4)['lat'], 'lon' => $tsAt(0.4)['lon']]]]) === [] && $a->value('SELECT id FROM track_sector_marks WHERE team_id = :team_id AND track_id = :t', ['t' => $tsTrack]) === '01a2bbbb-0000-7000-8000-000000000002', 'sectors: a free id from the editor is kept');
$tsTry($tsDoc);

// A track with no outline yet: stored as placed, no distances.
check(TrackSectors::save($a, $a->find('tracks', $tsTrackNoMap), ['boundaries' => [['lat' => 30.1, 'lon' => -97.6], ['lat' => 30.2, 'lon' => -97.5]]], $tsNow) === [], 'sectors: a track with no outline still saves its marks');
$tsNoMap = TrackSectors::document($a, $a->find('tracks', $tsTrackNoMap), $tsNow, true);
check($tsNoMap['outline'] === null && $tsNoMap['length_m'] === null && $tsNoMap['sectors'] === [] && $tsNoMap['boundaries'][0]['distance_m'] === null, 'sectors: with no outline there are no distances or sectors');

// Team isolation.
check($b->find('tracks', $tsTrack) === null && TrackSectors::find($b, $tsTrack) === null && TrackSectors::find($b, 'cota') === null, 'sectors: another team cannot find the track by id or slug');
check((int) $b->value('SELECT COUNT(*) FROM track_sector_marks WHERE team_id = :team_id AND track_id = :t', ['t' => $tsTrack]) === 0, 'sectors: team B sees none of team A\'s marks');
check(TrackSectors::find($a, 'cota')['id'] === $tsTrack && TrackSectors::find($a, 'Circuit of the Americas')['id'] === $tsTrack && TrackSectors::find($a, $tsTrack)['id'] === $tsTrack && TrackSectors::find($a, 'nope') === null, 'sectors: a track is found by id, short-name slug or name slug');

// The API and the editor's routes, through the whole app.
$tsUser = function (string $role, string $email) use ($teamA) {
	$uid = Uuid::v7();
	$now = gmdate('Y-m-d H:i:s');
	db()->insert('users', ['id' => $uid, 'email' => $email, 'name' => $email, 'password_hash' => 'x', 'created_at' => $now, 'updated_at' => $now]);
	db()->insert('team_members', ['id' => Uuid::v7(), 'team_id' => $teamA, 'user_id' => $uid, 'role' => $role, 'created_at' => $now, 'updated_at' => $now]);
	$raw = bin2hex(random_bytes(32));
	db()->insert('user_sessions', ['id' => Uuid::v7(), 'user_id' => $uid, 'team_id' => $teamA, 'token_hash' => hash('sha256', $raw), 'ip_address' => '127.0.0.1', 'user_agent' => 't',
		'created_at' => $now, 'last_seen_at' => $now, 'expires_at' => gmdate('Y-m-d H:i:s', time() + 3600)]);
	return $raw;
};
$tsViewer = $tsUser('viewer', 'ts-viewer@example.com');
$tsEngineer = $tsUser('engineer', 'ts-eng@example.com');

$tsCall = function (string $method, string $path, ?string $session, ?string $key = null, ?string $body = null, array $query = []) {
	Auth::reset();
	$_SERVER['HTTP_COOKIE'] = $session !== null ? 'rw_session=' . $session : '';
	$server = ['HTTP_ACCEPT' => 'application/json', 'CONTENT_TYPE' => 'application/json'];
	if ($key !== null) {
		$server['HTTP_X_PODIUM_TAP_KEY'] = $key;
	}
	if ($session !== null && $method === 'POST') {
		$server['HTTP_X_CSRF_TOKEN'] = hash_hmac('sha256', 'csrf|' . hash('sha256', $session), app_key());
	}
	$req = new Request($method, $path, $query, [], $server);
	if ($body !== null) {
		(new ReflectionProperty($req, 'rawBody'))->setValue($req, $body);
	}
	try {
		return \RaceWorks\Core\App::handle($req);
	} catch (\RaceWorks\Core\HttpException $e) {
		return \RaceWorks\Core\Response::error($e->getMessage(), $e->status);
	}
};
$tsJ = fn ($r) => json_decode($r->body, true);

// A part's status reads the same on every garage page: a retired part still in a set is retired on the set too.
$psType = $a->insert('part_types', ['name' => 'PS tire', 'category' => 'tire']);
$psPart = $a->insert('parts', ['part_type_id' => $psType, 'serial' => 'PS-1', 'initial_km' => 0, 'retired_on' => '2026-11-30']);
$psSet = $a->insert('part_sets', ['part_type_id' => $psType, 'name' => 'PS set']);
$a->insert('part_set_members', ['set_id' => $psSet, 'part_id' => $psPart, 'slot' => 'FL', 'joined_at' => Time::nowUtc()]);
$psPage = fn (string $path) => (string) $tsCall('GET', $path, $tsEngineer)->body;
check(str_contains($psPage('/sets/' . $psSet), 'st-retired') && !str_contains($psPage('/sets/' . $psSet), 'st-spare'), 'part status: a retired part in a set shows Retired on the set page');
check(str_contains($psPage('/parts/' . $psPart), 'Retired Nov 30, 2026'), 'part status: the part page gives the retired date');

$tsApi = $tsCall('GET', '/api/tracks/cota.json', null, $rawKeyA);
$tsDocApi = $tsJ($tsApi);
check($tsApi->status === 200 && $tsDocApi['v'] === 1 && $tsDocApi['slug'] === 'cota' && $tsDocApi['id'] === $tsTrack, 'api: the bridge key reads a track by slug');
check(array_keys($tsDocApi) === ['v', 'id', 'slug', 'name', 'short_name', 'outline', 'outline_source', 'length_m', 'boundaries', 'sectors', 'sector_names', 'corners', 'predicted_corners'], 'api: the document has exactly the contracted keys, in order');
check(array_keys($tsDocApi['boundaries'][0]) === ['n', 'id', 'name', 'lat', 'lon', 'distance_m', 'frac'] && array_keys($tsDocApi['sectors'][0]) === ['n', 'name', 'start_m', 'end_m', 'length_m', 'share'] && array_keys($tsDocApi['corners'][0]) === ['id', 'number', 'name', 'confirmed', 'lat', 'lon', 'distance_m', 'frac'], 'api: boundary, sector and corner objects have the contracted keys');
check(count($tsDocApi['corners']) === 1 && $tsDocApi['corners'][0]['confirmed'] === true && $tsDocApi['corners'][0]['number'] === 2, 'api: only confirmed corners are served');
check($tsJ($tsCall('GET', '/api/tracks/' . $tsTrack . '.json', null, $rawKeyA)) === $tsDocApi, 'api: by id is the same document as by slug');
check($tsCall('GET', '/api/tracks/cota.json', $tsViewer)->status === 200 && $tsJ($tsCall('GET', '/api/tracks/cota.json', $tsViewer)) === $tsDocApi, 'api: a signed-in viewer reads it too');
check($tsCall('GET', '/api/tracks/cota.json', null)->status === 401, 'api: no key and no sign-in is 401');
check($tsCall('GET', '/api/tracks/cota.json', null, 'rwt_wrong')->status === 401 && $tsCall('GET', '/api/tracks/cota.json', null, $rawKeyOld)->status === 401, 'api: an unknown or revoked key is 401');
check($tsCall('GET', '/api/tracks/cota.json', $tsViewer, 'rwt_wrong')->status === 401, 'api: a bad key is not rescued by a session');
$tsRawB = Keys::newKey();
$b->insert('telemetry_keys', ['name' => 'B', 'key_hash' => Keys::keyHash($tsRawB)], false);
check($tsCall('GET', '/api/tracks/cota.json', null, $tsRawB)->status === 404 && $tsCall('GET', '/api/tracks/' . $tsTrack . '.json', null, $tsRawB)->status === 404, 'api: another team\'s key gets 404 for our track');
check($tsCall('GET', '/api/tracks/nope.json', null, $rawKeyA)->status === 404, 'api: an unknown track is 404');
$tsList = $tsJ($tsCall('GET', '/api/tracks.json', null, $rawKeyA));
$tsListed = array_column($tsList['tracks'], null, 'slug');
check($tsListed['cota']['boundaries'] === 2 && $tsListed['cota']['corners'] === 1 && count(array_filter($tsList['tracks'], fn ($t) => $t['id'] === $trackB)) === 0, 'api: the track list counts boundaries and confirmed corners, for this team only');

// Corners predicted from the outline: served while nothing is stored, replaced once a person saves any.
$tsCota = json_decode(file_get_contents(__DIR__ . '/fixtures/cota-corners.json'), true);
$tsPredTrack = $a->insert('tracks', ['name' => 'Austin', 'timezone' => 'America/Chicago']);
$tsPredDoc = $tsJ($tsCall('GET', '/api/tracks/austin.json', null, $rawKeyA));
check($tsPredDoc['corners'] === [], 'predicted corners: a track with none stored serves no confirmed corners (the bridge\'s list is unchanged)');
check(count($tsPredDoc['predicted_corners']) === count($tsCota['corners']) && count($tsPredDoc['predicted_corners']) >= 14 && count($tsPredDoc['predicted_corners']) <= 22, 'predicted corners: the bundled COTA outline gives the detected corners');
check(array_column($tsPredDoc['predicted_corners'], 'number') === range(1, count($tsPredDoc['predicted_corners'])) && array_column($tsPredDoc['predicted_corners'], 'distance_m') === array_column($tsCota['corners'], 'distance_m'), 'predicted corners: numbered in lap order from the line, the same places as the detection fixture');
check(array_keys($tsPredDoc['predicted_corners'][0]) === ['number', 'name', 'predicted', 'confirmed', 'lat', 'lon', 'distance_m', 'frac', 'turn_deg'] && $tsPredDoc['predicted_corners'][0]['predicted'] === true && $tsPredDoc['predicted_corners'][0]['confirmed'] === false, 'predicted corners: each is marked predicted, not confirmed');
check($tsPredDoc['predicted_corners'][0]['distance_m'] > 300 && $tsPredDoc['predicted_corners'][0]['distance_m'] < 450 && $tsPredDoc['predicted_corners'][0]['turn_deg'] > 100, 'predicted corners: turn 1 is the big left after the climb, about 360 m in');
$tsPredOutline = TrackMap::bundledByName(['Austin']);
check(array_column(TrackSectors::cornersFor($a, $tsPredTrack, $tsPredOutline), 'predicted') === array_fill(0, count($tsCota['corners']), true), 'predicted corners: the run sheet gets them while nothing is stored');
check(TrackSectors::save($a, $a->find('tracks', $tsPredTrack), ['corners' => [['number' => 7, 'lat' => $tsAt(0.5)['lat'], 'lon' => $tsAt(0.5)['lon'], 'confirmed' => false]]], $tsNow) === [], 'predicted corners: (a person saves one unconfirmed corner)');
$tsPredDoc = $tsJ($tsCall('GET', '/api/tracks/austin.json', null, $rawKeyA));
check($tsPredDoc['predicted_corners'] === [] && $tsPredDoc['corners'] === [], 'predicted corners: stored corners replace the predictions (an unconfirmed one is still not served on air)');
$tsRunCorners = TrackSectors::cornersFor($a, $tsPredTrack, $tsPredOutline);
check(count($tsRunCorners) === 1 && $tsRunCorners[0]['number'] === 7 && $tsRunCorners[0]['predicted'] === false && $tsRunCorners[0]['confirmed'] === false && abs($tsRunCorners[0]['frac'] - 0.5) < 0.003, 'predicted corners: the run sheet then gets only the stored corner');
check(count($tsJ($tsCall('GET', '/tracks/' . $tsPredTrack . '/sectors.json', $tsViewer))['predicted_corners']) === 0 && TrackSectors::cornersFor($a, $tsTrackNoMap, null) === [], 'predicted corners: none once stored; none for a track with no outline');
check(TrackCorners::detect([[0, 0], [0, 1]]) === [] && TrackCorners::detect([]) === [], 'predicted corners: no outline, no corners');

// Finding the track of an event or run sheet.
$tsEvent = $a->insert('events', ['name' => 'WRL COTA', 'start_date' => '2026-12-04', 'end_date' => '2026-12-06', 'track_id' => $tsTrack]);
$tsEventNo = $a->insert('events', ['name' => 'No track', 'start_date' => '2026-12-04', 'end_date' => '2026-12-06']);
$tsPlan = $a->insert('strategy_plans', ['event_id' => $tsEvent, 'name' => 'Race', 'mode' => 'race', 'race_length_ms' => 3600000, 'tank_capacity_l' => 80, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 95000]);
check($tsJ($tsCall('GET', '/api/tracks.json', null, $rawKeyA, null, ['event' => $tsEvent])) === $tsDocApi, 'api: ?event= finds the event\'s track');
check($tsJ($tsCall('GET', '/api/tracks.json', null, $rawKeyA, null, ['plan' => $tsPlan])) === $tsDocApi, 'api: ?plan= finds the run sheet\'s track');
check($tsCall('GET', '/api/tracks.json', null, $rawKeyA, null, ['event' => $tsEventNo])->status === 404 && $tsCall('GET', '/api/tracks.json', null, $tsRawB, null, ['event' => $tsEvent])->status === 404, 'api: an event with no track, or another team\'s, is 404');
$tsFollow = (new Bridge($a))->follow($tsNow = (int) floor(microtime(true) * 1000));
$tsFollowEv = array_values(array_filter($tsFollow['events'], fn ($e) => $e['id'] === $tsEvent));
check($tsFollowEv === [] || $tsFollowEv[0]['track'] === ['id' => $tsTrack, 'slug' => 'cota', 'name' => 'Circuit of the Americas'], 'bridge: GET /api/bridge names each event\'s track by id and slug');

// Editor routes: any role reads, only those who edit tracks write; the form token is required.
$tsBody = json_encode(['boundaries' => [['name' => 'S1/S2', 'lat' => $tsAt(0.5)['lat'], 'lon' => $tsAt(0.5)['lon']]], 'corners' => [['number' => 1, 'lat' => $tsAt(0.02)['lat'], 'lon' => $tsAt(0.02)['lon'], 'confirmed' => true]]]);
check($tsCall('GET', '/tracks/' . $tsTrack . '/sectors.json', $tsViewer)->status === 200 && count($tsJ($tsCall('GET', '/tracks/' . $tsTrack . '/sectors.json', $tsViewer))['corners']) === 2, 'editor: a viewer reads the track\'s sectors, unconfirmed corners included');
check($tsCall('GET', '/tracks/' . $tsTrack . '/sectors.json', null)->status === 401, 'editor: the editor\'s data needs a sign-in');
check($tsCall('POST', '/tracks/' . $tsTrack . '/sectors', $tsViewer, null, $tsBody)->status === 403, 'editor: a viewer cannot save sectors');
check(count($tsJ($tsCall('GET', '/api/tracks/cota.json', null, $rawKeyA))['boundaries']) === 2, 'editor: a refused save changed nothing');
$tsNoCsrf = (function () use ($tsEngineer, $tsTrack, $tsBody) {
	Auth::reset();
	$_SERVER['HTTP_COOKIE'] = 'rw_session=' . $tsEngineer;
	$req = new Request('POST', '/tracks/' . $tsTrack . '/sectors', [], [], ['HTTP_ACCEPT' => 'application/json', 'CONTENT_TYPE' => 'application/json']);
	(new ReflectionProperty($req, 'rawBody'))->setValue($req, $tsBody);
	try {
		return \RaceWorks\Core\App::handle($req);
	} catch (\RaceWorks\Core\HttpException $e) {
		return \RaceWorks\Core\Response::error($e->getMessage(), $e->status);
	}
})();
check($tsNoCsrf->status >= 400 && count($tsJ($tsCall('GET', '/api/tracks/cota.json', null, $rawKeyA))['boundaries']) === 2, 'editor: saving without the form token is refused');
$tsSaved = $tsCall('POST', '/tracks/' . $tsTrack . '/sectors', $tsEngineer, null, $tsBody);
check($tsSaved->status === 200 && count($tsJ($tsSaved)['boundaries']) === 1 && $tsJ($tsSaved)['boundaries'][0]['name'] === 'S1/S2', 'editor: an engineer saves, and gets the document back');
check(count($tsJ($tsCall('GET', '/api/tracks/cota.json', null, $rawKeyA))['sectors']) === 2, 'editor: the API serves what was saved');
check($tsCall('POST', '/tracks/' . $tsTrack . '/sectors', $tsEngineer, null, json_encode(['corners' => [['number' => 1, 'lat' => 1, 'lon' => 1], ['number' => 1, 'lat' => 2, 'lon' => 2]]]))->status === 422, 'editor: a bad save is 422 with the reason');
$tsStale = $tsJ($tsCall('GET', '/tracks/' . $tsTrack . '/sectors.json', $tsEngineer));
check(isset($tsStale['version']) && !array_key_exists('version', $tsJ($tsCall('GET', '/api/tracks/cota.json', null, $rawKeyA))), 'editor: the editor\'s document has a version, the API\'s does not');
check($tsCall('POST', '/tracks/' . $tsTrack . '/sectors', $tsEngineer, null, json_encode(['version' => $tsStale['version'], 'boundaries' => []]))->status === 200, 'editor: a save with the loaded version goes through');
$tsLate = $tsCall('POST', '/tracks/' . $tsTrack . '/sectors', $tsEngineer, null, json_encode(['version' => $tsStale['version'], 'boundaries' => []]));
check($tsLate->status === 409, 'editor: a second editor saving from the old copy gets 409');
$tsCall('POST', '/tracks/' . $tsTrack . '/sectors', $tsEngineer, null, $tsBody);
db()->run('UPDATE users SET force_password_change = 1 WHERE email = :e', ['e' => 'ts-viewer@example.com']);
check($tsCall('GET', '/api/tracks/cota.json', $tsViewer)->status === 303, 'api: a signed-in user who must change their password is sent there, as on every page');
db()->run('UPDATE users SET force_password_change = 0 WHERE email = :e', ['e' => 'ts-viewer@example.com']);
check($tsCall('POST', '/tracks/' . $tsTrackNoMap . '/sectors', $tsEngineer, null, '{}')->status === 200, 'editor: saving an empty set clears a track');
check((int) $a->value("SELECT COUNT(*) FROM audit_log WHERE team_id = :team_id AND entity_type = 'tracks' AND entity_id = :id", ['id' => $tsTrack]) >= 1, 'editor: saves are recorded in the change log');
$tsRoutes = new \RaceWorks\Core\Router();
(require __DIR__ . '/../src/routes.php')($tsRoutes);
$tsR = $tsRoutes->match(new Request('GET', '/api/tracks/cota.json'));
check($tsR !== null && !empty($tsR['options']['public']) && $tsR['params']['id'] === 'cota', 'api route: public (the handler authenticates) and takes a slug');
$tsR = $tsRoutes->match(new Request('POST', '/tracks/abc/sectors'));
check($tsR !== null && $tsR['options']['perm'] === 'core.edit', 'editor route: saving needs the permission to edit tracks');
// The run sheet's map.json carries the boundaries for the lap timeline.
$tsMap = TrackMap::forPlan($a, $a->find('strategy_plans', $tsPlan), $tsNow);
check($tsMap['sectors'] !== null && count($tsMap['sectors']['boundaries']) === 1 && $tsMap['sectors']['length_m'] === $tsFull['length_m'] && array_keys($tsMap['sectors']['boundaries'][0]) === ['n', 'name', 'frac', 'distance_m'] && abs($tsMap['sectors']['boundaries'][0]['frac'] - 0.5) < 0.003, 'map.json: the run sheet\'s map carries the track\'s sector boundaries (fraction of the lap and metres)');
$tsPlanNone = $a->insert('strategy_plans', ['event_id' => $tsEventNo, 'name' => 'No track', 'mode' => 'race', 'race_length_ms' => 3600000, 'tank_capacity_l' => 80, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 95000]);
check(TrackMap::forPlan($a, $a->find('strategy_plans', $tsPlanNone), $tsNow)['sectors'] === null, 'map.json: an event with no track has no sectors');
check(\RaceWorks\UserPrefs::clean('sheet-layout', ['preset' => 'custom', 'lapSectors' => false]) === ['preset' => 'custom', 'lapSectors' => false] && \RaceWorks\UserPrefs::clean('sheet-layout', ['preset' => 'custom', 'lapSectors' => 'no']) === null, 'prefs: the "Lap timeline sectors" choice is a saved on/off flag');
// The editor page: anyone signed in sees the map; the tools and Save are for those who edit tracks.
$tsPageE = $tsCall('GET', '/tracks/' . $tsTrack . '/sectors', $tsEngineer)->body;
$tsPageV = $tsCall('GET', '/tracks/' . $tsTrack . '/sectors', $tsViewer)->body;
check(str_contains($tsPageE, 'id="sector-editor"') && str_contains($tsPageE, 'id="se-save"') && str_contains($tsPageE, 'data-save="/tracks/' . $tsTrack . '/sectors"') && str_contains($tsPageE, 'data-tool="corner"'), 'editor page: an engineer gets the tools and Save');
check(str_contains($tsPageV, 'id="sector-editor"') && !str_contains($tsPageV, 'id="se-save"') && !str_contains($tsPageV, 'data-save=') && !str_contains($tsPageV, 'data-tool='), 'editor page: a viewer gets the map and the lists, read-only');
check(str_contains($tsCall('GET', '/tracks/' . $tsTrack, $tsEngineer)->body, '/tracks/' . $tsTrack . '/sectors') && str_contains($tsCall('GET', '/tracks/' . $tsTrack, $tsViewer)->body, 'View sectors'), 'track page: links to the editor, or to the read-only view');
$tsSheet = $tsCall('GET', '/strategy/' . $tsPlan, $tsEngineer, null, null, ['view' => 'sheet'])->body;
check(str_contains($tsSheet, 'id="lap-clock" data-map-url="/strategy/' . $tsPlan . '/map.json"') && str_contains($tsSheet, 'js/lap-sectors-core.js') && str_contains($tsSheet, 'js/lap-sectors.js'), 'run sheet: the lap clock knows where its map data is and loads the sector scripts');
// ── The control screen (/strategy/{id}/screen) ───────────────────────────────
$csRes = $tsCall('GET', '/strategy/' . $tsPlan . '/screen', $tsEngineer);
$csPage = $csRes->body;
preg_match_all('/data-window="([a-z][a-z0-9-]*)"/', $tsSheet, $csLong);
preg_match_all('/data-window="([a-z][a-z0-9-]*)"/', $csPage, $csDock);
check($csRes->status === 200 && $csLong[1] !== [] && array_diff($csLong[1], $csDock[1]) === [], 'control screen: renders with every window the long page has');
check(str_contains($csPage, 'id="screen-dock"') && str_contains($csPage, 'id="alert-strip"') && str_contains($csPage, 'id="window-park" hidden') && str_contains($csPage, 'vendor/dockview/dockview-core.min.js') && str_contains($csPage, 'js/screen.js'), 'control screen: the dock, the alert strip and the parked windows, with the dock scripts');
$a->update('events', $tsEvent, ['race_monitor_race' => '3355'], false);
$csLive = $tsCall('GET', '/strategy/' . $tsPlan . '/screen', $tsEngineer)->body;
$csLongLive = $tsCall('GET', '/strategy/' . $tsPlan, $tsEngineer, null, null, ['view' => 'sheet'])->body;
$a->update('events', $tsEvent, ['race_monitor_race' => null], false);
check(preg_match('/<script[^>]+field-timing\.js/', $csLive) === 1 && preg_match('/<script[^>]+field-timing\.js/', $csLongLive) === 1, 'control screen: with live timing, every tab loads field-timing.js and opens its own timing connection, as the long page does');
// The flag, the forecast and the feed lights are the alert strip's on the control screen, drawn once; the long page keeps them in its top bar.
check(str_contains($csPage, 'id="alert-slots" hidden') && str_contains($csPage, 'id="strat-weather"') && str_contains($csPage, 'id="light-telemetry"') && !str_contains($csPage, 'id="rm-flag"'), 'control screen: the forecast and the feed lights wait to be moved into the alert strip, and there is no flag pill in the top bar');
// The control screen's window header pops a window out; the long page's Track map has its own link to its page.
$csMapPop = fn (string $page) => preg_match('#<details class="track-map"[^>]*>.*?</summary>#s', $page, $m) ? str_contains($m[0], '/strategy/' . $tsPlan . '/map"') : null;
check($csMapPop($csPage) === false && $csMapPop($tsSheet) === true, 'track map: the long page has a Pop out link to the map page; the control screen\'s window has none (its header pops out)');
check(!str_contains($tsSheet, 'id="alert-slots"') && str_contains($tsSheet, 'id="strat-weather"') && str_contains($tsSheet, 'id="light-telemetry"'), 'long page: the top bar still has the forecast and the feed lights');
// Race sheets open on the control screen; each page has a visible link to the other.
$sc = \RaceWorks\Controllers\Strategy\SheetController::class;
$tsGo = $tsCall('GET', '/strategy/' . $tsPlan, $tsEngineer);
check($tsGo->status === 303 && str_ends_with((string) ($tsGo->headers['Location'] ?? ''), '/strategy/' . $tsPlan . '/screen'), 'sheet landing: the plain address of a race sheet redirects to its control screen');
check($sc::landsOnScreen('race', []) === true, 'sheet landing: a race sheet opens on the control screen');
check($sc::landsOnScreen('practice', []) === false && $sc::landsOnScreen('qualifying', []) === false, 'sheet landing: practice and qualifying keep the long page');
check($sc::landsOnScreen('race', ['view' => 'sheet']) === false && $sc::landsOnScreen('race', ['lap' => '5']) === false, 'sheet landing: a query string keeps the long page');
check(str_contains($csPage, 'class="btn btn-small page-switch" href="/strategy/' . $tsPlan . '?view=sheet"') && !str_contains($csPage, '>Long page<'), 'control screen: a visible Sheet link in the top bar goes to the long page');
check(str_contains($tsSheet, 'class="btn btn-small page-switch" href="/strategy/' . $tsPlan . '/screen"'), 'long page: a visible Control screen link in the top bar');
check(str_contains($tsCall('GET', '/strategy/' . $tsPlan . '/screen', $tsViewer)->body, 'id="screen-dock"'), 'control screen: a viewer gets it too');
check(array_diff(['battle', 'gap-evolution', 'head-to-head', 'stints', 'pit-cycle', 'cars-closing', 'pit-ghost', 'field-map', 'crossing-order', 'driver-report'], $csDock[1]) === [] && array_intersect(['battle', 'gap-evolution', 'head-to-head', 'stints', 'pit-cycle', 'cars-closing', 'pit-ghost', 'field-map', 'crossing-order', 'driver-report'], $csLong[1]) === []
	&& str_contains($csPage, 'js/field-race.js') && str_contains($csPage, 'js/windows/competitors.js'), 'control screen: a race sheet gets the competitor windows; the long page doesn\'t');
// ── Mark car retired (the run sheet's menu) ──────────────────────────────────
// Refuelled now through the page: the button's client id makes a resent press one command.
$fpCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Press car', 'base_km' => 0, 'podium_device' => 'PRESSKEY']);
$fpPlan = $a->insert('strategy_plans', ['event_id' => $tsEvent, 'entry_id' => $a->insert('event_entries', ['event_id' => $tsEvent, 'asset_id' => $fpCar]), 'name' => 'Press', 'mode' => 'race', 'race_length_ms' => 3600000, 'tank_capacity_l' => 80, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 95000]);
$fpPress = Uuid::v7();
$fpSend = fn () => $tsCall('POST', '/strategy/' . $fpPlan . '/fuel-command', $tsEngineer, null, json_encode(['kind' => 'refuel', 'client_id' => $fpPress]));
$fpFirst = $fpSend();
$a->execute("UPDATE fuel_commands SET status = 'applied' WHERE team_id = :team_id AND asset_id = :c", ['c' => $fpCar]);
$fpAgain = $fpSend();
$fpRows = $a->all('SELECT client_id, status FROM fuel_commands WHERE team_id = :team_id AND asset_id = :c', ['c' => $fpCar]);
check($fpFirst->status === 200 && $fpAgain->status === 200 && count($fpRows) === 1 && $fpRows[0]['client_id'] === $fpPress
	&& in_array($fpPress, array_column($tsJ($fpAgain)['telemetry']['fuel_commands'] ?? [], 'client_id'), true),
	'fuel command: a press resent with its client id after it was applied stores nothing new, and the sheet\'s status carries the id');
check($tsJ($fpFirst)['existing'] === false && $tsJ($fpAgain)['existing'] === true && $tsJ($fpAgain)['status'] === 'applied'
	&& abs($tsJ($fpAgain)['created_ms'] - (int) floor(microtime(true) * 1000)) < 60000,
	'fuel command: the reply to a resend says it found the stored command, with its status and when it was pressed; a new press says it is new');
$fpNew = $tsCall('POST', '/strategy/' . $fpPlan . '/fuel-command', $tsEngineer, null, json_encode(['kind' => 'refuel', 'client_id' => Uuid::v7()]));
check($fpNew->status === 200 && $tsJ($fpNew)['existing'] === false && (int) $a->value('SELECT COUNT(*) FROM fuel_commands WHERE team_id = :team_id AND asset_id = :c', ['c' => $fpCar]) === 2,
	'fuel command: a press with a new client id is a new command');
// Row 1's pace: the car's average green on its last sheet at the same track (plan.prior_pace).
$ppTrack = $a->insert('tracks', ['name' => 'Prior pace track', 'timezone' => 'America/Chicago']);
$ppOther = $a->insert('tracks', ['name' => 'Prior pace elsewhere', 'timezone' => 'America/Chicago']);
$ppLayoutB = $a->insert('track_layouts', ['track_id' => $ppTrack, 'name' => 'National', 'length_km' => 3.0, 'is_default' => 0]);
$ppLayoutFull = $a->insert('track_layouts', ['track_id' => $ppTrack, 'name' => 'Full', 'length_km' => 5.5, 'is_default' => 1]);
$ppCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Pace car', 'base_km' => 0]);
$ppRival = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Other car', 'base_km' => 0]);
$ppSheet = function (string $track, string $car, string $at, ?int $avg, ?int $best, ?string $layout = null, string $mode = 'race', ?Scope $sc = null) use ($a): string {
	$sc ??= $a;
	$ev = $sc->insert('events', ['name' => 'PP ' . $at, 'start_date' => substr($at, 0, 10), 'end_date' => substr($at, 0, 10), 'track_id' => $track, 'layout_id' => $layout]);
	return $sc->insert('strategy_plans', ['event_id' => $ev, 'entry_id' => $sc->insert('event_entries', ['event_id' => $ev, 'asset_id' => $car]), 'name' => 'Sheet ' . $at,
		'mode' => $mode, 'race_length_ms' => 3600000, 'tank_capacity_l' => 80, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 95000, 'race_start_at' => $at,
		'summary_avg_green_ms' => $avg, 'summary_best_ms' => $best]);
};
$ppOld = $ppSheet($ppTrack, $ppCar, '2026-05-01 15:00:00', 150500, 148000);
$ppSheet($ppOther, $ppCar, '2026-05-20 15:00:00', 90000, 88000);
$ppSheet($ppTrack, $ppRival, '2026-05-25 15:00:00', 140000, 139000);
$ppSheet($ppTrack, $ppCar, '2026-05-26 15:00:00', 120000, 119000, $ppLayoutB);
$ppSheet($ppTrack, $ppCar, '2026-05-27 15:00:00', 150900, 148500, $ppLayoutFull);
$ppSheet($ppTrack, $ppCar, '2026-05-28 15:00:00', 140000, 139000, null, 'qualifying');
$ppSheet($ppTrack, $ppCar, '2026-05-28 18:00:00', 145000, 143000, null, 'practice');
$ppSheet($ppTrack, $ppCar, '2026-05-29 15:00:00', 99999, 99000, null, 'race', $b);
$ppNoAvg = $ppSheet($ppTrack, $ppCar, '2026-05-30 15:00:00', null, 149000);
$ppNow = $ppSheet($ppTrack, $ppCar, '2026-06-01 15:00:00', null, null);
$ppSheet($ppTrack, $ppCar, '2026-06-02 15:00:00', 160000, 158000);
$ppPrior = fn () => $tsJ($tsCall('GET', '/strategy/' . $ppNow . '/state', $tsViewer, null, null, ['rev' => '-1']))['plan']['prior_pace'];
$ppGot = $ppPrior();
check($ppGot['avg_green_ms'] === 150900 && $ppGot['plan'] === 'Sheet 2026-05-27 15:00:00' && $ppGot['best_ms'] === 148500,
	'prior pace: the car\'s latest earlier race sheet at the same track and layout (none named is the default) with an average green; not another track, another car, another layout, a later sheet, a qualifying or practice sheet, or another team\'s sheet');
check($tsCall('POST', '/strategy/' . $ppNoAvg . '/summary', $tsEngineer, null, json_encode(['summary' => ['best_ms' => 149000, 'avg_green_ms' => 151234.4],
	'rev' => (int) $a->value('SELECT revision FROM strategy_plans WHERE team_id = :team_id AND id = :id', ['id' => $ppNoAvg])]))->status === 200
	&& (int) $a->value('SELECT summary_avg_green_ms FROM strategy_plans WHERE team_id = :team_id AND id = :id', ['id' => $ppNoAvg]) === 151234
	&& $ppPrior()['avg_green_ms'] === 151234, 'prior pace: a sheet\'s summary stores its average green, and the next sheet at the track takes it from there');
$a->execute('UPDATE strategy_plans SET summary_avg_green_ms = NULL WHERE team_id = :team_id AND entry_id IN (SELECT id FROM event_entries WHERE team_id = :team_id AND asset_id = :c)', ['c' => $ppCar]);
$ppGot = $ppPrior();
check($ppGot['avg_green_ms'] === null && $ppGot['best_ms'] === 149000 && $ppGot['plan'] === 'Sheet 2026-05-30 15:00:00',
	'prior pace: with no average green stored at the track, the latest earlier sheet\'s best lap (what the target is checked against)');
check($tsJ($tsCall('GET', '/strategy/' . $tsPlan . '/state', $tsViewer, null, null, ['rev' => '-1']))['plan']['prior_pace'] === null, 'prior pace: null for a sheet with no car or no track');
$rtPost = fn (string $who, string $body) => $tsCall('POST', '/strategy/' . $tsPlan . '/retired', $who, null, $body);
$rtRow = fn () => $a->find('strategy_plans', $tsPlan);
check(str_contains($tsSheet, 'id="menu-retire"') && !str_contains($tsCall('GET', '/strategy/' . $tsPlan, $tsViewer, null, null, ['view' => 'sheet'])->body, 'id="menu-retire"'), 'retired: the sheet menu offers it to editors, not to viewers');
check($rtPost($tsViewer, '{"lap":5}')->status === 403 && $rtRow()['retired_lap'] === null, 'retired: a viewer cannot mark the car retired');
check($rtPost($tsEngineer, '{"lap":"x"}')->status === 400 && $rtPost($tsEngineer, '{"lap":-1}')->status === 400 && $rtPost($tsEngineer, '{}')->status === 400 && $rtRow()['retired_lap'] === null, 'retired: a lap that is not a whole number, or none sent, is refused and nothing is stored');
foreach ([1 => 'G', 2 => 'P', 3 => 'G', 4 => 'Y'] as $rtSeq => $rtFlag) {
	$a->insert('strategy_laps', ['plan_id' => $tsPlan, 'seq' => $rtSeq, 'flag' => $rtFlag, 'lap_ms' => 95000], false);
}
$rtRev = (int) $rtRow()['revision'];
$rtRes = $rtPost($tsEngineer, '{"lap":2}');
$rtNow = $rtRow();
check($rtRes->status === 200 && (int) $rtNow['retired_lap'] === 2 && $rtNow['retired_at'] !== null && abs(strtotime($rtNow['retired_at'] . ' UTC') - time()) < 60 && (int) $rtNow['revision'] === $rtRev + 1
	&& (int) $tsJ($rtRes)['plan']['retired_lap'] === 2 && (int) $tsJ($rtRes)['revision'] === $rtRev + 1, 'retired: an editor marks the lap and the time, the revision steps and the plan comes back');
check($rtPost($tsEngineer, '{"lap":119}')->status === 200 && (int) $rtRow()['retired_lap'] === 3, 'retired: a lap past the last one run is the last race lap (the pace row not counted)');
// The "last race used X L/lap" a new sheet starts from: the latest earlier sheet of the same entry with laps, the pump-out first.
$pfCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'PF', 'base_km' => 0]);
$pfEvent = $a->insert('events', ['name' => 'Previous fuel', 'start_date' => '2026-06-01', 'end_date' => '2026-06-02']);
$pfEntry = $a->insert('event_entries', ['event_id' => $pfEvent, 'asset_id' => $pfCar]);
$pfPlan = fn (string $name, string $start, array $more = []) => $a->insert('strategy_plans', ['event_id' => $pfEvent, 'entry_id' => $pfEntry, 'name' => $name, 'race_start_at' => $start . ' 12:00:00',
	'race_length_ms' => 3600000, 'tank_capacity_l' => 80, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 95000] + $more);
$pfLaps = function (string $plan, int $green, int $pace = 0) use ($a) {
	for ($n = 1; $n <= $pace + $green; $n++) {
		$a->insert('strategy_laps', ['plan_id' => $plan, 'seq' => $n, 'flag' => $n <= $pace ? 'P' : 'G', 'lap_ms' => 95000]);
	}
};
$pfNoLaps = $pfPlan('No laps', '2026-05-01', ['start_fuel_l' => 80, 'pumpout_l' => 40]);
$pfOld = $pfPlan('Old race', '2026-04-01', ['start_fuel_l' => 80, 'pumpout_l' => 10, 'dash_start_l' => 70, 'dash_end_l' => 20]);
$pfLaps($pfOld, 35, 3);
$pfLater = $pfPlan('Later race', '2026-07-01', ['start_fuel_l' => 99, 'pumpout_l' => 0]);
$pfLaps($pfLater, 1);
$pfCur = $pfPlan('Current', '2026-06-01');
$pfPrev = fn () => $tsJ($tsCall('GET', '/strategy/' . $pfCur . '/state', $tsEngineer, null, null, ['rev' => '-1']))['plan']['previous_fuel'];
// (80 - 10) L over the 35 racing laps (the 3 pace laps don't count) is 2.0 L a lap; the dash's (70 - 20) / 35 is not preferred over the pump.
check($pfPrev() == ['plan' => 'Old race', 'rate' => 2.0, 'how' => 'pump'], 'previous fuel: the pump-out over the racing laps of the latest earlier sheet that has laps (a later sheet and one with no laps are skipped): ' . json_encode($pfPrev()));
$a->update('strategy_plans', $pfOld, ['pumpout_l' => null]);
check($pfPrev() == ['plan' => 'Old race', 'rate' => 1.429, 'how' => 'dash'], 'previous fuel: with no pump-out the dash start less end over the racing laps: ' . json_encode($pfPrev()));
$a->update('strategy_plans', $pfOld, ['dash_end_l' => null]);
check($pfPrev() === null, 'previous fuel: no measurement, no figure');

$rtState = $tsJ($tsCall('GET', '/strategy/' . $tsPlan . '/state', $tsViewer, null, null, ['rev' => '-1']));
check((int) $rtState['plan']['retired_lap'] === 3 && $rtState['plan']['retired_at'] !== null, 'retired: a viewer\'s sheet gets the mark with the plan');
$rtAudit = $a->all("SELECT changes FROM audit_log WHERE team_id = :team_id AND entity_type = 'strategy_plans' AND entity_id = :id AND changes LIKE '%retired_lap%' ORDER BY created_at, id", ['id' => $tsPlan]);
check(count($rtAudit) === 2, 'retired: marking (and changing the lap) is in the change log');
$rtPost($tsEngineer, '{"lap":null}');
check($rtRow()['retired_lap'] === null && $rtRow()['retired_at'] === null && count($a->all("SELECT id FROM audit_log WHERE team_id = :team_id AND entity_type = 'strategy_plans' AND entity_id = :id AND changes LIKE '%retired_lap%'", ['id' => $tsPlan])) === 3,
	'retired: "Car back in the race" clears it, also in the change log');
$rtPractice = $a->insert('strategy_plans', ['event_id' => $tsEvent, 'name' => 'FP1', 'mode' => 'practice', 'race_length_ms' => 3600000, 'tank_capacity_l' => 80, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 95000]);
check($tsCall('POST', '/strategy/' . $rtPractice . '/retired', $tsEngineer, null, '{"lap":1}')->status === 400 && $a->find('strategy_plans', $rtPractice)['retired_lap'] === null, 'retired: only a race sheet takes the mark');
// Deleting a track takes its sectors and corners with it.
$a->delete('tracks', $tsTrackNoMap);
check((int) $a->value('SELECT COUNT(*) FROM track_sector_marks WHERE team_id = :team_id AND track_id = :t', ['t' => $tsTrackNoMap]) === 0, 'sectors: deleting a track deletes its marks');
// ── Red Mist as the primary live timing (migration 053, docs/redmist.md) ─────

$rmName = db()->value('SELECT DATABASE()');
check((int) db()->value("SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = :d AND table_name = 'events' AND column_name = 'redmist_event' AND is_nullable = 'YES'", ['d' => $rmName]) === 1
	&& (int) db()->value("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = :d AND table_name = 'timing_session_aliases'", ['d' => $rmName]) === 1,
	'red mist: migration 053 adds the event\'s Red Mist event (nullable) and the session aliases');
check(RaceWorks\Resources::redmistEventId('https://redmist.racing/event/540') === 540 && RaceWorks\Resources::redmistEventId(' 485 ') === 485
	&& RaceWorks\Resources::redmistEventId('https://api.redmist.racing/status/v2/Events/LoadEvent?eventId=12') === 12
	&& RaceWorks\Resources::redmistEventId('cota') === null && RaceWorks\Resources::redmistEventId('0') === null, 'red mist: an event id from a link or a number');
$rmPrep = function (array $in) {
	$err = [];
	$out = RaceWorks\Resources::get('events')['prepare']($in + ['name' => 'X', 'start_date' => '2026-12-03', 'end_date' => '2026-12-06'], null, null, $err);
	return [$out, $err];
};
[$rmOut, $rmErr] = $rmPrep(['redmist_event' => 'https://redmist.racing/event/540']);
check($rmErr === [] && $rmOut['redmist_event'] === 540, 'event form: a pasted Red Mist link keeps its number');
[$rmOut, $rmErr] = $rmPrep(['redmist_event' => 'somewhere']);
check(isset($rmErr['redmist_event']), 'event form: anything else is refused, saying what to paste');
[$rmOut, $rmErr] = $rmPrep(['redmist_event' => '']);
check($rmErr === [] && $rmOut['redmist_event'] === null, 'event form: blank clears it');
$rmFields = RaceWorks\Resources::get('events')['fields'](null);
check(isset($rmFields['redmist_event']) && str_contains($rmFields['redmist_event']['after'], 'js/redmist-finder.js') && str_contains($rmFields['redmist_event']['after'], 'id="redmist-find"'),
	'event form: the Red Mist field comes with its suggestions (redmist-finder.js)');

// One session through two sources: laps a source switch sends twice are kept once, under the first key.
$rmNow = (int) floor(microtime(true) * 1000) - 3600000;
$rmCar = $a->insert('assets', ['kind' => 'car', 'nickname' => '979', 'base_km' => 0]);
$rmEvent = $a->insert('events', ['name' => 'Red Mist race', 'start_date' => gmdate('Y-m-d', intdiv($rmNow, 1000)), 'end_date' => gmdate('Y-m-d', intdiv($rmNow, 1000)),
	'race_monitor_race' => '9900', 'redmist_event' => 540]);
$rmEntry = $a->insert('event_entries', ['event_id' => $rmEvent, 'asset_id' => $rmCar, 'race_number' => '979']);
$rmPlan = $a->insert('strategy_plans', ['event_id' => $rmEvent, 'entry_id' => $rmEntry, 'name' => 'Race', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 150000, 'timing_fill' => 1, 'timing_from_at' => Convert::dt($rmNow), 'timing_seq_base' => 0]);
// Lap n crossed at start + n × 150 s. Red Mist's race time and crossing run 0.3 s and 0.4 s off Race Monitor's.
$rmLap = fn (int $n, int $skew = 0) => ['lap' => $n, 'lap_ms' => 150000, 'total_ms' => $n * 150000 + $skew, 'crossed_ms' => $rmNow + $n * 150000 + $skew];
$rmRows = fn () => $a->all('SELECT * FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $rmPlan]);
$rmT = new Timing($a);
$r = $rmT->record($a->find('strategy_plans', $rmPlan), $rmCar, '979', 'redmist:540:35', 'Sunday - 7 hour', [$rmLap(1), $rmLap(2), $rmLap(3)]);
check($r['recorded'] === 3 && $r['filled'] === 3 && $r['session'] === 'redmist:540:35'
	&& $a->column('SELECT DISTINCT source FROM timing_laps WHERE team_id = :team_id AND asset_id = :c', ['c' => $rmCar]) === ['redmist'],
	'red mist: its laps are kept (marked as Red Mist\'s) and fill the lap log');
// Red Mist goes quiet; Race Monitor takes over and sends what it holds: laps 3 and 4.
$r = $rmT->record($a->find('strategy_plans', $rmPlan), $rmCar, '979', 'rm:9900:2', 'Race', [$rmLap(3, -300), $rmLap(4, -300)]);
check($r['session'] === 'redmist:540:35' && $r['recorded'] === 1 && $r['filled'] === 1 && $r['note'] === null,
	'source switch: Race Monitor\'s lap 3 is Red Mist\'s lap 3 (same lap, race time within 2 s): kept once, and lap 4 fills on');
check((int) $a->value('SELECT COUNT(*) FROM timing_laps WHERE team_id = :team_id AND asset_id = :c', ['c' => $rmCar]) === 4 && count($rmRows()) === 4
	&& $a->value("SELECT session_key FROM timing_session_aliases WHERE team_id = :team_id AND asset_id = :c AND alias_key = 'rm:9900:2'", ['c' => $rmCar]) === 'redmist:540:35',
	'source switch: four laps, four rows; Race Monitor\'s key is noted as an alias of Red Mist\'s');
// Later Race Monitor laps carry no overlap, and still go on under Red Mist's key; Red Mist back with laps 4–6: only 6 is new.
$r = $rmT->record($a->find('strategy_plans', $rmPlan), $rmCar, '979', 'rm:9900:2', 'Race', [$rmLap(5, -300)]);
check($r['session'] === 'redmist:540:35' && $r['recorded'] === 1 && count($rmRows()) === 5, 'an alias\'s later laps go on under the session\'s key');
$r = $rmT->record($a->find('strategy_plans', $rmPlan), $rmCar, '979', 'redmist:540:35', 'Sunday - 7 hour', [$rmLap(4), $rmLap(5), $rmLap(6)]);
check($r['recorded'] === 1 && $r['filled'] === 1 && array_map('intval', array_column($rmRows(), 'seq')) === [1, 2, 3, 4, 5, 6],
	'switching back: laps Race Monitor already sent aren\'t counted again');
check((int) $a->value('SELECT COUNT(DISTINCT lap_no) FROM timing_laps WHERE team_id = :team_id AND asset_id = :c', ['c' => $rmCar]) === 6
	&& (int) $a->value('SELECT COUNT(*) FROM timing_laps WHERE team_id = :team_id AND asset_id = :c', ['c' => $rmCar]) === 6, 'every lap once');
// The backup joins late: no lap in common, but the same start of session (crossed less race time): still one session.
$rmCar2 = $a->insert('assets', ['kind' => 'car', 'nickname' => '979b', 'base_km' => 0]);
$rmEntry2 = $a->insert('event_entries', ['event_id' => $rmEvent, 'asset_id' => $rmCar2, 'race_number' => '980']);
$rmPlan2 = $a->insert('strategy_plans', ['event_id' => $rmEvent, 'entry_id' => $rmEntry2, 'name' => 'Race B', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 150000, 'timing_fill' => 1, 'timing_from_at' => Convert::dt($rmNow), 'timing_seq_base' => 0]);
$rmT->record($a->find('strategy_plans', $rmPlan2), $rmCar2, '980', 'redmist:540:35', 'Sunday - 7 hour', [$rmLap(1), $rmLap(2), $rmLap(3)]);
$r = $rmT->record($a->find('strategy_plans', $rmPlan2), $rmCar2, '980', 'rm:9900:2', 'Race', [$rmLap(6, 1200), $rmLap(7, 1200)]);
$rm2Rows = $a->all('SELECT * FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $rmPlan2]);
check($r['session'] === 'redmist:540:35' && $r['recorded'] === 2 && $r['filled'] === 2 && $r['note'] === null && count($rm2Rows) === 7 && $rm2Rows[3]['lap_ms'] === null && (int) $rm2Rows[5]['lap_ms'] === 150000,
	'source switch with no lap in common: the backup\'s laps 6 and 7 go on the same session (blank rows for the 4 and 5 neither sent)');
// Not the same session: same lap number and race time, but crossed an hour apart (another session's lap 1).
$r = $rmT->record(null, $rmCar, '979', 'rm:9900:3', 'Other', [['lap' => 1, 'lap_ms' => 150000, 'total_ms' => 150000, 'crossed_ms' => $rmNow + 150000 + 3000000]]);
check($r['session'] === 'rm:9900:3' && $r['recorded'] === 1, 'a lap that only looks like a kept one (crossed far apart) isn\'t taken for it');
// Same source, another session: never an alias (Race Monitor's next session is a new session).
$r = $rmT->record(null, $rmCar, '979', 'redmist:540:36', 'Next', [$rmLap(2)]);
check($r['session'] === 'redmist:540:36', 'the same source\'s other session is never an alias');
check((int) $b->value('SELECT COUNT(*) FROM timing_session_aliases WHERE team_id = :team_id') === 0, 'another team sees no aliases');
// Two first posts raced: Race Monitor's laps were stored under its own key, then Red Mist's key was noted as its alias.
// Race Monitor's next laps match Red Mist's kept ones, but never alias back: no cycle, its key is the session's.
$rmCar3 = $a->insert('assets', ['kind' => 'car', 'nickname' => '979c', 'base_km' => 0]);
$rmT->record(null, $rmCar3, '981', 'redmist:540:50', 'R', [$rmLap(1)]);
$rmT->record(null, $rmCar3, '981', 'rm:9900:50', 'R', [['lap' => 2] + $rmLap(2, -300)]);
$a->execute('DELETE FROM timing_session_aliases WHERE team_id = :team_id AND asset_id = :c', ['c' => $rmCar3]);
$a->execute("UPDATE timing_laps SET session_key = 'rm:9900:50' WHERE team_id = :team_id AND asset_id = :c AND lap_no = 2", ['c' => $rmCar3]);
$a->execute("INSERT INTO timing_session_aliases (team_id, asset_id, alias_key, session_key, created_at) VALUES (:team_id, :c, 'redmist:540:50', 'rm:9900:50', UTC_TIMESTAMP())", ['c' => $rmCar3]);
$r = $rmT->record(null, $rmCar3, '981', 'rm:9900:50', 'R', [$rmLap(3, -300)]);
check($r['session'] === 'rm:9900:50' && $a->value("SELECT session_key FROM timing_session_aliases WHERE team_id = :team_id AND asset_id = :c AND alias_key = 'rm:9900:50'", ['c' => $rmCar3]) === null,
	'aliases: a key whose kept twin is already its alias is never aliased back (no cycle)');
$r = $rmT->record(null, $rmCar3, '981', 'redmist:540:50', 'R', [$rmLap(4)]);
check($r['session'] === 'rm:9900:50', 'aliases: the twin\'s later laps go on under the session\'s key');
// A sheet that took its session from a key which later became an alias still fills from that session, under either key.
$rmCar4 = $a->insert('assets', ['kind' => 'car', 'nickname' => '979d', 'base_km' => 0]);
$rmEntry4 = $a->insert('event_entries', ['event_id' => $rmEvent, 'asset_id' => $rmCar4, 'race_number' => '982']);
$rmPlan4 = $a->insert('strategy_plans', ['event_id' => $rmEvent, 'entry_id' => $rmEntry4, 'name' => 'Race D', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 150000, 'timing_fill' => 1, 'timing_from_at' => Convert::dt($rmNow), 'timing_seq_base' => 0,
	'timing_session' => 'rm:9900:77']);
$a->execute("INSERT INTO timing_session_aliases (team_id, asset_id, alias_key, session_key, created_at) VALUES (:team_id, :c, 'rm:9900:77', 'redmist:540:77', UTC_TIMESTAMP())", ['c' => $rmCar4]);
$r = $rmT->record($a->find('strategy_plans', $rmPlan4), $rmCar4, '982', 'redmist:540:77', 'R', [$rmLap(1), $rmLap(2)]);
check($r['filled'] === 2 && $r['note'] === null, 'aliases: a sheet set from a key that became an alias fills from the session\'s key');
$r = $rmT->record($a->find('strategy_plans', $rmPlan4), $rmCar4, '982', 'rm:9900:77', 'R', [$rmLap(3, -300)]);
check($r['filled'] === 1 && $r['note'] === null, 'aliases: and from the alias itself');
$r = $rmT->record($a->find('strategy_plans', $rmPlan4), $rmCar4, '982', 'redmist:540:78', 'Next', [['crossed_ms' => $rmNow + 1800000 + 150000] + $rmLap(1)]);
check($r['filled'] === 0 && is_string($r['note']) && str_contains($r['note'], 'earlier timing session'), 'aliases: another session is still refused');
// The debrief's official class best is kept under the session's key; a sheet naming the alias finds it.
$rmT->classBest('redmist:540:77', 'R', ['class' => 'GTO', 'ms' => 149000, 'car' => '1', 'name' => 'Quick']);
$a->update('strategy_plans', $rmPlan4, ['timing_class' => 'GTO']);
$rmCb = (new Debrief($a))->classBest($a->find('strategy_plans', $rmPlan4));
check($rmCb !== null && $rmCb['ms'] === 149000 && $rmCb['source'] === 'official', 'aliases: the debrief finds the class best of a sheet whose session is an alias');
// Laps filled under a key before it became an alias still place the next lap by number: lap 4 after lap 2 is row 4, not row 3.
$rmCar5 = $a->insert('assets', ['kind' => 'car', 'nickname' => '979e', 'base_km' => 0]);
$rmEntry5 = $a->insert('event_entries', ['event_id' => $rmEvent, 'asset_id' => $rmCar5, 'race_number' => '983']);
$rmPlan5 = $a->insert('strategy_plans', ['event_id' => $rmEvent, 'entry_id' => $rmEntry5, 'name' => 'Race E', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 150000, 'timing_fill' => 1, 'timing_from_at' => Convert::dt($rmNow), 'timing_seq_base' => 0]);
$rmT->record($a->find('strategy_plans', $rmPlan5), $rmCar5, '983', 'rm:9900:88', 'R', [$rmLap(1), $rmLap(2)]);
$a->execute("INSERT INTO timing_session_aliases (team_id, asset_id, alias_key, session_key, created_at) VALUES (:team_id, :c, 'rm:9900:88', 'redmist:540:88', UTC_TIMESTAMP())", ['c' => $rmCar5]);
$rmT->record($a->find('strategy_plans', $rmPlan5), $rmCar5, '983', 'redmist:540:88', 'R', [$rmLap(4)]);
$rm5Rows = $a->all('SELECT seq, lap_ms FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL ORDER BY seq', ['p' => $rmPlan5]);
check(count($rm5Rows) === 4 && (int) $rm5Rows[3]['seq'] === 4 && (int) $rm5Rows[3]['lap_ms'] === 150000 && $rm5Rows[2]['lap_ms'] === null,
	'aliases: a lap after laps filled under the alias goes by lap number (lap 4 on row 4)');

// The run sheet: Red Mist first, Race Monitor as backup, and the scripts that do it.
$rmSheet = $tsCall('GET', '/strategy/' . $rmPlan, $tsEngineer, null, null, ['view' => 'sheet'])->body;
check(str_contains($rmSheet, '&quot;redmist&quot;:540') || str_contains($rmSheet, '"redmist":540'), 'run sheet: the field timing boot carries the Red Mist event');
check(str_contains($rmSheet, 'js/msgpack.js') && str_contains($rmSheet, 'js/redmist.js') && str_contains($rmSheet, 'js/timing-source.js') && str_contains($rmSheet, 'Red Mist (Race Monitor as backup)'),
	'run sheet: loads the Red Mist client and the source choice, and names both sources');
$rmEventOnly = $a->insert('events', ['name' => 'Red Mist only', 'start_date' => '2026-12-03', 'end_date' => '2026-12-06', 'redmist_event' => 485]);
$rmPlanOnly = $a->insert('strategy_plans', ['event_id' => $rmEventOnly, 'name' => 'R', 'race_length_ms' => 3600000, 'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 150000]);
$rmBoot = \RaceWorks\FieldTiming::boot($a->find('events', $rmEventOnly), $a->find('strategy_plans', $rmPlanOnly), null, null);
check($rmBoot !== null && $rmBoot['redmist'] === 485 && $rmBoot['race'] === null, 'run sheet: an event with only a Red Mist event has live timing');
$rmNone = $a->insert('events', ['name' => 'Nothing', 'start_date' => '2026-12-03', 'end_date' => '2026-12-06']);
check(\RaceWorks\FieldTiming::boot($a->find('events', $rmNone), $a->find('strategy_plans', $rmPlanOnly), null, null) === null, 'run sheet: neither source, no live timing');

// A Red Mist token for the browser, minted from the team's developer credentials; the secret never leaves the server.
$rmCfg = new ReflectionProperty(Config::class, 'values');
$rmCfgSaved = $rmCfg->getValue();
check($rmBoot['redmistToken'] === null && $tsJ($tsCall('GET', '/strategy/' . $rmPlan . '/redmist-token', $tsViewer)) === ['token' => null, 'expires_utc' => null],
	'red mist token: without credentials, none (the page reads anonymously)');
Config::set($rmCfgSaved + ['redmist' => ['client_id' => 'rw-test-client', 'client_secret' => 's3cret-value', 'token_url' => 'https://auth.test/token']]);
$rmPosts = [];
$rmAnswer = ['status' => 200, 'body' => json_encode(['access_token' => 'tok-1', 'expires_in' => 300, 'token_type' => 'Bearer'])];
\RaceWorks\RedMistToken::$post = function (string $url, array $form) use (&$rmPosts, &$rmAnswer) { $rmPosts[] = [$url, $form]; return $rmAnswer; };
$rmTok = $tsCall('GET', '/strategy/' . $rmPlan . '/redmist-token', $tsViewer);
$rmTokJ = $tsJ($rmTok);
check($rmTok->status === 200 && $rmTokJ['token'] === 'tok-1' && array_keys($rmTokJ) === ['token', 'expires_utc'] && abs(strtotime($rmTokJ['expires_utc']) - (time() + 300)) <= 5
	&& ($rmTok->headers['Cache-Control'] ?? '') === 'no-store' && !str_contains($rmTok->body, 's3cret'),
	'red mist token: a viewer gets only {token, expires_utc}, not cached by the browser, never the secret');
check(count($rmPosts) === 1 && $rmPosts[0][0] === 'https://auth.test/token' && $rmPosts[0][1] === ['grant_type' => 'client_credentials', 'client_id' => 'rw-test-client', 'client_secret' => 's3cret-value'],
	'red mist token: minted with the client-credentials grant');
$tsCall('GET', '/strategy/' . $rmPlan . '/redmist-token', $tsEngineer);
check(count($rmPosts) === 1, 'red mist token: kept and shared until near its expiry');
check(\RaceWorks\RedMistToken::get(time() + 271) !== null && count($rmPosts) === 2 && \RaceWorks\RedMistToken::get(time() + 200)['token'] === 'tok-1',
	'red mist token: minted again 30 s before it expires');
$rmAnswer = ['status' => 401, 'body' => '{"error":"unauthorized_client"}'];
check(\RaceWorks\RedMistToken::get(time() + 1000) === null && $tsJ($tsCall('GET', '/strategy/' . $rmPlan . '/redmist-token', $tsViewer))['token'] === 'tok-1',
	'red mist token: refused, none (a still-good kept one is used meanwhile)');
check($tsCall('GET', '/strategy/' . $rmPlan . '/redmist-token', null)->status !== 200, 'red mist token: not for anyone signed out');
Auth::reset();
$_SERVER['HTTP_COOKIE'] = '';
Auth::useTeamForDisplay(db()->one('SELECT * FROM teams WHERE id = :id', ['id' => $teamA]));
$rmBootTok = \RaceWorks\FieldTiming::boot($a->find('events', $rmEventOnly), $a->find('strategy_plans', $rmPlanOnly), null, null);
check($rmBootTok['redmistToken'] === '/strategy/' . $rmPlanOnly . '/redmist-token'
	&& \RaceWorks\FieldTiming::boot(['redmist_event' => null] + $a->find('events', $rmEvent), $a->find('strategy_plans', $rmPlan), null, null)['redmistToken'] === null,
	'run sheet: the boot names the token route when there are credentials and a Red Mist event');
Config::set($rmCfgSaved + ['redmist' => ['client_id' => 'rw-other-client', 'client_secret' => 'other', 'token_url' => 'https://auth.test/token']]);
$rmAnswer = ['status' => 200, 'body' => json_encode(['access_token' => 'tok-2', 'expires_in' => 300])];
$rmPostsBefore = count($rmPosts);
check(\RaceWorks\RedMistToken::get()['token'] === 'tok-2' && count($rmPosts) === $rmPostsBefore + 1 && $rmPosts[count($rmPosts) - 1][1]['client_id'] === 'rw-other-client',
	'red mist token: new credentials never get the old ones\' token');
\RaceWorks\RedMistToken::$post = null;
Config::set($rmCfgSaved);

// Red Mist's base is configuration (RedMistApi): a stand-in such as the demo's replay hub gets every reader, never the credentials.
check(\RaceWorks\RedMistApi::base() === 'https://api.redmist.racing/status' && str_starts_with(\RaceWorks\RedMistPitStops::url(540, 35), 'https://api.redmist.racing/status/Exports/GetPitStops?'),
	'red mist base: unset, Red Mist itself');
$rmSheetMeta = fn () => (preg_match('#<meta name="rw-redmist-api" content="([^"]*)">#', $tsCall('GET', '/strategy/' . $rmPlan, $tsEngineer, null, null, ['view' => 'sheet'])->body, $m) ? $m[1] : null);
check($rmSheetMeta() === 'https://api.redmist.racing/status', 'red mist base: the page tells its readers Red Mist itself');
Config::set($rmCfgSaved + ['redmist' => ['client_id' => 'rw-test-client', 'client_secret' => 's3cret-value', 'token_url' => 'https://auth.test/token', 'base_url' => 'http://localhost:8091/status/']]);
$rmPosts = [];
\RaceWorks\RedMistToken::$post = function (string $url, array $form) use (&$rmPosts) { $rmPosts[] = $url; return ['status' => 200, 'body' => json_encode(['access_token' => 'tok-x', 'expires_in' => 300])]; };
check(str_starts_with(\RaceWorks\RedMistPitStops::url(540, 35), 'http://localhost:8091/status/Exports/GetPitStops?eventId=540&sessionId=35'), 'red mist base: the pit report is read from the configured base');
check($rmSheetMeta() === 'http://localhost:8091/status', 'red mist base: the page tells its readers the configured base');
check(\RaceWorks\RedMistToken::get() === null && $rmPosts === []
	&& \RaceWorks\FieldTiming::boot($a->find('events', $rmEventOnly), $a->find('strategy_plans', $rmPlanOnly), null, null)['redmistToken'] === null,
	'red mist base: with a stand-in, the credentials are never used and the page reads anonymously');
\RaceWorks\RedMistToken::$post = null;
$rmDemoBar = fn () => str_contains($tsCall('GET', '/strategy/' . $rmPlan, $tsEngineer, null, null, ['view' => 'sheet'])->body, 'class="demo-bar"');
check(!$rmDemoBar(), 'demo: no DEMO bar unless demo.enabled');
Config::set($rmCfgSaved + ['demo' => ['enabled' => true]]);
check($rmDemoBar(), 'demo: demo.enabled puts the DEMO bar on the page');
Config::set($rmCfgSaved);

// Our car's pit stops from Red Mist's pit report (Exports/GetPitStops): the session comes from the sheet's own Red Mist laps.
$rmPitReport = file_get_contents(__DIR__ . '/fixtures/redmist-pitstops-35.json');
$rmPitCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'pit979', 'base_km' => 0]);
$rmPitEvent = $a->insert('events', ['name' => 'Pit report', 'start_date' => '2026-12-05', 'end_date' => '2026-12-07', 'redmist_event' => 540]);
$rmPitEntry = $a->insert('event_entries', ['event_id' => $rmPitEvent, 'asset_id' => $rmPitCar, 'race_number' => '979']);
$rmPitPlan = $a->insert('strategy_plans', ['event_id' => $rmPitEvent, 'entry_id' => $rmPitEntry, 'name' => 'Race 2', 'race_length_ms' => 25200000, 'tank_capacity_l' => 86, 'fuel_per_lap_l' => 3, 'target_lap_ms' => 150000]);
$rmPitStopsCall = fn () => $tsCall('GET', '/strategy/' . $rmPitPlan . '/pit-stops.json', $tsViewer);
check($rmPitStopsCall()->status === 404, 'pit stops: a sheet with no Red Mist laps has none');
$rmPitTl = $a->insert('timing_laps', ['asset_id' => $rmPitCar, 'session_key' => 'redmist:540:35', 'source' => 'redmist', 'car_number' => '979', 'lap_no' => 1, 'lap_ms' => 150000, 'crossed_at' => Convert::dt(1796000000000)], false);
$a->insert('strategy_laps', ['plan_id' => $rmPitPlan, 'seq' => 1, 'flag' => 'G', 'lap_ms' => 150000, 'timing_lap_id' => $rmPitTl]);
$rmPitFetches = [];
\RaceWorks\Http::$fetch = function (string $url) use (&$rmPitFetches, &$rmPitReport) { $rmPitFetches[] = $url; return $rmPitReport; };
$rmPitRes = $rmPitStopsCall();
$rmPitJ = $tsJ($rmPitRes);
check($rmPitRes->status === 200 && $rmPitFetches === ['https://api.redmist.racing/status/Exports/GetPitStops?eventId=540&sessionId=35&format=json'],
	'pit stops: fetched for the Red Mist event and session the sheet\'s laps were timed in, with no credentials');
$rmPitByLap = array_column($rmPitJ['stops'], null, 'lap');
check(array_keys($rmPitByLap) === [12, 40, 41, 64, 65, 91, 92, 102, 119], 'pit stops: our car\'s stops only, in lap order (cars 3 and 10 are in the report)');
check($rmPitByLap[41]['durationMs'] === 137000 && $rmPitByLap[41]['inMs'] === null && $rmPitByLap[41]['outMs'] === null && $rmPitByLap[41]['endLap'] === 41,
	'pit stops: a stop without entry times has its duration and no in or out');
check($rmPitByLap[102]['endLap'] === 103 && $rmPitByLap[102]['durationMs'] === 94000 && $rmPitByLap[102]['inMs'] === 1796583602000 && $rmPitByLap[102]['outMs'] === 1796583696000,
	'pit stops: a stop over two laps keeps both, with entry and exit as UTC ms (13:00:02 and 13:01:36 at UTC-6)');
check($rmPitJ['live'] === false, 'pit stops: a finished session says so');
db()->run("UPDATE feed_cache SET fetched_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY) WHERE cache_key = 'rm-pits:540:35'");
$rmPitStopsCall();
check(count($rmPitFetches) === 1, 'pit stops: a finished session\'s report is kept for good, not fetched again');
$rmPitLive = json_decode($rmPitReport, true);
$rmPitLive['sessionStillLive'] = true;
$rmPitReport = json_encode($rmPitLive);
\RaceWorks\Http::$fetch = function (string $url) use (&$rmPitFetches, &$rmPitReport) { $rmPitFetches[] = $url; return $rmPitReport; };
db()->run("DELETE FROM feed_cache WHERE cache_key = 'rm-pits:540:35'");
$rmPitStopsCall();
$rmPitStopsCall();
check(count($rmPitFetches) === 2 && $tsJ($rmPitStopsCall())['live'] === true, 'pit stops: a live session\'s report is shared between requests inside its short cache time');
db()->run("UPDATE feed_cache SET fetched_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 60 SECOND) WHERE cache_key = 'rm-pits:540:35'");
$rmPitStopsCall();
check(count($rmPitFetches) === 3, 'pit stops: and read again once that time has passed');
\RaceWorks\Http::$fetch = fn (string $url) => null;
db()->run("UPDATE feed_cache SET fetched_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 60 SECOND) WHERE cache_key = 'rm-pits:540:35'");
check($rmPitStopsCall()->status === 200, 'pit stops: Red Mist unreachable, the last copy is used');
db()->run("DELETE FROM feed_cache WHERE cache_key = 'rm-pits:540:35'");
check($rmPitStopsCall()->status === 404, 'pit stops: Red Mist unreachable and nothing kept, 404');
\RaceWorks\Http::$fetch = null;
$rmPitNoCar = $a->insert('strategy_plans', ['event_id' => $rmPitEvent, 'name' => 'No car', 'race_length_ms' => 3600000, 'tank_capacity_l' => 86, 'fuel_per_lap_l' => 3, 'target_lap_ms' => 150000]);
check($tsCall('GET', '/strategy/' . $rmPitNoCar . '/pit-stops.json', $tsViewer)->status === 404, 'pit stops: a sheet with no car number has none');
\RaceWorks\Http::$fetch = function (string $url) use (&$rmPitFetches, &$rmPitReport) { $rmPitFetches[] = $url; return $rmPitReport; };
$rmPitSet = $a->insert('strategy_plans', ['event_id' => $rmPitEvent, 'entry_id' => $rmPitEntry, 'name' => 'Set session', 'race_length_ms' => 3600000, 'tank_capacity_l' => 86, 'fuel_per_lap_l' => 3, 'target_lap_ms' => 150000, 'timing_session' => 'redmist:540:36']);
$rmPitFetches = [];
$tsCall('GET', '/strategy/' . $rmPitSet . '/pit-stops.json', $tsViewer);
check(count($rmPitFetches) === 1 && str_contains($rmPitFetches[0], 'sessionId=36'), 'pit stops: a sheet set to a Red Mist session uses it, with or without laps');
$a->execute("INSERT INTO timing_session_aliases (team_id, asset_id, alias_key, session_key, created_at) VALUES (:team_id, :c, 'rm:540:7', 'redmist:540:37', UTC_TIMESTAMP())", ['c' => $rmPitCar]);
$a->execute('UPDATE strategy_plans SET timing_session = :k WHERE id = :id AND team_id = :team_id', ['k' => 'rm:540:7', 'id' => $rmPitSet]);
$rmPitFetches = [];
$tsCall('GET', '/strategy/' . $rmPitSet . '/pit-stops.json', $tsViewer);
check(count($rmPitFetches) === 1 && str_contains($rmPitFetches[0], 'sessionId=37'), 'pit stops: a Race Monitor-style key that is an alias of a Red Mist session reads that session');
\RaceWorks\Http::$fetch = null;
// ChampCar's feed has no Flagtronics pit data: Red Mist answers 404 with a problem-details body (real, tests/fixtures/redmist-vir-575-meta.json).
$rmChampMeta = json_decode((string) file_get_contents(__DIR__ . '/fixtures/redmist-vir-575-meta.json'), true);
$rmChampPlan = $a->insert('strategy_plans', ['event_id' => $rmPitEvent, 'entry_id' => $rmPitEntry, 'name' => 'ChampCar', 'race_length_ms' => 28800000, 'tank_capacity_l' => 86, 'fuel_per_lap_l' => 3, 'target_lap_ms' => 150000, 'timing_session' => 'redmist:575:46']);
$rmChampFetches = [];
$rmChampDone = false;
\RaceWorks\Http::$fetch = function (string $url) use (&$rmChampFetches, &$rmChampDone) {
	$rmChampFetches[] = $url;
	return str_contains($url, 'GetAvailability') ? json_encode(['sessionCompleted' => $rmChampDone, 'pitReportAvailable' => false, 'carNumbers' => []]) : null;
};
$rmChampPits = function () use (&$rmChampFetches) { return count(array_filter($rmChampFetches, fn ($u) => str_contains($u, 'GetPitStops'))); };
$rmChampRes = $tsCall('GET', '/strategy/' . $rmChampPlan . '/pit-stops.json', $tsViewer);
check($rmChampRes->status === 404 && $rmChampPits() === 1 && str_contains($rmChampFetches[0], 'eventId=575&sessionId=46'), 'pit stops: a series with no pit report (Red Mist 404) has none, so the window shows its total as a dash');
$tsCall('GET', '/strategy/' . $rmChampPlan . '/pit-stops.json', $tsViewer);
$tsCall('GET', '/strategy/' . $rmChampPlan . '/pit-stops.json', $tsViewer);
check($rmChampPits() === 1 && count($rmChampFetches) === 2, 'pit stops: "no pit data" while the session is live is remembered: a second request inside the window makes no fetch');
db()->run("UPDATE feed_cache SET fetched_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 60 SECOND) WHERE cache_key = 'rm-pits:575:46'");
$rmChampDone = true;
$tsCall('GET', '/strategy/' . $rmChampPlan . '/pit-stops.json', $tsViewer);
check($rmChampPits() === 2, 'pit stops: and asked again after the window');
db()->run("UPDATE feed_cache SET fetched_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY) WHERE cache_key = 'rm-pits:575:46'");
$tsCall('GET', '/strategy/' . $rmChampPlan . '/pit-stops.json', $tsViewer);
check($rmChampPits() === 2 && $tsCall('GET', '/strategy/' . $rmChampPlan . '/pit-stops.json', $tsViewer)->status === 404, 'pit stops: once the session is over, "no pit data" is kept for good');
// A miss that isn't Red Mist saying "no report" (a timeout after the session ended, or availability unreachable) is asked again after 30 s.
$rmTimeoutPlan = $a->insert('strategy_plans', ['event_id' => $rmPitEvent, 'entry_id' => $rmPitEntry, 'name' => 'Timeout', 'race_length_ms' => 28800000, 'tank_capacity_l' => 86, 'fuel_per_lap_l' => 3, 'target_lap_ms' => 150000, 'timing_session' => 'redmist:575:47']);
$rmTimeoutFetches = [];
foreach ([['sessionCompleted' => true, 'pitReportAvailable' => true], null] as $rmAvail) {
	db()->run("DELETE FROM feed_cache WHERE cache_key = 'rm-pits:575:47'");
	$rmTimeoutFetches = [];
	\RaceWorks\Http::$fetch = function (string $url) use (&$rmTimeoutFetches, $rmAvail) { $rmTimeoutFetches[] = $url; return str_contains($url, 'GetAvailability') && $rmAvail !== null ? json_encode($rmAvail) : null; };
	$tsCall('GET', '/strategy/' . $rmTimeoutPlan . '/pit-stops.json', $tsViewer);
	$tsCall('GET', '/strategy/' . $rmTimeoutPlan . '/pit-stops.json', $tsViewer);
	$first = count(array_filter($rmTimeoutFetches, fn ($u) => str_contains($u, 'GetPitStops')));
	db()->run("UPDATE feed_cache SET fetched_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY) WHERE cache_key = 'rm-pits:575:47'");
	$tsCall('GET', '/strategy/' . $rmTimeoutPlan . '/pit-stops.json', $tsViewer);
	check($first === 1 && count(array_filter($rmTimeoutFetches, fn ($u) => str_contains($u, 'GetPitStops'))) === 2, 'pit stops: a fetch that failed after the session ended' . ($rmAvail === null ? ' (availability unreachable too)' : ' (Red Mist says the report exists)') . ' is asked again once the 30 s are up');
}
\RaceWorks\Http::$fetch = null;
\RaceWorks\Http::$fetch = null;

// The bridge's Red Mist items for an event timed only by Red Mist: filed by the event's Red Mist id.
$rmBrNow = (int) floor(microtime(true) * 1000);
$rmBrEvent = $a->insert('events', ['name' => 'Red Mist only today', 'start_date' => gmdate('Y-m-d', time() - 86400), 'end_date' => gmdate('Y-m-d', time() + 86400), 'redmist_event' => 777]);
$rmBrCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'rm-only', 'base_km' => 0]);
$a->insert('event_entries', ['event_id' => $rmBrEvent, 'asset_id' => $rmBrCar, 'race_number' => '61']);
$rmBrLap = fn (int $n) => ['kind' => 'official_lap', 'race' => '', 'redmist_event' => 777, 'session_key' => 'redmist:777:4', 'session_name' => 'Race', 'car' => '61',
	'lap' => $n, 'lap_ms' => 120000, 'total_ms' => $n * 120000, 'crossed_utc' => $rmBrNow - 600000 + $n * 120000];
$r = (new Bridge($a))->timing(['items' => [$rmBrLap(1), $rmBrLap(2),
	['kind' => 'official_flag', 'redmist_event' => 777, 'session_key' => 'redmist:777:4', 'flag' => 'Yellow', 'start_utc' => $rmBrNow - 5000],
	['kind' => 'standing', 'redmist_event' => '777', 'session_key' => 'redmist:777:4', 'session_name' => 'Race', 'car' => '61', 'position' => 3, 'at_utc' => $rmBrNow],
	['kind' => 'official_lap', 'redmist_event' => 778] + $rmBrLap(3), ['kind' => 'official_lap', 'redmist_event' => 'x7'] + $rmBrLap(3)]]);
check($r['laps'] === 2 && $r['flags'] === 1 && $r['ignored'] === 2
	&& $a->value('SELECT race FROM timing_flags WHERE team_id = :team_id AND session_key = :k', ['k' => 'redmist:777:4']) === 'redmist:777'
	&& $a->value('SELECT race FROM timing_standings WHERE team_id = :team_id AND asset_id = :c', ['c' => $rmBrCar]) === 'redmist:777',
	'bridge: an item with no race is filed by its Red Mist event (laps, flag and standing; flags under "redmist:<id>"); an unknown or malformed id is ignored');
check((int) $b->value('SELECT COUNT(*) FROM timing_laps WHERE team_id = :team_id AND session_key = :k', ['k' => 'redmist:777:4']) === 0
	&& (new Bridge($b))->timing(['items' => [$rmBrLap(4)]])['ignored'] === 1, 'bridge: another team\'s Red Mist event id finds none of ours');
$r = (new Bridge($a))->timing(['items' => [['race' => '9900', 'redmist_event' => 777, 'kind' => 'official_flag', 'session_key' => 'rm:9900:2', 'flag' => 'Green', 'start_utc' => $rmBrNow - 4000]]]);
check($r['flags'] === 1 && $a->value('SELECT race FROM timing_flags WHERE team_id = :team_id AND session_key = :k', ['k' => 'rm:9900:2']) === '9900',
	'bridge: a race that names an event wins over the Red Mist id');
check(Timing::raceKey(['race_monitor_race' => '9900', 'redmist_event' => 540]) === '9900' && Timing::raceKey(['race_monitor_race' => '', 'redmist_event' => 540]) === 'redmist:540'
	&& Timing::raceKey(['race_monitor_race' => null, 'redmist_event' => null]) === null, 'race key: Race Monitor\'s race, else the Red Mist event');

Auth::reset();
$_SERVER['HTTP_COOKIE'] = '';
Auth::useTeamForDisplay(db()->one('SELECT * FROM teams WHERE id = :id', ['id' => $teamA]));

// ── Stream admin: a car's stream, run from RaceWorks (docs/stream.md) ────────────
use RaceWorks\Stream;

$stCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Stream car', 'default_number' => '979', 'base_km' => 0, 'live_youtube_url' => 'https://www.youtube.com/live/abc123']);
$stCarNo = $a->insert('assets', ['kind' => 'car', 'nickname' => 'No stream', 'base_km' => 0]);
$stEng = $tsUser('engineer', 'st-eng@example.com');
$stView = $tsUser('viewer', 'st-view@example.com');
$stCall = function (string $method, string $path, ?string $session, ?string $bearer = null, ?string $body = null, ?string $csrf = 'auto', array $query = []) {
	Auth::reset();
	$_SERVER['HTTP_COOKIE'] = $session !== null ? 'rw_session=' . $session : '';
	$server = ['HTTP_ACCEPT' => 'application/json', 'CONTENT_TYPE' => 'application/json'];
	if ($bearer !== null) {
		$server['HTTP_AUTHORIZATION'] = 'Bearer ' . $bearer;
	}
	if ($session !== null && $method === 'POST' && $csrf === 'auto') {
		$server['HTTP_X_CSRF_TOKEN'] = hash_hmac('sha256', 'csrf|' . hash('sha256', $session), app_key());
	}
	$req = new Request($method, $path, $query, [], $server);
	if ($body !== null) {
		(new ReflectionProperty($req, 'rawBody'))->setValue($req, $body);
	}
	try {
		return \RaceWorks\Core\App::handle($req);
	} catch (\RaceWorks\Core\HttpException $e) {
		return \RaceWorks\Core\Response::error($e->getMessage(), $e->status);
	}
};
$stJ = fn ($r) => json_decode($r->body, true);

// No record yet: 404 for a host with any key, 401 with none; the sheet has no light.
check($stCall('GET', '/api/stream/' . $stCar, null, 'rws_x')->status === 404, 'stream api: a car with no stream record is 404');
check($stCall('GET', '/api/stream/' . $stCar, null)->status === 401, 'stream api: no key is 401');
check($stCall('GET', '/api/stream/not-an-id', null, 'rws_x')->status === 404, 'stream api: a non-id is 404');

// Setting up needs the sheet-edit permission and the form token; it makes the record with a hashed key, shown once.
check($stCall('POST', '/garage/' . $stCar . '/stream/key', $stView, null, '{}')->status === 403, 'stream key: a viewer cannot set up the stream');
check($stCall('POST', '/garage/' . $stCar . '/stream/key', $stEng, null, '{}', null)->status === 419, 'stream key: the form token is required');
check($stCall('GET', '/garage/' . $stCar . '/stream', $stView)->status === 200 && !str_contains($stCall('GET', '/garage/' . $stCar . '/stream', $stView)->body, 'Set up the stream</button>'), 'stream page: a viewer sees it, without the set-up button');
check(str_contains($stCall('GET', '/garage/' . $stCar . '/stream', $stEng)->body, 'Set up the stream'), 'stream page: an engineer is offered the set-up');
$stKeyRes = Stream::newHostKey($a, $a->find('assets', $stCar));
$stRec = Stream::record($a, $stCar);
check($stRec !== null && $stRec['key_hash'] === hash('sha256', $stKeyRes) && !str_contains(json_encode($stRec), $stKeyRes) && $stRec['mode'] === 'hold' && (int) $stRec['seq'] === 0, 'stream key: the record stores only the key\'s hash; it starts on hold at seq 0');
check(str_starts_with($stKeyRes, 'rws_') && Stream::newHostKey($a, $a->find('assets', $stCar)) !== $stKeyRes, 'stream key: rotating makes a different key');
$stKey = Stream::newHostKey($a, $a->find('assets', $stCar));
check($stCall('GET', '/api/stream/' . $stCar, null, $stKeyRes)->status === 401, 'stream api: the replaced key stops working');
$stKeyLogs = $a->column("SELECT changes FROM audit_log WHERE team_id = :team_id AND entity_type = 'car_streams' AND entity_id = :id", ['id' => $stRec['id']]);
check(count($stKeyLogs) === 3 && !str_contains(implode('', $stKeyLogs), $stKey) && !str_contains(implode('', $stKeyLogs), hash('sha256', $stKey)), 'stream key: creating and rotating are audited, without the key or its hash');

// GET: exactly the contract's JSON.
$stGet = $stCall('GET', '/api/stream/' . $stCar, null, $stKey);
check($stGet->status === 200 && $stJ($stGet) === ['v' => 1, 'id' => $stRec['id'], 'seq' => 0, 'mode' => 'hold', 'arm_at_utc' => null, 'set_by' => null, 'set_at_utc' => null, 'config_seq' => 0], 'stream api: GET gives the contract body (seq 0, hold, nobody has asked yet, config_seq 0)');
check($stCall('GET', '/api/stream/' . $stCar, null, 'rws_wrong')->status === 401 && $stCall('GET', '/api/stream/' . $stCarNo, null, $stKey)->status === 404, 'stream api: a wrong key is 401; a car with no stream is 404');
check($stCall('GET', '/api/stream/' . $stCar, $stEng)->status === 401, 'stream api: a signed-in session is not a host key');
$stB = $b->insert('assets', ['kind' => 'car', 'nickname' => 'B stream', 'base_km' => 0]);
$stBKey = Stream::newHostKey($b, $b->find('assets', $stB));
check($stCall('GET', '/api/stream/' . $stCar, null, $stBKey)->status === 401 && $stCall('GET', '/api/stream/' . $stB, null, $stKey)->status === 401, 'stream api: another car\'s key never opens this car');
$stWrites = (int) db()->value('SELECT COUNT(*) FROM audit_log');
$stUpd = db()->value('SELECT updated_at FROM car_streams WHERE asset_id = :a', ['a' => $stCar]);
for ($i = 0; $i < 5; $i++) {
	$stCall('GET', '/api/stream/' . $stCar, null, $stKey);
}
check((int) db()->value('SELECT COUNT(*) FROM audit_log') === $stWrites && db()->value('SELECT updated_at FROM car_streams WHERE asset_id = :a', ['a' => $stCar]) === $stUpd, 'stream api: polling writes nothing');

// Mode: session + token + sheet-edit permission; seq goes up on every change, with an audit entry each time.
$stMode = fn (?string $sess, array $body, ?string $csrf = 'auto') => $stCall('POST', '/garage/' . $stCar . '/stream/mode', $sess, null, json_encode($body), $csrf);
check($stMode($stView, ['mode' => 'auto'])->status === 403, 'stream mode: a viewer cannot change it');
check($stMode($stEng, ['mode' => 'auto'], null)->status === 419, 'stream mode: no form token is refused (419)');
check((int) Stream::record($a, $stCar)['seq'] === 0, 'stream mode: refused requests change nothing');
$r1 = $stMode($stEng, ['mode' => 'auto']);
check($r1->status === 200 && $stJ($r1)['stream']['mode'] === 'auto' && $stJ($r1)['stream']['seq'] === 1, 'stream mode: an engineer sets auto and seq goes to 1');
$stGet = $stJ($stCall('GET', '/api/stream/' . $stCar, null, $stKey));
check($stGet['seq'] === 1 && $stGet['mode'] === 'auto' && $stGet['arm_at_utc'] === null && $stGet['set_by'] === 'st-eng@example.com' && preg_match('/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/', $stGet['set_at_utc']) === 1, 'stream api: GET follows the change, with who and when (UTC, Z)');
$stMode($stEng, ['mode' => 'hold']);
$stMode($stEng, ['mode' => 'hold']);
check((int) Stream::record($a, $stCar)['seq'] === 3, 'stream mode: every request bumps seq, even to the same mode');
check($stJ($stMode($stEng, ['mode' => 'bogus']))['error'] === 'Unknown mode.' && $stMode($stEng, ['mode' => 'bogus'])->status === 422 && (int) Stream::record($a, $stCar)['seq'] === 3, 'stream mode: an unknown mode is refused');
check($stMode($stEng, ['mode' => 'live'])->status === 422 && Stream::record($a, $stCar)['mode'] === 'hold', 'stream mode: live without the confirmation is refused');
check($stMode($stEng, ['mode' => 'live', 'confirm' => '1'])->status === 200 && Stream::record($a, $stCar)['mode'] === 'live', 'stream mode: live with the confirmation goes through');
// Arm: local time in the car's zone (team America/New_York here), refused when past or missing.
check($stMode($stEng, ['mode' => 'arm'])->status === 422 && $stMode($stEng, ['mode' => 'arm', 'arm_at' => 'garbage'])->status === 422, 'stream arm: no time, or an unreadable one, is refused');
$stPast = $stMode($stEng, ['mode' => 'arm', 'arm_at' => Time::local(gmdate('Y-m-d H:i:s', time() - 7200), 'America/New_York', 'Y-m-d\TH:i')]);
check($stPast->status === 422 && str_contains($stJ($stPast)['error'], 'passed') && Stream::record($a, $stCar)['mode'] === 'live', 'stream arm: a time in the past is refused and nothing changes');
$stFuture = Time::local(gmdate('Y-m-d H:i:s', time() + 7200), 'America/New_York', 'Y-m-d\TH:i');
$stArm = $stMode($stEng, ['mode' => 'arm', 'arm_at' => $stFuture]);
$stGet = $stJ($stCall('GET', '/api/stream/' . $stCar, null, $stKey));
check($stArm->status === 200 && $stGet['mode'] === 'arm' && Time::toUtc($stFuture, 'America/New_York') === gmdate('Y-m-d H:i:s', strtotime($stGet['arm_at_utc'])) && $stGet['seq'] === 5, 'stream arm: local time becomes arm_at_utc in the contract body');
check($stJ($stArm)['stream']['arm_local'] === $stFuture && $stJ($stArm)['stream']['zone'] === 'America/New_York', 'stream arm: the sheet gets the arm time back in local time and the zone');
$stMode($stEng, ['mode' => 'auto', 'arm_at' => $stFuture]);
check($stJ($stCall('GET', '/api/stream/' . $stCar, null, $stKey))['arm_at_utc'] === null, 'stream mode: arm_at is kept only for arm');
// An event at another track: the arm time is typed in that track's zone.
$stTrack = $a->insert('tracks', ['name' => 'Pacific track', 'timezone' => 'America/Los_Angeles']);
$stEv = $a->insert('events', ['name' => 'Now at Pacific', 'start_date' => gmdate('Y-m-d', time() - 86400), 'end_date' => gmdate('Y-m-d', time() + 86400), 'track_id' => $stTrack]);
$a->insert('event_entries', ['event_id' => $stEv, 'asset_id' => $stCar]);
check(Stream::zoneFor($a, $stCar) === 'America/Los_Angeles' && Stream::zoneFor($a, $stCarNo) === 'America/New_York', 'stream zone: the car\'s current event\'s track zone, else the team\'s');
$stFutureLa = Time::local(gmdate('Y-m-d H:i:s', time() + 7200), 'America/Los_Angeles', 'Y-m-d\TH:i');
$stMode($stEng, ['mode' => 'arm', 'arm_at' => $stFutureLa]);
check(Time::toUtc($stFutureLa, 'America/Los_Angeles') === gmdate('Y-m-d H:i:s', strtotime($stJ($stCall('GET', '/api/stream/' . $stCar, null, $stKey))['arm_at_utc'])), 'stream arm: typed in the event\'s zone');
// Audit.
$stLog = Stream::auditEntries($a, $stRec['id']);
check(count($stLog) >= 9 && $stLog[0]['user_name'] === 'st-eng@example.com' && $stLog[0]['changes']['mode'][1] === 'arm' && str_contains(Stream::describeAudit($stLog[0], 'America/Los_Angeles'), 'mode auto → arm at '), 'stream audit: each mode change names who, the old and new mode and the arm time');
check(str_contains(Stream::describeAudit(end($stLog), 'America/New_York'), 'host key'), 'stream audit: the key events read as such');
check(count(Stream::auditEntries($a, $stRec['id'], 3)) === 3, 'stream audit: the list is limited');
// Another team's engineer cannot touch the car.
$stBSess = (function () use ($teamB) {
	$uid = Uuid::v7();
	$now = gmdate('Y-m-d H:i:s');
	db()->insert('users', ['id' => $uid, 'email' => 'st-b@example.com', 'name' => 'B eng', 'password_hash' => 'x', 'created_at' => $now, 'updated_at' => $now]);
	db()->insert('team_members', ['id' => Uuid::v7(), 'team_id' => $teamB, 'user_id' => $uid, 'role' => 'engineer', 'created_at' => $now, 'updated_at' => $now]);
	$raw = bin2hex(random_bytes(32));
	db()->insert('user_sessions', ['id' => Uuid::v7(), 'user_id' => $uid, 'team_id' => $teamB, 'token_hash' => hash('sha256', $raw), 'ip_address' => '127.0.0.1', 'user_agent' => 't', 'created_at' => $now, 'last_seen_at' => $now, 'expires_at' => gmdate('Y-m-d H:i:s', time() + 3600)]);
	return $raw;
})();
check($stMode($stBSess, ['mode' => 'auto'])->status === 404 && $stCall('GET', '/garage/' . $stCar . '/stream.json', $stBSess)->status === 404, 'stream mode: another team\'s engineer gets 404');

// Status: stored as sent, at most 8 KiB, objects only, with the host's key.
$stStatus = ['v' => 1, 'applied_seq' => 7, 'mode' => 'armed', 'mode_set_by' => 'raceworks seq 7 (st-eng)',
	'broadcast' => ['state' => 'standby', 'since_utc' => gmdate('Y-m-d\TH:i:s\Z', time() - 90), 'arm_at_utc' => null, 'arm_expires_utc' => null],
	'car_feed' => ['up' => true, 'last_frame_utc' => gmdate('Y-m-d\TH:i:s\Z')], 'youtube' => ['connected' => true, 'fps' => 29.9, 'kbps' => 4600],
	'program_feed' => ['enabled' => true, 'readers' => 1], 'secret_extra' => 'never shown'];
$stBody = json_encode($stStatus);
check($stCall('POST', '/api/stream/' . $stCar . '/status', null, 'rws_wrong', $stBody)->status === 401 && $stCall('POST', '/api/stream/' . $stCar . '/status', null, null, $stBody)->status === 401 && $stCall('POST', '/api/stream/' . $stCarNo . '/status', null, $stKey, $stBody)->status === 404, 'stream status: wrong key and no key are 401, no stream is 404');
check(Stream::record($a, $stCar)['status_json'] === null, 'stream status: refused posts store nothing');
$stPost = $stCall('POST', '/api/stream/' . $stCar . '/status', null, $stKey, $stBody);
check($stPost->status === 200 && $stJ($stPost) === ['ok' => true] && Stream::record($a, $stCar)['status_json'] === $stBody && Stream::record($a, $stCar)['status_at'] !== null, 'stream status: the host\'s body is stored as it was sent, with its receive time (no form token needed)');
check($stCall('POST', '/api/stream/' . $stCar . '/status', null, $stKey, str_repeat('x', 8193))->status === 413 && Stream::record($a, $stCar)['status_json'] === $stBody, 'stream status: over 8 KiB is refused and the last status stays');
$stBig = json_encode(['v' => 1, 'pad' => str_repeat('x', 8192 - 20)]);
check(strlen($stBig) <= 8192 && $stCall('POST', '/api/stream/' . $stCar . '/status', null, $stKey, $stBig)->status === 200 && Stream::record($a, $stCar)['status_json'] === $stBig, 'stream status: exactly at the cap is kept');
check($stCall('POST', '/api/stream/' . $stCar . '/status', null, $stKey, 'not json')->status === 400 && $stCall('POST', '/api/stream/' . $stCar . '/status', null, $stKey, '[1,2]')->status === 400 && Stream::record($a, $stCar)['status_json'] === $stBig, 'stream status: a body that is not a JSON object is 400');
$stCall('POST', '/api/stream/' . $stCar . '/status', null, $stKey, $stBody);
// The page and the sheet get the reduced status: only the fields shown.
$stVw = Stream::view($a, Stream::record($a, $stCar));
check($stVw['status']['applied_seq'] === 7 && $stVw['status']['youtube'] === ['connected' => true, 'fps' => 29.9, 'kbps' => 4600] && !str_contains(json_encode($stVw), 'secret_extra') && !array_key_exists('key_hash', $stVw) && $stVw['has_key'] === true && $stVw['status_age_s'] < 5, 'stream view: only the shown status fields reach the page; no key or hash');
check(Stream::view($a, Stream::record($a, $stCar), time() + 40)['status_age_s'] >= 40, 'stream view: the age of the status is when it was received');
check($stVw['stale_s'] === Stream::STALE_S && Stream::STALE_S >= 2 * 5 + 10, 'stream view: sends the one stale limit, above 2 host posts plus a sheet poll');
// Rotating the host key: refused while the broadcast is live or standing by on a fresh status.
$stViewLive = ['status_age_s' => 3, 'status' => ['broadcast' => ['state' => 'live']]];
check(Stream::rotationBlock($stViewLive) !== null && str_contains(Stream::rotationBlock($stViewLive), 'Hold or Idle'), 'stream key: refused while live, saying what to do');
check(Stream::rotationBlock(['status_age_s' => 3, 'status' => ['broadcast' => ['state' => 'standby']]]) !== null, 'stream key: refused while on standby');
$stRot = fn (string $want, ?int $age, ?string $hostMode, string $bc = 'off') => Stream::rotationBlock(['mode' => $want, 'status_age_s' => $age, 'status' => $age === null ? null : ['mode' => $hostMode, 'broadcast' => ['state' => $bc]]]);
check($stRot('hold', 3, 'armed') !== null && $stRot('hold', 3, 'auto') !== null && $stRot('hold', 3, 'live') !== null, 'stream key: refused while the host is armed, on auto or live, even if the broadcast is off');
check($stRot('hold', 3, 'hold') === null && $stRot('hold', 3, 'idle') === null, 'stream key: allowed while the host is on hold or idle');
check($stRot('hold', 3, 'hold', 'live') !== null, 'stream key: refused when the mode is hold but the broadcast still shows live');
check($stRot('arm', Stream::STALE_S + 1, 'hold') !== null && $stRot('auto', null, null) !== null && $stRot('live', null, null) !== null, 'stream key: with no fresh status, refused when arm, auto or live is asked for');
check($stRot('hold', Stream::STALE_S + 1, 'armed') === null && $stRot('idle', null, null) === null, 'stream key: with no fresh status, allowed when hold or idle is asked for');
$stKeyBefore = Stream::record($a, $stCar)['key_hash'];
$stKeyPost = $stCall('POST', '/garage/' . $stCar . '/stream/key', $stEng, null, '{}');
check($stVw['status']['broadcast']['state'] === 'standby' && $stKeyPost->status === 303 && Stream::record($a, $stCar)['key_hash'] === $stKeyBefore, 'stream key: the POST does not rotate while the fresh status is standby');
// An arm time's zone label is the one at that time, not today's.
$stDst = Stream::record($a, $stCar);
check(Stream::view($a, ['arm_at_utc' => '2026-07-01 12:00:00'] + $stDst)['zone_abbr'] === Time::abbreviation(Stream::view($a, $stDst)['zone'], '2026-07-01 12:00:00') && Stream::view($a, ['arm_at_utc' => '2026-07-01 12:00:00'] + $stDst)['zone_abbr'] === 'PDT' && Stream::view($a, ['arm_at_utc' => '2026-12-01 12:00:00'] + $stDst)['zone_abbr'] === 'PST', 'stream view: the zone label follows the arm time (DST), not today');
check(Time::toUtc('2026-12-07T07:60', 'UTC') === null && Time::toUtc('2026-12-07T24:00', 'UTC') === null && Time::toUtc('2026-02-30T07:00', 'UTC') === null && Time::toUtc('2026-12-07T07:59', 'UTC') === '2026-12-07 07:59:00', 'times: out-of-range fields are refused, not rolled forward');
// The run sheet: a Stream light for a car with a stream, nothing for one without; the poll carries the stream.
$stEvent = $a->insert('events', ['name' => 'Stream race', 'start_date' => '2026-12-04', 'end_date' => '2026-12-06']);
$stEntry = $a->insert('event_entries', ['event_id' => $stEvent, 'asset_id' => $stCar]);
$stEntryNo = $a->insert('event_entries', ['event_id' => $stEvent, 'asset_id' => $stCarNo]);
$stPlan = $a->insert('strategy_plans', ['event_id' => $stEvent, 'entry_id' => $stEntry, 'name' => 'Race', 'mode' => 'race', 'race_length_ms' => 3600000, 'tank_capacity_l' => 80, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 95000]);
$stPlanNo = $a->insert('strategy_plans', ['event_id' => $stEvent, 'entry_id' => $stEntryNo, 'name' => 'Race no stream', 'mode' => 'race', 'race_length_ms' => 3600000, 'tank_capacity_l' => 80, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 95000]);
$stSheet = $stCall('GET', '/strategy/' . $stPlan, $stEng, null, null, 'auto', ['view' => 'sheet'])->body;
check(str_contains($stSheet, 'id="light-stream"') && str_contains($stSheet, 'id="pop-light-stream"') && str_contains($stSheet, 'js/stream-core.js') && str_contains($stSheet, 'data-can-edit="1"') && str_contains($stSheet, '/garage/' . $stCar . '/stream'), 'run sheet: a car with a stream gets the Stream light, its popover and the scripts');
check(!str_contains($stCall('GET', '/strategy/' . $stPlanNo, $stEng, null, null, 'auto', ['view' => 'sheet'])->body, 'light-stream'), 'run sheet: a car with no stream has no Stream light');
// The run sheet and the track map page get their scripts and stylesheet from one list (templates/strategy/_scripts.php).
$scSrcs = fn (string $html) => preg_match_all('#<script src="[^"]*/js/([a-z0-9-]+)\.js[^"]*"#', $html, $m) ? $m[1] : [];
$scHead = fn (string $html) => substr($html, 0, (int) strpos($html, '</head>'));
foreach (['run sheet' => '/strategy/' . $stPlan, 'track map page' => '/strategy/' . $stPlan . '/map'] as $scName => $scPath) {
	$scHtml = $stCall('GET', $scPath, $stEng, null, null, 'auto', ['view' => 'sheet'])->body;
	$scList = array_filter($scSrcs($scHtml), fn ($f) => !in_array($f, ['nav-core', 'rw', 'list-core', 'lists'], true));
	$scDup = array_keys(array_filter(array_count_values($scList), fn ($n) => $n > 1));
	check($scDup === [] && count($scList) > 3, "{$scName}: no script is loaded twice: " . implode(', ', $scDup));
	check(substr_count($scHead($scHtml), 'css/track-map.css') === 1 && substr_count($scHtml, 'css/track-map.css') === 1, "{$scName}: the track map stylesheet is linked once, in the head");
	check(!array_diff($scList, array_map(fn ($f) => basename($f, '.js'), glob(RW_ROOT . '/public/js/*.js'))), "{$scName}: every script it names exists in public/js");
}
$scSheet = $scSrcs($stCall('GET', '/strategy/' . $stPlan, $stEng, null, null, 'auto', ['view' => 'sheet'])->body);
check(in_array('stream', $scSheet, true) && in_array('strategy-panel', $scSheet, true) && !in_array('rmonitor', $scSheet, true), 'run sheet: the stream and race panels load for this plan, Race Monitor\'s reader does not without live timing');

check(!str_contains($stCall('GET', '/strategy/' . $stPlan, $tsViewer, null, null, 'auto', ['view' => 'sheet'])->body, 'data-can-edit="1"') && str_contains($stCall('GET', '/strategy/' . $stPlan, $tsViewer, null, null, 'auto', ['view' => 'sheet'])->body, 'id="light-stream"'), 'run sheet: a viewer sees the light and status, without the mode buttons');
$stState = $stJ($stCall('GET', '/strategy/' . $stPlan . '/state', $stEng));
check($stState['stream']['mode'] === 'arm' && $stState['stream']['status']['broadcast']['state'] === 'standby' && $stState['stream']['page'] === '/garage/' . $stCar . '/stream', 'run sheet: the state poll carries the stream (no second poll)');
check($stJ($stCall('GET', '/strategy/' . $stPlanNo . '/state', $stEng))['stream'] === null, 'run sheet: the state poll has stream null for a car without one');
check(!str_contains($stCall('GET', '/strategy/' . $stPlan . '/state', $stEng)->body, $stKey) && !str_contains($stSheet, $stKey), 'run sheet: the host key is nowhere on the sheet or its poll');
// The car page links to the Stream page.
check(str_contains($stCall('GET', '/garage/' . $stCar, $tsViewer)->body, '/garage/' . $stCar . '/stream'), 'car page: links to the Stream page');

// ── Stream settings: YouTube key, pull feeds, overlay (docs/stream.md "Settings") ──

$stForm = function (string $path, ?string $session, array $post, bool $csrf = true) {
	Auth::reset();
	$_SERVER['HTTP_COOKIE'] = $session !== null ? 'rw_session=' . $session : '';
	$server = $session !== null && $csrf ? ['HTTP_X_CSRF_TOKEN' => hash_hmac('sha256', 'csrf|' . hash('sha256', $session), app_key())] : [];
	try {
		return \RaceWorks\Core\App::handle(new Request('POST', $path, [], $post, $server));
	} catch (\RaceWorks\Core\HttpException $e) {
		return \RaceWorks\Core\Response::error($e->getMessage(), $e->status);
	}
};
$stConfig = fn (?string $key = null) => $stCall('GET', '/api/stream/' . $stCar . '/config', null, $key ?? $stKey);
$stSeq = fn () => (int) Stream::record($a, $stCar)['config_seq'];
$stPage = fn (string $sess) => $stCall('GET', '/garage/' . $stCar . '/stream', $sess)->body;
$stAudits = fn () => implode("\n", $a->column("SELECT COALESCE(changes, '') FROM audit_log WHERE team_id = :team_id", []));

// The host's config: same key rules as the poll, and nothing set yet.
check($stCall('GET', '/api/stream/' . $stCar . '/config', null)->status === 401 && $stConfig('rws_wrong')->status === 401 && $stConfig($stBKey)->status === 401 && $stCall('GET', '/api/stream/' . $stCarNo . '/config', null, $stKey)->status === 404, 'stream config: no key, a wrong key or another car\'s is 401; no stream is 404');
$stRec = Stream::record($a, $stCar);
check($stJ($stConfig()) === ['v' => 1, 'id' => $stRec['id'], 'config_seq' => 0, 'youtube' => ['key' => null, 'set_at_utc' => null], 'pull_feeds' => [], 'overlay' => ['look' => 'c', 'layout' => null]], 'stream config: before anything is set, no key (the host keeps its own), no feeds, look C with its defaults');
check(str_contains((string) $stConfig()->headers['Cache-Control'], 'no-store'), 'stream config: never cached');

// YouTube key: write-only, encrypted, audited without the key.
$stYtKey = 'abcd-efgh-ijkl-mnop-qr7x';
check($stForm('/garage/' . $stCar . '/stream/youtube', $stView, ['key' => $stYtKey])->status === 403 && $stForm('/garage/' . $stCar . '/stream/youtube', $stEng, ['key' => $stYtKey], false)->status === 419 && Stream::record($a, $stCar)['youtube_key_enc'] === null, 'youtube key: a viewer or a post without the form token sets nothing');
$stVwBefore = Stream::view($a, Stream::record($a, $stCar));
check(Stream::onAir($stVwBefore), 'youtube key: (the fresh status shows standby: on air)');
$stForm('/garage/' . $stCar . '/stream/youtube', $stEng, ['key' => $stYtKey]);
check(Stream::record($a, $stCar)['youtube_key_enc'] === null && $stSeq() === 0, 'youtube key: even the first key set while on air needs confirming (the host swaps to it, restarting the encoder)');
check($stForm('/garage/' . $stCar . '/stream/youtube', $stEng, ['key' => $stYtKey, 'confirm' => '1'])->status === 303, 'youtube key: an engineer sets it, confirming');
$stRec = Stream::record($a, $stCar);
check($stRec['youtube_key_enc'] !== null && !str_contains($stRec['youtube_key_enc'], $stYtKey) && Crypto::decrypt($stRec['youtube_key_enc']) === $stYtKey && $stSeq() === 1, 'youtube key: stored encrypted; config_seq goes to 1');
check($stJ($stCall('GET', '/api/stream/' . $stCar, null, $stKey))['config_seq'] === 1 && !str_contains($stCall('GET', '/api/stream/' . $stCar, null, $stKey)->body, $stYtKey), 'stream api: the poll carries config_seq and never the key');
$stCfg = $stJ($stConfig());
check($stCfg['config_seq'] === 1 && $stCfg['youtube']['key'] === $stYtKey && preg_match('/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/', (string) $stCfg['youtube']['set_at_utc']) === 1, 'stream config: the host gets the key and when it was set');
$stEngPage = $stPage($stEng);
check(!str_contains($stEngPage, $stYtKey) && !str_contains($stPage($stView), $stYtKey) && !str_contains($stCall('GET', '/garage/' . $stCar . '/stream.json', $stEng)->body, $stYtKey) && !str_contains($stCall('GET', '/strategy/' . $stPlan . '/state', $stEng)->body, $stYtKey), 'youtube key: on no page or JSON a browser gets (Stream page, stream.json, the sheet poll)');
check(str_contains($stEngPage, 'Set by st-eng@example.com') && str_contains($stEngPage, 'Replace the stream key') && str_contains($stEngPage, 'type="password"') && !str_contains($stPage($stView), 'name="key"'), 'youtube key: the page says who set it and offers Replace to editors only');
check(!str_contains($stAudits(), $stYtKey) && Stream::describeAudit(Stream::auditEntries($a, $stRec['id'])[0], 'UTC') === 'YouTube stream key set', 'youtube key: audited as set, without the key');
// Replacing on air needs confirming; a bad key is refused and nothing changes.
$stForm('/garage/' . $stCar . '/stream/youtube', $stEng, ['key' => 'zzzz-zzzz-zzzz-zzzz-zz01']);
check(Crypto::decrypt(Stream::record($a, $stCar)['youtube_key_enc']) === $stYtKey && $stSeq() === 1, 'youtube key: replacing while on air without confirming changes nothing');
$stYtKey2 = 'zzzz-zzzz-zzzz-zzzz-zz02';
$stForm('/garage/' . $stCar . '/stream/youtube', $stEng, ['key' => $stYtKey2, 'confirm' => '1']);
check(Crypto::decrypt(Stream::record($a, $stCar)['youtube_key_enc']) === $stYtKey2 && $stSeq() === 2 && Stream::auditEntries($a, $stRec['id'])[0]['changes'] === ['youtube_key' => 'replaced'], 'youtube key: replacing on air with confirming goes through, audited as replaced');
foreach (['has space here', 'short', str_repeat('a', 129), 'semi;colon-key'] as $bad) {
	check(throws(fn () => Stream::setYoutubeKey($a, Stream::record($a, $stCar), $bad, null, false, false)), 'youtube key: refused: ' . $bad);
}
check(Crypto::decrypt(Stream::record($a, $stCar)['youtube_key_enc']) === $stYtKey2 && $stSeq() === 2, 'youtube key: refused keys change nothing');
try {
	Stream::setYoutubeKey($a, Stream::record($a, $stCar), 'SECRET MARKER 123', null, false, false);
} catch (\InvalidArgumentException $e) {
	check(!str_contains($e->getTraceAsString(), 'SECRET MARKER') && !str_contains($e->getMessage(), 'SECRET MARKER'), 'youtube key: a refused key is not in the error or its trace (logged as SensitiveParameter)');
}
check(throws(fn () => Stream::setYoutubeKey($a, Stream::record($a, $stCar), 'okay-key-but-on-air', null, true, false)) && throws(fn () => Stream::setYoutubeKey($a, ['youtube_key_enc' => null] + Stream::record($a, $stCar), 'okay-key-but-on-air', null, true, false)) && !throws(fn () => Stream::setYoutubeKey($a, Stream::record($a, $stCar), $stYtKey2, null, false, false)), 'youtube key: on air, setting or replacing needs confirming; off air it does not');
$stRefl = (new ReflectionMethod(Crypto::class, 'encrypt'))->getParameters()[0]->getAttributes(\SensitiveParameter::class);
check(count($stRefl) === 1, 'crypto: what encrypt is given never shows in a trace (SensitiveParameter)');
$stSeqKey = $stSeq();

// Watch link: on the Stream page (the car form no longer has it); also for a car with no stream.
$stForm('/garage/' . $stCar . '/stream/youtube', $stEng, ['watch_url' => 'https://www.youtube.com/live/new42']);
check($a->find('assets', $stCar)['live_youtube_url'] === 'https://www.youtube.com/live/new42' && $stSeq() === $stSeqKey, 'watch link: saved to the car (the live page\'s field), no config change for the host');
$stForm('/garage/' . $stCar . '/stream/youtube', $stEng, ['watch_url' => 'javascript:alert(1)']);
check($a->find('assets', $stCar)['live_youtube_url'] === 'https://www.youtube.com/live/new42', 'watch link: not a web address is refused');
$stForm('/garage/' . $stCarNo . '/stream/youtube', $stEng, ['watch_url' => 'https://www.youtube.com/channel/UCabc']);
check($a->find('assets', $stCarNo)['live_youtube_url'] === 'https://www.youtube.com/channel/UCabc' && str_contains($stCall('GET', '/garage/' . $stCarNo . '/stream', $stEng)->body, 'name="watch_url"'), 'watch link: a car with no stream sets it on its Stream page too');
$stForm('/garage/' . $stCarNo . '/stream/youtube', $stEng, ['watch_url' => '']);
check($a->find('assets', $stCarNo)['live_youtube_url'] === null, 'watch link: blank clears it');
$stForm('/garage/' . $stCarNo . '/stream/youtube', $stEng, ['watch_url' => 'www.youtube.com/live/stripped99']);
check($a->find('assets', $stCarNo)['live_youtube_url'] === 'https://www.youtube.com/live/stripped99', 'watch link: as a browser sends it (rw.js strips https://), it gets https:// back');
$stForm('/garage/' . $stCarNo . '/stream/youtube', $stEng, ['watch_url' => 'not a web address']);
check($a->find('assets', $stCarNo)['live_youtube_url'] === 'https://www.youtube.com/live/stripped99' && \RaceWorks\Core\Form::webAddress('http://x.example/a') === 'http://x.example/a', 'watch link: still refused when it is not a web address; http:// is kept');
check(!str_contains($stCall('GET', '/garage/' . $stCar . '/edit', $stEng)->body, 'live_youtube_url'), 'car form: the YouTube live URL field has moved to the Stream page');

// Pull feeds.
$stFeedPost = fn (string $sess, array $post) => $stForm('/garage/' . $stCar . '/stream/feeds', $sess, $post);
check($stFeedPost($stView, ['name' => 'Viewer feed'])->status === 403 && !$a->all('SELECT id FROM car_stream_feeds WHERE team_id = :team_id', []), 'pull feeds: a viewer cannot make one');
$stFeedPost($stEng, ['name' => 'Speedvision', 'for_whom' => 'SV truck, call Dana']);
$stF1 = $a->one('SELECT * FROM car_stream_feeds WHERE team_id = :team_id AND name = :n', ['n' => 'Speedvision']);
$stP1 = Crypto::decrypt($stF1['path_enc']);
check($stF1 !== null && preg_match('/^pgm-[A-Za-z0-9_-]{32}$/', (string) $stP1) === 1 && !str_contains($stF1['path_enc'], $stP1) && $stSeq() === $stSeqKey + 1, 'pull feeds: made with a secret path (pgm- and 32), stored encrypted; config_seq up');
check($stJ($stConfig())['pull_feeds'] === [['id' => $stF1['id'], 'name' => 'Speedvision', 'path' => $stP1, 'max_readers' => 2]], 'stream config: the host gets the feed with its path and the 2-reader limit');
$stFeedPost($stEng, ['name' => '  ']);
check(count($a->all('SELECT id FROM car_stream_feeds WHERE team_id = :team_id', [])) === 1, 'pull feeds: a blank name is refused');
$stEngPage = $stPage($stEng);
$stViewPage = $stPage($stView);
check(!str_contains($stEngPage, $stP1) && !str_contains($stViewPage, $stP1) && !str_contains($stCall('GET', '/garage/' . $stCar . '/stream.json', $stEng)->body, $stP1), 'pull feeds: the path is on no page and not in stream.json');
check(str_contains($stEngPage, 'SV truck, call Dana') && str_contains($stEngPage, 'data-feed-copy=') && str_contains($stViewPage, 'Speedvision') && !str_contains($stViewPage, 'data-feed-copy=') && !str_contains($stViewPage, '/revoke'), 'pull feeds: everyone sees the list; Copy, Replace and Revoke only for editors');
check(!str_contains($stViewPage, 'SV truck, call Dana') && !str_contains($stAudits(), 'SV truck, call Dana'), 'pull feeds: who a feed is for (contact details) is for editors only, and not in the log');
check(str_contains($stEngPage, 'data-row="' . $stF1['id'] . '"') && str_contains($stEngPage, 'data-swipe="left"') && str_contains($stEngPage, 'data-legacy-feed'), 'pull feeds: rows are lists.js rows with swipe actions; the hand-made feed has its row');
// Copy link: only once the host has said where it is; audited.
$stLinkPost = fn (string $sess, string $feed) => $stCall('POST', '/garage/' . $stCar . '/stream/feeds/' . $feed . '/link', $sess, null, '{}');
check($stLinkPost($stEng, $stF1['id'])->status === 409 && str_contains($stJ($stLinkPost($stEng, $stF1['id']))['error'], 'address'), 'feed link: none before the host reports its address');
$stStatus2 = $stStatus + ['config' => ['applied_seq' => $stSeq(), 'error' => null], 'pull_base' => 'rtmp://65.191.8.113:1935', 'pull_feeds' => [['id' => $stF1['id'], 'up' => true, 'readers' => 1], ['id' => 'not-a-uuid', 'readers' => 9]], 'overlay' => ['look' => 'c']];
$stCall('POST', '/api/stream/' . $stCar . '/status', null, $stKey, json_encode($stStatus2));
$stSum = Stream::view($a, Stream::record($a, $stCar))['status'];
check($stSum['pull_base'] === 'rtmp://65.191.8.113:1935' && $stSum['pull_feeds'] === [['id' => $stF1['id'], 'up' => true, 'readers' => 1]] && $stSum['config'] === ['applied_seq' => $stSeq(), 'error' => null] && $stSum['overlay'] === ['look' => 'c'], 'stream status: the new fields reach the page, feeds with a bad id dropped');
check(Stream::summary(json_encode(['pull_base' => 'javascript:alert(1)', 'pull_feeds' => 'x', 'overlay' => 'c']))['pull_base'] === null && Stream::summary(json_encode(['pull_feeds' => 'x']))['pull_feeds'] === [] && Stream::summary(json_encode(['overlay' => 'c']))['overlay'] === ['look' => null], 'stream status: a pull_base that is not rtmp, or fields of the wrong type, are dropped');
check($stLinkPost($stView, $stF1['id'])->status === 403, 'feed link: a viewer cannot get it');
$stLink = $stLinkPost($stEng, $stF1['id']);
check($stLink->status === 200 && $stJ($stLink) === ['link' => 'rtmp://65.191.8.113:1935/' . $stP1] && str_contains((string) $stLink->headers['Cache-Control'], 'no-store'), 'feed link: an editor gets pull_base/path, not cached');
db()->run('UPDATE car_streams SET status_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL ' . (Stream::STALE_S + 5) . ' SECOND) WHERE asset_id = :a', ['a' => $stCar]);
check($stLinkPost($stEng, $stF1['id'])->status === 409 && str_contains($stJ($stLinkPost($stEng, $stF1['id']))['error'], 'may have changed'), 'feed link: none from a stale status (the host may have moved)');
db()->run('UPDATE car_streams SET status_at = UTC_TIMESTAMP() WHERE asset_id = :a', ['a' => $stCar]);
check(Stream::summary(json_encode(['pull_base' => "rtmp://1.2.3.4:1935\n"]))['pull_base'] === null, 'stream status: a pull_base with a trailing newline is dropped');
check(Stream::describeAudit(Stream::auditEntries($a, $stRec['id'])[0], 'UTC') === 'pull feed "Speedvision" link copied', 'feed link: copying is audited');
// Replace link and revoke.
$stSeqF = $stSeq();
check($stForm('/garage/' . $stCar . '/stream/feeds/' . $stF1['id'] . '/replace', $stView, [])->status === 403, 'feed replace: not for a viewer');
$stForm('/garage/' . $stCar . '/stream/feeds/' . $stF1['id'] . '/replace', $stEng, []);
$stP1b = Crypto::decrypt($a->find('car_stream_feeds', $stF1['id'])['path_enc']);
check($stP1b !== $stP1 && preg_match('/^pgm-[A-Za-z0-9_-]{32}$/', (string) $stP1b) === 1 && $stSeq() === $stSeqF + 1 && $stJ($stConfig())['pull_feeds'][0]['path'] === $stP1b && $stJ($stConfig())['pull_feeds'][0]['id'] === $stF1['id'], 'feed replace: the same feed gets a new path; the host is told');
for ($i = 2; $i <= Stream::MAX_FEEDS; $i++) {
	$stFeedPost($stEng, ['name' => 'Feed ' . $i]);
}
$stFeedPost($stEng, ['name' => 'One too many']);
check((int) $a->value('SELECT COUNT(*) FROM car_stream_feeds WHERE team_id = :team_id AND revoked_at IS NULL', []) === Stream::MAX_FEEDS && !str_contains($stPage($stEng), 'name="for_whom"'), 'pull feeds: at most ' . Stream::MAX_FEEDS . ' at once; the Create form goes away at the limit');
$stSeqR = $stSeq();
$stForm('/garage/' . $stCar . '/stream/feeds/' . $stF1['id'] . '/revoke', $stEng, []);
$stF1r = $a->find('car_stream_feeds', $stF1['id']);
check($stF1r['path_enc'] === null && $stF1r['revoked_at'] !== null && $stF1r['revoked_by'] !== null && $stSeq() === $stSeqR + 1 && !in_array($stF1['id'], array_column($stJ($stConfig())['pull_feeds'], 'id'), true) && count($stJ($stConfig())['pull_feeds']) === Stream::MAX_FEEDS - 1, 'feed revoke: the path is wiped, the record kept, the host drops it');
check($stLinkPost($stEng, $stF1['id'])->status === 409 && throws(fn () => Stream::replaceFeedLink($a, Stream::record($a, $stCar), $stF1['id'])) && throws(fn () => Stream::revokeFeed($a, Stream::record($a, $stCar), $stF1['id'], null)), 'feed revoke: a revoked feed has no link and can\'t be replaced or revoked again');
check(str_contains($stPage($stEng), 'revoked') && str_contains($stPage($stEng), 'name="for_whom"'), 'feed revoke: shown as revoked; Create comes back under the limit');
check(throws(fn () => Stream::replaceFeedLink($b, ['id' => $stRec['id']] + Stream::record($a, $stCar), $a->value("SELECT id FROM car_stream_feeds WHERE team_id = :team_id AND revoked_at IS NULL LIMIT 1", []))), 'pull feeds: another team cannot touch them');
// Replace racing revoke: the replace waits for the revoke's lock, then finds the feed revoked.
$stRaceFeed = $a->value('SELECT id FROM car_stream_feeds WHERE team_id = :team_id AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1', []);
$stRaceProc = proc_open([PHP_BINARY, __DIR__ . '/telemetry-worker.php', $host, $user, $pass, $name, $teamA, 'feed-revoke', $stRaceFeed, '0'], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $stRacePipes);
usleep(500_000);
$stRaceThrew = throws(fn () => Stream::replaceFeedLink($a, Stream::record($a, $stCar), $stRaceFeed));
$stRaceOut = trim(stream_get_contents($stRacePipes[1]) . stream_get_contents($stRacePipes[2]));
proc_close($stRaceProc);
check($stRaceThrew && $a->find('car_stream_feeds', $stRaceFeed)['revoked_at'] !== null && $a->find('car_stream_feeds', $stRaceFeed)['path_enc'] === null, 'feed replace racing a revoke: refused, and the revoked feed keeps no path (' . $stRaceOut . ')');
// A feed whose path can't be decrypted (after an app_key change) shows as needing a new link, on the page and in the status.
$stBadFeed = $a->value('SELECT id FROM car_stream_feeds WHERE team_id = :team_id AND revoked_at IS NULL ORDER BY created_at LIMIT 1', []);
db()->run("UPDATE car_stream_feeds SET path_enc = 'v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' WHERE id = :id", ['id' => $stBadFeed]);
check(Stream::view($a, Stream::record($a, $stCar))['feeds_unreadable'] === 1 && str_contains($stPage($stEng), 'needs a new link') && !in_array($stBadFeed, array_column($stJ($stConfig())['pull_feeds'], 'id'), true), 'pull feeds: one that can\'t be decrypted needs a new link, on the page and in the status; the host is not sent it');
Stream::replaceFeedLink($a, Stream::record($a, $stCar), $stBadFeed);
check(Stream::view($a, Stream::record($a, $stCar))['feeds_unreadable'] === 0, 'pull feeds: Replace link mends it');
$stAll = $stAudits();
check(!str_contains($stAll, $stP1) && !str_contains($stAll, $stP1b) && !str_contains($stAll, 'pgm-') && !str_contains($stAll, $stYtKey2), 'audit: no key and no feed path anywhere in the log');

// Overlay: the car's look and layout (shared with its OBS page); the host is told.
$stSeqO = $stSeq();
check($stForm('/garage/' . $stCar . '/stream/overlay', $stView, ['look' => 'c', 'pos' => 'bl'])->status === 403, 'overlay: not for a viewer');
$stForm('/garage/' . $stCar . '/stream/overlay', $stEng, ['look' => 'c', 'pos' => 'bl']);
check($a->find('assets', $stCar)['live_layout'] === '{"hud":{"pos":"bl"}}' && $stSeq() === $stSeqO + 1 && $stJ($stConfig())['overlay'] === ['look' => 'c', 'layout' => ['hud' => ['pos' => 'bl']]], 'overlay: the HUD position goes into the car\'s layout and to the host');
check(Stream::describeAudit(Stream::auditEntries($a, $stRec['id'])[0], 'UTC') === 'overlay HUD position default → bl', 'overlay: audited in the stream log, in words');
$stForm('/garage/' . $stCar . '/stream/overlay', $stEng, ['look' => 'c', 'pos' => 'bl']);
check($stSeq() === $stSeqO + 1, 'overlay: saving the same thing changes nothing');
$a->update('assets', $stCar, ['live_layout' => '{"hud":{"pos":"bl","scale":0.8},"flagTab":{"y":10}}']);
$stForm('/garage/' . $stCar . '/stream/overlay', $stEng, ['look' => 'c', 'pos' => '']);
check(json_decode($a->find('assets', $stCar)['live_layout'], true) === ['hud' => ['scale' => 0.8], 'flagTab' => ['y' => 10]], 'overlay: the default position clears pos and keeps the rest of the layout');
$stForm('/garage/' . $stCar . '/stream/overlay', $stEng, ['look' => 'c', 'pos' => 'nowhere']);
$stForm('/garage/' . $stCar . '/stream/overlay', $stEng, ['look' => 'z', 'pos' => 'bl']);
check(json_decode($a->find('assets', $stCar)['live_layout'], true) === ['hud' => ['scale' => 0.8], 'flagTab' => ['y' => 10]], 'overlay: an unknown position or look is refused');
$stForm('/garage/' . $stCar . '/stream/overlay', $stEng, ['look' => 'b', 'pos' => 'tl']);
check($a->find('assets', $stCar)['live_look'] === 'b' && json_decode($a->find('assets', $stCar)['live_layout'], true) === ['hud' => ['scale' => 0.8], 'flagTab' => ['y' => 10]] && $stJ($stConfig())['overlay']['look'] === 'b', 'overlay: look B keeps C\'s layout');
$stForm('/garage/' . $stCar . '/stream/overlay', $stEng, ['look' => 'c', 'pos' => 'tl']);
check(json_decode($a->find('assets', $stCar)['live_layout'], true) === ['hud' => ['scale' => 0.8, 'pos' => 'tl'], 'flagTab' => ['y' => 10]], 'overlay: back on look C, its layout is all there');
check(Live::cleanLayout('b', '{"hud": {"pos": "bl"}, "tower": {"y": 5}}')[1] === null && Live::cleanLayout('c', '{"nope": {}}')[1] !== null, 'overlay layout: either look\'s blocks are kept; unknown blocks are still refused');
$stForm('/garage/' . $stCar . '/stream/overlay', $stEng, ['look' => 'b', 'pos' => '']);
$stSeqE = $stSeq();
Auth::reset();
$_SERVER['HTTP_COOKIE'] = '';
Auth::useTeamForDisplay(db()->one('SELECT * FROM teams WHERE id = :id', ['id' => $teamA]));
$stAssetsDef = \RaceWorks\Resources::get('assets');
$stBefore = $a->find('assets', $stCar);
($stAssetsDef['after_save'])($stCar, ['live_look' => 'c', 'live_layout' => $stBefore['live_layout'], 'tank_capacity_l' => $stBefore['tank_capacity_l']], $stBefore, null, []);
check($stSeq() === $stSeqE + 1, 'car form: changing the overlay look there tells the host too');
($stAssetsDef['after_save'])($stCar, ['live_look' => 'b', 'live_layout' => $stBefore['live_layout'], 'tank_capacity_l' => $stBefore['tank_capacity_l']], $stBefore, null, []);
check($stSeq() === $stSeqE + 1, 'car form: saving with the same overlay does not');

// ── Sentinel: the bridge's read of the car's in-car video settings, Check now and Apply ──
use RaceWorks\Sentinel;

$a->update('assets', $stCar, ['podium_device' => 'SENTDEV']);
$snNow = (int) floor(microtime(true) * 1000);
$snEntry = fn (string $state, array $over = []) => $over + [
	'asset_id' => $stCar, 'number' => '979', 'serial' => 'PROD-1054', 'state' => $state, 'checked_utc' => $snNow - 60000, 'error' => null,
	'settings' => [
		['key' => 'streaming_endpoint', 'label' => 'Destination', 'ok' => $state !== 'drift', 'want' => 'zeus ingest · rtmp://203.0.113.7:1935/live2/•••', 'have' => 'YouTube · rtmp://a.rtmp.youtube.com/live2/•••'],
		['key' => 'add_gps_overlay', 'label' => 'GPS overlay', 'ok' => $state !== 'drift', 'want' => false, 'have' => $state === 'drift'],
		['key' => 'auto_start_speed_threshold', 'label' => 'Auto-start speed (mph)', 'ok' => true, 'want' => 20, 'have' => 20],
	],
	'system_operations' => 'save', 'start_needed' => true,
	'device' => ['status' => 'UNKNOWN', 'last_seen_utc' => null, 'frames_streamed' => 0],
	'last_apply' => null,
];
$snReport = fn (string $bridge, array $entries, array $acks = []) => (new Bridge($a))->report(['bridge_id' => $bridge, 'cars' => [], 'sentinel' => $entries, 'commands' => $acks]);

// Before any bridge reports it: no Sentinel, and the buttons are refused.
check(Sentinel::view($a, $stCar) === null && Stream::view($a, Stream::record($a, $stCar))['sentinel'] === null, 'sentinel: none until a bridge reports it');
check(throws(fn () => Sentinel::command($a, $stCar, 'sentinel_check', false, null)), 'sentinel: Check now is refused while no bridge reports the car\'s Sentinel');

// The report is kept per car, reduced to the shown fields; a stream key that slipped through is masked.
$snReport('zeus-bridge', [
	$snEntry('drift', ['error' => 'Sentinel said: bad rtmp://1.2.3.4:1935/live2/REALKEY123 here', 'secret_extra' => 'never']),
	['asset_id' => $stB, 'state' => 'ok'], ['asset_id' => 'not-a-uuid', 'state' => 'ok'], ['asset_id' => null, 'state' => 'ok'],
]);
$snSt = Sentinel::status($a, $stCar);
check($snSt['state'] === 'drift' && $snSt['bridge_id'] === 'zeus-bridge' && count($snSt['settings']) === 3 && $snSt['start_needed'] === true && !array_key_exists('secret_extra', $snSt), 'sentinel store: the car\'s entry is kept with its bridge, only the known fields');
check(!str_contains((string) $snSt['error'], 'REALKEY123') && str_contains((string) $snSt['error'], 'rtmp://1.2.3.4:1935/live2/•••'), 'sentinel store: an unredacted rtmp key is masked before it is stored');
check((int) db()->value('SELECT COUNT(*) FROM sentinel_status') === 1, 'sentinel store: entries for another team\'s car or no car are dropped');
check(Sentinel::clean(['state' => 'weird', 'settings' => 'x', 'start_needed' => 'yes'])['state'] === 'unknown' && Sentinel::clean(['settings' => 'x'])['settings'] === [] && Sentinel::clean(['start_needed' => 'yes'])['start_needed'] === false, 'sentinel clean: wrong types are dropped, an unknown state is unknown');
check(Sentinel::mask('zeus ingest · rtmp://h:1935/live2/abc') === 'zeus ingest · rtmp://h:1935/live2/•••' && Sentinel::mask('rtmp://h:1935/live2/•••') === 'rtmp://h:1935/live2/•••' && Sentinel::mask('no url here') === 'no url here', 'sentinel mask: the last path segment of an rtmp URL');

// The page sees it with the stream: drift, start needed; the light warns.
$snView = Stream::view($a, Stream::record($a, $stCar))['sentinel'];
check($snView['state'] === 'drift' && $snView['drift'] === 2 && $snView['start_needed'] === true && $snView['start_url'] === Sentinel::START_URL && $snView['stale'] === false && $snView['checked_age_s'] >= 59 && $snView['pending'] === [], 'sentinel view: drift counted, start needed, fresh');
check(Sentinel::view($a, $stCar, time() + Sentinel::STALE_S + 120)['stale'] === true, 'sentinel view: a read older than 15 min is stale');
check(str_contains($stCall('GET', '/garage/' . $stCar . '/stream.json', $stView)->body, '"sentinel":{"state":"drift"') && str_contains($stCall('GET', '/strategy/' . $stPlan . '/state', $stEng)->body, '"start_needed":true'), 'sentinel: stream.json and the run sheet\'s poll carry it, for viewers too');
check(str_contains($stPage($stEng), 'class="sentinel-panel" data-can-edit="1"') && str_contains($stPage($stView), 'class="sentinel-panel"></div>'), 'sentinel: the Stream page has the section, with the buttons for editors only');

// Check now and Apply: sheet-edit permission, JSON, audited, one per press.
$snPost = fn (?string $sess, string $kind, array $body = []) => $stCall('POST', '/garage/' . $stCar . '/sentinel/' . $kind, $sess, null, json_encode($body));
check($snPost($stView, 'check')->status === 403 && $snPost($stEng, 'check', [])->status === 200, 'sentinel check: a viewer cannot; an engineer can');
check($stCall('POST', '/garage/' . $stCar . '/sentinel/check', $stEng, null, '{}', null)->status === 419, 'sentinel check: the form token is needed');
$snPost($stEng, 'check');
check((int) $a->value("SELECT COUNT(*) FROM sentinel_commands WHERE team_id = :team_id AND kind = 'sentinel_check'", []) === 1, 'sentinel check: a second press while one is pending is the same command');
check(Stream::describeAudit(Stream::auditEntries($a, $stRec['id'])[0], 'UTC') === 'Sentinel Check now sent', 'sentinel check: audited on the stream');
// With the host's fresh status showing the car feed up, an unconfirmed Apply is refused here too.
db()->run('UPDATE car_streams SET status_at = UTC_TIMESTAMP() WHERE asset_id = :a', ['a' => $stCar]);
$snUp = $snPost($stEng, 'apply', ['confirm_stream_risk' => false]);
check(Stream::carFeedUp(Stream::record($a, $stCar)) && $snUp->status === 422 && str_contains((string) $snUp->body, 'stream is up') && (int) $a->value("SELECT COUNT(*) FROM sentinel_commands WHERE team_id = :team_id AND kind = 'sentinel_apply'", []) === 0, 'sentinel apply: refused unconfirmed while the car feed is up');
db()->run('UPDATE car_streams SET status_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL ' . (Stream::STALE_S + 5) . ' SECOND) WHERE asset_id = :a', ['a' => $stCar]);
check(!Stream::carFeedUp(Stream::record($a, $stCar)), 'stream: a stale status does not show the car feed up');
$snApply = $snPost($stEng, 'apply', ['confirm_stream_risk' => false]);
check($snApply->status === 200 && $stJ($snApply)['stream']['sentinel']['pending'] === ['sentinel_apply', 'sentinel_check'], 'sentinel apply: queued; the answer shows both waiting');
$snPost($stEng, 'apply', ['confirm_stream_risk' => true]);
check((int) $a->value("SELECT COUNT(*) FROM sentinel_commands WHERE team_id = :team_id AND kind = 'sentinel_apply'", []) === 2 && Stream::describeAudit(Stream::auditEntries($a, $stRec['id'])[0], 'UTC') === 'Sentinel Apply sent (stream risk confirmed)', 'sentinel apply: a confirmed apply is a new command, audited as such');

// GET /api/bridge: offered only to the bridge that reports the car's Sentinel, after the fuel commands.
$snCar = fn (array $follow) => array_values(array_filter($follow['cars'], fn ($c) => $c['asset_id'] === $stCar))[0] ?? null;
$snCmds = $snCar((new Bridge($a))->follow(null, 'zeus-bridge'))['commands'];
check(array_column($snCmds, 'kind') === ['sentinel_check', 'sentinel_apply', 'sentinel_apply'] && $snCmds[1]['confirm_stream_risk'] === false && $snCmds[2]['confirm_stream_risk'] === true && !array_key_exists('confirm_stream_risk', $snCmds[0]) && is_int($snCmds[0]['created_utc']), 'bridge follow: the Sentinel bridge gets check and apply, apply with confirm_stream_risk');
check($snCar((new Bridge($a))->follow(null, 'laptop'))['commands'] === [] && $snCar((new Bridge($a))->follow(null))['commands'] === [], 'bridge follow: another bridge is not offered them');

// Acks: only from the car's Sentinel bridge; the message masked.
$snIds = array_column($snCmds, 'id');
(new Bridge($a))->report(['bridge_id' => 'laptop', 'cars' => [], 'commands' => [['id' => $snIds[0], 'status' => 'applied', 'message' => 'checked']]]);
check($a->find('sentinel_commands', $snIds[0])['status'] === 'pending', 'sentinel ack: another bridge\'s ack is ignored');
$snReport('zeus-bridge', [$snEntry('drift')], [
	['id' => $snIds[0], 'status' => 'applied', 'message' => 'checked: 2 settings differ', 'applied_utc' => $snNow],
	['id' => $snIds[1], 'status' => 'failed', 'message' => 'the car is moving: rtmp://h:1935/live2/SECRETKEY'],
]);
check($a->find('sentinel_commands', $snIds[0])['status'] === 'applied' && $a->find('sentinel_commands', $snIds[0])['message'] === 'checked: 2 settings differ' && $a->find('sentinel_commands', $snIds[1])['status'] === 'failed' && !str_contains((string) $a->find('sentinel_commands', $snIds[1])['message'], 'SECRETKEY'), 'sentinel ack: applied and failed are recorded, messages masked');
$snReport('zeus-bridge', [$snEntry('drift')], [['id' => $snIds[0], 'status' => 'failed', 'message' => 'again']]);
check($a->find('sentinel_commands', $snIds[0])['status'] === 'applied', 'sentinel ack: each command is acked once');
// The confirmed apply is still pending; once it fails too, the next Apply is offered with the confirmation.
$snReport('zeus-bridge', [$snEntry('drift')], [['id' => $snIds[2], 'status' => 'applied', 'message' => 'saved GPS overlay, Destination. Press Start in Sentinel.']]);
check(Sentinel::view($a, $stCar)['apply_needs_confirm'] === false && Sentinel::view($a, $stCar)['commands'][0]['message'] === 'saved GPS overlay, Destination. Press Start in Sentinel.', 'sentinel view: the last Apply\'s message, shown under the buttons');
$snPost($stEng, 'apply', ['confirm_stream_risk' => false]);
$snLast = $a->value("SELECT id FROM sentinel_commands WHERE team_id = :team_id AND status = 'pending'", []);
$snReport('zeus-bridge', [$snEntry('drift')], [['id' => $snLast, 'status' => 'failed', 'message' => 'the car is moving: speed 42 mph 3 s ago']]);
check(Sentinel::view($a, $stCar)['apply_needs_confirm'] === true, 'sentinel view: a refused unconfirmed Apply asks for the confirmation next time');
$snPost($stEng, 'apply', ['confirm_stream_risk' => false]);
$snLast = $a->value("SELECT id FROM sentinel_commands WHERE team_id = :team_id AND status = 'pending' AND kind = 'sentinel_apply'", []);
$snReport('zeus-bridge', [$snEntry('drift')], [['id' => $snLast, 'status' => 'failed', 'message' => 'Sentinel answered HTTP 500']]);
check(Sentinel::view($a, $stCar)['apply_needs_confirm'] === false, 'sentinel view: an unconfirmed Apply that failed for another reason does not ask for the confirmation');
// A message that grows when masked is cut after masking, and the report goes through.
$snPost($stEng, 'apply', ['confirm_stream_risk' => false]);
$snLast = $a->value("SELECT id FROM sentinel_commands WHERE team_id = :team_id AND status = 'pending' AND kind = 'sentinel_apply'", []);
$snLong = substr(str_repeat('rtmp://h/a/b ', 20), 0, 250);
check(!throws(fn () => $snReport('zeus-bridge', [$snEntry('drift')], [['id' => $snLast, 'status' => 'failed', 'message' => $snLong]])), 'sentinel ack: a 250-character message that grows when masked does not fail the report');
$snLongRow = $a->find('sentinel_commands', $snLast);
check($snLongRow['status'] === 'failed' && mb_strlen((string) $snLongRow['message']) <= 250 && str_contains((string) $snLongRow['message'], '•••'), 'sentinel ack: masked first, then cut to fit');
// One ack the database refuses is stored with a placeholder; the rest carry on.
$snTries = [];
Bridge::storeAcks([['id' => 'a1', 'status' => 'failed', 'message' => 'bad', 'at' => 'x'], ['id' => 'a2', 'status' => 'applied', 'message' => 'ok', 'at' => 'x']], function (array $ack) use (&$snTries) {
	$snTries[] = $ack['id'] . ':' . $ack['message'];
	if ($ack['message'] === 'bad') {
		throw new \PDOException('Data too long');
	}
});
check($snTries === ['a1:bad', 'a1:The bridge\'s message could not be stored.', 'a2:ok'], 'bridge acks: one the database refuses is stored with a placeholder and the others carry on');
// Whether telemetry shows the car standing, for Apply's stream-risk warning.
$mvCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Motion car', 'base_km' => 0]);
$mvNow = (int) floor(microtime(true) * 1000);
check(Sentinel::motion($a, $mvCar, $mvNow) === 'idle', 'sentinel motion: no telemetry at all is idle');
$mvSession = $a->insert('telemetry_sessions', ['asset_id' => $mvCar, 'podium_event_device_id' => 'ed-motion', 'channels_json' => json_encode([['name' => 'Speed', 'units' => 'mph']]), 'last_seen_at' => gmdate('Y-m-d H:i:s')]);
$mvAt = fn (int $ms) => gmdate('Y-m-d H:i:s', intdiv($ms, 1000)) . sprintf('.%03d', $ms % 1000);
$mvSamples = function (array $speeds, int $endAgoMs, int $stepMs = 1000) use ($mvSession, $teamA, $mvNow, $mvAt): void {
	db()->run('DELETE FROM telemetry_samples WHERE session_id = :s', ['s' => $mvSession]);
	foreach (array_values($speeds) as $i => $v) {
		$at = $mvNow - $endAgoMs - (count($speeds) - 1 - $i) * $stepMs;
		db()->run('INSERT INTO telemetry_samples (session_id, at, team_id, data_json) VALUES (:s, :at, :t, :d)', ['s' => $mvSession, 'at' => $mvAt($at), 't' => $teamA, 'd' => json_encode($v === null ? [] : ['Speed' => $v])]);
	}
};
$mvSamples(array_fill(0, 36, 0), 2000);
check(Sentinel::motion($a, $mvCar, $mvNow) === 'standing', 'sentinel motion: 35 s of samples at 0 mph, the latest 2 s old, is standing');
$mvSamples(array_merge([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3], array_fill(0, 15, 0)), 2000);
check(Sentinel::motion($a, $mvCar, $mvNow) === null, 'sentinel motion: one sample at 3 mph in the last 30 s is not standing');
$mvSamples(array_fill(0, 20, 0), 2000);
check(Sentinel::motion($a, $mvCar, $mvNow) === null, 'sentinel motion: only 20 s of samples is not standing');
$mvSamples(array_fill(0, 6, 0), 2000, 7000);
check(Sentinel::motion($a, $mvCar, $mvNow) === null, 'sentinel motion: samples more than 5 s apart are not standing');
$mvSamples(array_fill(0, 36, 0), 15000);
check(Sentinel::motion($a, $mvCar, $mvNow) === null, 'sentinel motion: the latest sample 15 s old is not standing (nor idle)');
$mvSamples(array_fill(0, 36, 0), -60000);
check(Sentinel::motion($a, $mvCar, $mvNow) === null, 'sentinel motion: samples stamped 60 s in the future (a fast device clock) are not standing');
$mvSamples(array_fill(0, 36, 0), -1000);
check(Sentinel::motion($a, $mvCar, $mvNow) === 'standing', 'sentinel motion: a latest sample 1 s ahead is still standing');
$mvSamples(array_merge(array_fill(0, 20, 0), [null], array_fill(0, 15, 0)), 2000);
check(Sentinel::motion($a, $mvCar, $mvNow) === null, 'sentinel motion: a sample with no speed is not standing');
$mvSamples(array_fill(0, 36, 0), 11 * 60 * 1000);
check(Sentinel::motion($a, $mvCar, $mvNow) === 'idle', 'sentinel motion: nothing for over 10 min is idle');
$mvSamples(array_fill(0, 36, 0), 2000);
$a->update('telemetry_sessions', $mvSession, ['channels_json' => json_encode([['name' => 'RPM', 'units' => '']])]);
check(Sentinel::motion($a, $mvCar, $mvNow) === null, 'sentinel motion: no speed channel is not standing');
check(array_key_exists('motion', Sentinel::view($a, $stCar)), 'sentinel view: carries motion for Apply');
// Apply needs drift.
$snReport('zeus-bridge', [$snEntry('ok')]);
check($snPost($stEng, 'apply')->status === 422 && Stream::view($a, Stream::record($a, $stCar))['sentinel']['drift'] === 0, 'sentinel apply: refused when the last read shows nothing differs');
// Expiry: one nobody acked in 5 minutes fails.
$snPost($stEng, 'check');
$snOld = $a->value("SELECT id FROM sentinel_commands WHERE team_id = :team_id AND status = 'pending'", []);
db()->run("UPDATE sentinel_commands SET created_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 301 SECOND) WHERE status = 'pending'");
Sentinel::view($a, $stCar);
check($a->find('sentinel_commands', $snOld)['status'] === 'expired' && str_contains((string) $a->find('sentinel_commands', $snOld)['message'], 'Expired') && $snCar((new Bridge($a))->follow(null, 'zeus-bridge'))['commands'] === [], 'sentinel: a command nobody picked up in 5 min expires and is no longer offered');
$snReport('zeus-bridge', [$snEntry('ok')], [['id' => $snOld, 'status' => 'applied', 'message' => 'checked: as wanted', 'applied_utc' => 1765065543000]]);
check($a->find('sentinel_commands', $snOld)['status'] === 'applied' && $a->find('sentinel_commands', $snOld)['message'] === 'Expired, then applied at 23:59:03 UTC: checked: as wanted', 'sentinel ack: a late ack after expiry is recorded, saying so');
// Commands made within one second keep their order: one clock read per stamp.
$snPrev = Convert::nowDt();
$snFirst = $snPrev;
$snBack = 0;
$snUntil = microtime(true) + 1.1;
while (microtime(true) < $snUntil) {
	$snT = Convert::nowDt();
	$snBack += $snT < $snPrev ? 1 : 0;
	$snPrev = $snT;
}
check($snBack === 0 && substr($snPrev, 0, 19) !== substr($snFirst, 0, 19), 'time: stamps taken in order across a second boundary sort in order');
// Fuel acks still work beside Sentinel ones (one shared reading of the acks).
check(Bridge::acks([['id' => $snIds[0], 'status' => 'applied', 'message' => str_repeat('x', 300), 'applied_utc' => 5], ['id' => 'x', 'status' => 'applied'], ['id' => $snIds[1], 'status' => 'odd']], 250)[0]['message'] === str_repeat('x', 250) && count(Bridge::acks([['id' => 'x', 'status' => 'applied'], ['id' => $snIds[1], 'status' => 'odd']], 250)) === 0, 'bridge acks: checked once for both kinds of command');
$a->update('assets', $stCar, ['podium_device' => null]);
Auth::reset();
$_SERVER['HTTP_COOKIE'] = '';
Auth::useTeamForDisplay(db()->one('SELECT * FROM teams WHERE id = :id', ['id' => $teamA]));

// ── Navigation: page headers, the up-link, forms without history ─────────────
use RaceWorks\Core\Response;
use RaceWorks\Resources;

Auth::useTeamForDisplay(db()->one('SELECT * FROM teams WHERE id = :id', ['id' => $teamA]));

// The up-link goes to the last item of the trail; ancestors come before it.
$up = nav_up([['Garage', '/parts'], ['Sets & <wheels>', '/parts/sets?type=t1']]);
check(str_contains($up, '<a class="up" href="/parts/sets?type=t1" tabindex="-1" aria-hidden="true">'), 'the chevron goes to the parent');
check(str_contains($up, '<a href="/parts/sets?type=t1" class="parent" rel="up">Sets &amp; &lt;wheels&gt;</a>'), 'the parent link is the last item, escaped');
check(str_contains($up, '<span class="anc"><a href="/parts">Garage</a>'), 'ancestors come before the parent');
check(strpos($up, '/parts"') < strpos($up, 'class="parent"'), 'the trail reads top first');
check(nav_up([]) === '', 'no trail, no up-link');
$upC = nav_up([['COTA <6h>', '/events/1/strategy']], true);
check(str_contains($upC, 'class="nav-up nav-up-compact"'), 'the run sheet strip gets the compact up-link');
check(str_contains($upC, '<a class="up" href="/events/1/strategy" rel="up" aria-label="Up to COTA &lt;6h&gt;">') && str_contains($upC, 'class="parent" tabindex="-1" aria-hidden="true"'), 'compact: the chevron is the keyboard and screen-reader link, named for the parent');
check(substr_count($up, 'aria-hidden') === 1 && substr_count($upC, 'aria-hidden') === 1, 'exactly one of chevron and parent is hidden from assistive tech');

$head = page_head('Brake <service>', [['Jobs', '/jobs']], ['meta' => '<b>3</b> of 5 done', 'actions' => '<a class="btn">Edit</a>', 'after_title' => ' <span class="mode-tag">template</span>']);
check(str_contains($head, '<h1>Brake &lt;service&gt; <span class="mode-tag">template</span></h1>'), 'the title is escaped; the tag after it is not');
check(str_contains($head, '<div class="meta"><b>3</b> of 5 done</div>') && str_contains($head, '<div class="actions"><a class="btn">Edit</a></div>'), 'meta and actions are placed as given');
check(strpos($head, 'nav-up') < strpos($head, '<h1>'), 'the up-link sits above the title');
$top = page_head('Jobs', [], ['actions' => '  ', 'meta' => '']);
check(!str_contains($top, 'nav-up') && !str_contains($top, 'class="actions"') && !str_contains($top, 'class="meta"'), 'a top-level page has no up-link, and empty meta or actions leave no box');
check(str_contains(page_head('Team', [], ['eyebrow' => 'Settings']), '<div class="eyebrow">Settings</div><h1>Team</h1>'), 'an eyebrow sits above the title');
check(str_contains(page_head('S1', [], ['meta_id' => 'se-summary', 'title_class' => 'mono']), '<h1 class="mono">S1</h1><div class="meta" id="se-summary"></div>'), 'a script-filled meta line keeps its id even when empty');

$tabs = section_tabs(['a' => ['/x', 'A'], 'b' => ['/y', 'B & C']], 'b', 'Things');
check(str_contains($tabs, '<nav class="tabs" aria-label="Things">') && str_contains($tabs, '<a href="/y" class="active" aria-current="page">B &amp; C</a>') && str_contains($tabs, '<a href="/x">A</a>'), 'section tabs mark only the current one');

$tick = job_tick(['id' => 'j1', 'status' => 'done'], '/job-lists/l1', true);
check(str_contains($tick, 'action="/jobs/j1/toggle"') && str_contains($tick, 'name="back" value="/job-lists/l1"') && str_contains($tick, 'class="tick on" aria-label="Mark not done (with its sub-jobs)"'), 'a done job\'s tick un-ticks it and comes back to the list');
check(str_contains(job_tick(['id' => 'j2', 'status' => 'todo'], '/jobs'), 'class="tick" aria-label="Mark done"'), 'an open job\'s tick marks it done');

// A redirect for a form rw.js sent itself: 204 + X-RW-Location, never a Location the browser would follow.
$r = Response::redirect('/job-lists/l1#j2')->forScript();
check($r->status === 204 && $r->body === '' && ($r->headers['X-RW-Location'] ?? null) === '/job-lists/l1#j2' && !isset($r->headers['Location']), 'a redirect becomes 204 with X-RW-Location');
$page = new Response('<p>errors</p>', 422);
check($page->forScript() === $page, 'a page (form errors) is sent as it is');
$json = Response::json(['ok' => true]);
check($json->forScript() === $json, 'JSON is sent as it is');
check(Response::redirect('/x')->status === 303 && isset(Response::redirect('/x')->headers['Location']), 'without the header, redirects are unchanged');

// Every add/edit form has a trail, and Save/Cancel go to its last page: the
// same places the forms went before trails existed.
$noTrail = array_filter(Resources::names(), fn ($n) => !isset(Resources::get($n)['trail']) || isset(Resources::get($n)['back']));
check($noTrail === [], 'every resource has a trail and no separate back: ' . implode(', ', $noTrail));
$evRow = ['id' => 'e1', 'name' => 'COTA 6h'];
$navEvent = $a->insert('events', ['name' => 'Nav test', 'start_date' => '2026-12-01', 'end_date' => '2026-12-02']);
$cases = [
	['tracks', null, null, '/tracks'], ['tracks', ['id' => 't1', 'name' => 'VIR'], null, '/tracks/t1'],
	['layouts', null, ['id' => 't1', 'name' => 'VIR'], '/tracks/t1'],
	['series', null, null, '/series'],
	['people', null, null, '/people'], ['people', ['id' => 'p1', 'first_name' => 'A', 'last_name' => 'B', 'nickname' => null], null, '/people/p1'],
	['assets', null, null, '/garage'], ['assets', ['id' => 'a1', 'nickname' => '979'], null, '/garage/a1'],
	['events', null, null, '/events'], ['events', $evRow, null, '/events/e1'],
	['entries', null, $evRow, '/events/e1'], ['assignments', null, $evRow, '/events/e1/roster'], ['sessions', null, $evRow, '/events/e1/schedule'],
	['links', null, $evRow, '/events/e1/logistics'], ['travel', null, $evRow, '/events/e1/logistics'], ['lodging', null, $evRow, '/events/e1/logistics'],
	['days', null, $evRow, '/events/e1/schedule'], ['schedule', null, $evRow, '/events/e1/schedule'], ['meals', null, $evRow, '/events/e1/logistics'],
	['blocks', null, $evRow, '/events/e1/logistics'], ['blocks', null, null, '/settings/blocks'],
	['guests', null, ['id' => 'lo1', 'event_id' => $navEvent], '/events/' . $navEvent . '/logistics'],
	['part-types', null, null, '/parts/types'], ['fuel-jugs', null, null, '/parts/jugs'],
	['parts', null, null, '/parts'], ['parts', ['id' => 'pa1', 'serial' => 'S-1'], null, '/parts/pa1'],
	['sets', null, null, '/parts/sets'], ['sets', ['id' => 's1', 'name' => 'Front A'], null, '/sets/s1'],
	['job-lists', null, null, '/jobs'], ['job-lists', ['id' => 'l1', 'title' => 'Prep'], null, '/job-lists/l1'],
	['jobs', null, ['id' => 'l1', 'title' => 'Prep'], '/job-lists/l1'],
	['checklist-templates', null, null, '/checklists'], ['setup-templates', null, null, '/setups/templates'],
	['plans', null, $evRow, '/events/e1/schedule'], ['plans', ['id' => 'pl1', 'name' => 'Race'], $evRow, '/strategy/pl1'],
];
foreach ($cases as [$name, $row, $parent, $want]) {
	$got = Resources::back(Resources::get($name), $row, $parent);
	check($got === $want, "{$name} form goes back to {$want} (got {$got})");
}
$guestTrail = (Resources::get('guests')['trail'])(null, ['id' => 'lo1', 'event_id' => $navEvent]);
check(array_column($guestTrail, 0) === ['Events', 'Nav test', 'Logistics'], 'a room assignment\'s trail names its event');
$jobTrail = (Resources::get('jobs')['trail'])(['id' => 'j1', 'list_id' => 'l1'], ['id' => 'l1', 'title' => 'Prep']);
check($jobTrail === [['Jobs', '/jobs'], ['Prep', '/job-lists/l1']], 'a job\'s edit page goes up to its list');

// ── Lists: row and list markup, bulk actions, Undo ──────────────────────────

// A list says what it is and what select mode offers; a row, its id, its
// actions and the page a tap opens.
$la = list_attrs('jobs', ['done', 'delete'], '/job-lists/l1', '/job-lists/l1/order');
check(str_contains($la, 'data-list="jobs"') && str_contains($la, 'data-bulk-action="/jobs/bulk"') && str_contains($la, 'data-back="/job-lists/l1"') && str_contains($la, 'data-reorder="/job-lists/l1/order"'), 'list: resource, bulk path, back and reorder path');
$laOffer = json_decode(html_entity_decode(preg_replace('/.*data-bulk="([^"]*)".*/s', '$1', $la)), true);
check($laOffer === ['done' => ['label' => 'Done', 'confirm' => false, 'kind' => 'normal'], 'delete' => ['label' => 'Delete', 'confirm' => true, 'kind' => 'danger']], 'list: select mode offers the named actions, with labels; Delete asks first and is a danger action');
check(list_attrs('job-lists') === ' data-list="job-lists"', 'list: no bulk actions, no bulk attributes (tap to open still works)');
check(row_attrs('r<1>', 'Bleed & check', ['done', 'delete'], '/jobs/r1/edit') === ' data-row="r&lt;1&gt;" data-title="Bleed &amp; check" data-actions="done delete" data-open="/jobs/r1/edit"', 'row: id and title escaped, its actions, the page it opens');
check(row_attrs('r2', 'Two') === ' data-row="r2" data-title="Two"', 'row: nothing to do or open, only its id and name');
check(str_contains(job_tick(['id' => 'j1', 'status' => 'todo'], '/x'), 'data-bulk-run="done"') && str_contains(job_tick(['id' => 'j1', 'status' => 'done'], '/x'), 'data-bulk-run="undone"'), 'a swiped tick runs the list\'s Done / Not done, which offers Undo');
$ra = row_action('/jobs/j1/delete', 'Delete', ['class' => 'linkish danger', 'confirm' => 'Delete "A"?', 'swipe' => 'left']);
check(str_contains(row_action('/x', 'Delete', ['swipe' => 'left', 'kind' => 'danger']), 'data-swipe="left" data-kind="danger"'), 'row action: its kind goes on the form, for the swipe sheet');
check(str_contains($ra, '<form method="post" action="/jobs/j1/delete" class="inline-form" data-confirm="Delete &quot;A&quot;?" data-swipe="left">') && !str_contains($ra, 'data-undo'), 'row action: a left swipe offers Delete, which asks first and never runs on a full swipe');
check(str_contains(job_tick(['id' => 'j1', 'status' => 'todo'], '/jobs'), 'data-swipe="right" data-undo="1"'), 'the job tick is a right swipe a full swipe may run (ticking again takes it back)');
$pbIds = post_button('/x/bulk', 'Go', 'btn', null, ['ids' => ['a', 'b&c'], 'action' => 'done']);
check(str_contains($pbIds, 'name="ids[]" value="a"') && str_contains($pbIds, 'name="ids[]" value="b&amp;c"') && str_contains($pbIds, 'name="action" value="done"'), 'post_button: a list value posts as name[]');

// Each bulk action is complete; everything but a delete can be undone; deletes, and only deletes, are danger.
$bulkBad = [];
foreach (Resources::names() as $n) {
	foreach (Resources::get($n)['bulk'] ?? [] as $act => $spec) {
		$isDelete = $spec['run'] === 'delete';
		if (!isset($spec['label'], $spec['done'], $spec['run']) || $act === 'undo' || $isDelete === isset($spec['columns'])
			|| (isset($spec['columns']) && !empty($spec['confirm'])) || ($isDelete !== (($spec['kind'] ?? 'normal') === 'danger'))) {
			$bulkBad[] = $n . '.' . $act;
		}
	}
}
check($bulkBad === [], 'every bulk action has a label, a flash word and a run; all but deletes record what they change and never ask; deletes are danger: ' . implode(', ', $bulkBad));

// Through the whole app, as a logged-in engineer.
$lsEng = $tsUser('engineer', 'ls-eng@example.com');
$lsView = $tsUser('viewer', 'ls-view@example.com');
$lsPost = function (string $path, array $post, ?string $session) {
	Auth::reset();
	$_SERVER['HTTP_COOKIE'] = 'rw_session=' . $session;
	$req = new Request('POST', $path, [], $post + ['_csrf' => hash_hmac('sha256', 'csrf|' . hash('sha256', $session), app_key())], []);
	try {
		return \RaceWorks\Core\App::handle($req);
	} catch (\RaceWorks\Core\HttpException $e) {
		return new Response('', $e->status);
	}
};
$lsList = $a->insert('job_lists', ['title' => 'Bulk']);
$lsHead = $a->insert('jobs', ['list_id' => $lsList, 'title' => 'Heading', 'sort_order' => 10]);
$lsSub1 = $a->insert('jobs', ['list_id' => $lsList, 'parent_id' => $lsHead, 'title' => 'Sub 1', 'sort_order' => 10]);
$lsSub2 = $a->insert('jobs', ['list_id' => $lsList, 'parent_id' => $lsHead, 'title' => 'Sub 2', 'sort_order' => 20]);
$lsLone = $a->insert('jobs', ['list_id' => $lsList, 'title' => 'Lone', 'sort_order' => 20]);
$lsTheirs = $b->insert('jobs', ['list_id' => $b->insert('job_lists', ['title' => 'Theirs']), 'title' => 'Not ours', 'sort_order' => 10]);
$lsStatus = fn (string $id) => db()->value('SELECT status FROM jobs WHERE id = :id', ['id' => $id]);
$lsBack = '/job-lists/' . $lsList;

$r = $lsPost('/jobs/bulk', ['action' => 'done', 'ids' => [$lsSub1, $lsSub2, $lsLone], 'back' => $lsBack], $lsEng);
check($r->status === 303 && ($r->headers['Location'] ?? '') === url($lsBack), 'bulk: comes back to the list');
check($lsStatus($lsSub1) === 'done' && $lsStatus($lsSub2) === 'done' && $lsStatus($lsLone) === 'done' && $lsStatus($lsHead) === 'done', 'bulk done: each job is done, and a heading whose sub-jobs all are ticks itself');
$lsPost('/jobs/bulk', ['action' => 'undone', 'ids' => [$lsSub1, $lsTheirs], 'back' => $lsBack], $lsEng);
check($lsStatus($lsSub1) === 'todo' && $lsStatus($lsHead) === 'todo' && $lsStatus($lsSub2) === 'done' && $b->find('jobs', $lsTheirs)['status'] === 'todo', 'bulk undo: only the chosen job reopens (its heading with it); another team\'s id is skipped');
$r = $lsPost('/jobs/bulk', ['action' => 'done', 'ids' => [$lsLone], 'back' => $lsBack], $lsView);
check($r->status === 403, 'bulk: a viewer may not');
check($lsPost('/jobs/bulk', ['action' => 'archive', 'ids' => [$lsLone], 'back' => $lsBack], $lsEng)->status === 404, 'bulk: an action the resource lacks is not found');
check($lsPost('/jobs/bulk', ['action' => 'done', 'ids' => [$lsLone], 'back' => 'https://evil.example/'], $lsEng)->headers['Location'] === url('/'), 'bulk: back must be one of our pages');
$lsMany = array_map(fn ($i) => 'x' . $i, range(1, \RaceWorks\Controllers\ResourceController::BULK_MAX + 1));
$lsPost('/jobs/bulk', ['action' => 'undone', 'ids' => array_merge([$lsLone], $lsMany), 'back' => $lsBack], $lsEng);
check($lsStatus($lsLone) === 'done', 'bulk: more than the most at a time changes nothing');
$lsPost('/jobs/bulk', ['action' => 'delete', 'ids' => [$lsHead, $lsSub1], 'back' => $lsBack], $lsEng);
check($a->find('jobs', $lsHead) === null && $a->find('jobs', $lsSub1) === null && $a->find('jobs', $lsLone) !== null, 'bulk delete: a job and one of its sub-jobs chosen together both go, the rest stay');

// Undo puts back exactly what changed: no cascade, the old stamps.
$lsToken = fn () => (string) db()->value('SELECT id FROM bulk_undo WHERE team_id = :t ORDER BY created_at DESC, id DESC LIMIT 1', ['t' => $teamA]);
$lsDoneAt = fn (string $id) => db()->value('SELECT done_at FROM jobs WHERE id = :id', ['id' => $id]);
$lsH = $a->insert('jobs', ['list_id' => $lsList, 'title' => 'Heading 2', 'sort_order' => 30]);
$lsC = $a->insert('jobs', ['list_id' => $lsList, 'parent_id' => $lsH, 'title' => 'Sub C', 'sort_order' => 10]);
$lsD = $a->insert('jobs', ['list_id' => $lsList, 'parent_id' => $lsH, 'title' => 'Sub D', 'sort_order' => 20]);
\RaceWorks\Jobs::setDone($a, $a->find('jobs', $lsC), true);
$a->update('jobs', $lsC, ['done_at' => '2026-11-30 10:00:00']);
$lsPost('/jobs/bulk', ['action' => 'done', 'ids' => [$lsH], 'back' => $lsBack], $lsEng);
check($lsStatus($lsH) === 'done' && $lsStatus($lsD) === 'done', 'bulk done on a heading ticks its open sub-jobs');
$lsPost('/jobs/bulk', ['action' => 'undo', 'token' => $lsToken(), 'back' => $lsBack], $lsEng);
check($lsStatus($lsH) === 'todo' && $lsStatus($lsD) === 'todo' && $lsStatus($lsC) === 'done' && $lsDoneAt($lsC) === '2026-11-30 10:00:00', 'Undo reopens the heading and the sub-job it ticked; the one done before stays done, with its own time');
$lsPost('/jobs/bulk', ['action' => 'done', 'ids' => [$lsD], 'back' => $lsBack], $lsEng);
$lsT = $lsToken();
$lsPost('/jobs/bulk', ['action' => 'undo', 'token' => $lsT, 'back' => $lsBack], $lsEng);
$lsPost('/jobs/bulk', ['action' => 'done', 'ids' => [$lsLone], 'back' => $lsBack], $lsEng);
check($lsStatus($lsD) === 'todo' && $lsStatus($lsH) === 'todo' && $a->find('bulk_undo', $lsT) === null, 'Undo of the last sub-job also reopens the heading it closed; the token is used up');
$lsPost('/jobs/bulk', ['action' => 'done', 'ids' => [$lsD], 'back' => $lsBack], $lsEng);
$lsT = $lsToken();
check($lsPost('/job-lists/bulk', ['action' => 'undo', 'token' => $lsT, 'back' => '/jobs'], $lsEng)->status === 303 && $lsStatus($lsD) === 'done', 'a token only undoes on its own resource');
$b->insert('bulk_undo', ['id' => $lsT2 = \RaceWorks\Core\Uuid::v7(), 'resource' => 'jobs', 'rows_json' => json_encode([$lsD => ['status' => 'todo', 'done_at' => null, 'done_by' => null]])], false);
$lsPost('/jobs/bulk', ['action' => 'undo', 'token' => $lsT2, 'back' => $lsBack], $lsEng);
check($lsStatus($lsD) === 'done', 'another team\'s token does nothing');

// Undo leaves alone what changed since: a row, or a whole job family.
$lsUndo = fn (string $name, string $token) => \RaceWorks\BulkUndo::apply($a, $name, Resources::get($name), $token);
$lsField = fn (string $id, string $col) => db()->value("SELECT $col FROM jobs WHERE id = :id", ['id' => $id]);
$lsJ = $a->insert('jobs', ['list_id' => $lsList, 'title' => 'Teammate job', 'sort_order' => 40]);
\RaceWorks\Jobs::setDone($a, $a->find('jobs', $lsJ), true);
$lsPost('/jobs/bulk', ['action' => 'undone', 'ids' => [$lsJ], 'back' => $lsBack], $lsEng);
$lsT = $lsToken();
\RaceWorks\Jobs::setDone($a, $a->find('jobs', $lsJ), true);   // a teammate ticks it again
$a->update('jobs', $lsJ, ['done_at' => '2026-12-06 19:00:00']);
check($lsUndo('jobs', $lsT) === [0, 1] && $lsStatus($lsJ) === 'done' && $lsField($lsJ, 'done_at') === '2026-12-06 19:00:00', 'Undo after a teammate re-ticked the job leaves their tick and time');

$lsH3 = $a->insert('jobs', ['list_id' => $lsList, 'title' => 'Heading 3', 'sort_order' => 50]);
$lsE = $a->insert('jobs', ['list_id' => $lsList, 'parent_id' => $lsH3, 'title' => 'Sub E', 'sort_order' => 10]);
$lsF = $a->insert('jobs', ['list_id' => $lsList, 'parent_id' => $lsH3, 'title' => 'Sub F', 'sort_order' => 20]);
$lsK = $a->insert('jobs', ['list_id' => $lsList, 'title' => 'Lone K', 'sort_order' => 60]);
$lsPost('/jobs/bulk', ['action' => 'done', 'ids' => [$lsH3, $lsK], 'back' => $lsBack], $lsEng);
$lsT = $lsToken();
\RaceWorks\Jobs::setDone($a, $a->find('jobs', $lsE), false);   // a teammate reopens one sub-job: its heading reopens too
check($lsUndo('jobs', $lsT) === [1, 1], 'a family with one changed row is left whole (counted once); the rest is undone');
check($lsStatus($lsK) === 'todo' && $lsStatus($lsE) === 'todo' && $lsStatus($lsF) === 'done' && $lsStatus($lsH3) === 'todo', '... Lone K reopened; Sub F keeps the tick, so the heading still agrees with its sub-jobs');

$lsH4 = $a->insert('jobs', ['list_id' => $lsList, 'title' => 'Heading 4', 'sort_order' => 70]);
$lsSA = $a->insert('jobs', ['list_id' => $lsList, 'parent_id' => $lsH4, 'title' => 'Sub A', 'sort_order' => 10]);
$lsSB = $a->insert('jobs', ['list_id' => $lsList, 'parent_id' => $lsH4, 'title' => 'Sub B', 'sort_order' => 20]);
$lsPost('/jobs/bulk', ['action' => 'done', 'ids' => [$lsSA], 'back' => $lsBack], $lsEng);
$lsT = $lsToken();
\RaceWorks\Jobs::setDone($a, $a->find('jobs', $lsSB), true);   // a teammate ticks Sub B: the heading closes
check($lsStatus($lsH4) === 'done', '(the heading closed with its last sub-job)');
$lsPost('/jobs/bulk', ['action' => 'undo', 'token' => $lsT, 'back' => $lsBack], $lsEng);
check($lsStatus($lsSA) === 'todo' && $lsStatus($lsSB) === 'done' && $lsStatus($lsH4) === 'todo', 'Undo reopens Sub A, and its heading reopens with it');

$lsPost('/jobs/bulk', ['action' => 'done', 'ids' => [$lsK], 'back' => $lsBack], $lsEng);
$lsT = $lsToken();
$lsRec = json_decode((string) db()->value('SELECT rows_json FROM bulk_undo WHERE id = :id', ['id' => $lsT]), true);
$lsRec['rows'][$lsK]['before']['title'] = 'Renamed by a forged record';
db()->update('bulk_undo', ['rows_json' => json_encode($lsRec)], ['id' => $lsT]);
check($lsUndo('jobs', $lsT) === [1, 0] && $lsStatus($lsK) === 'todo' && $lsField($lsK, 'title') === 'Lone K', 'Undo writes only the action\'s own columns, whatever the record holds');
$lsPost('/jobs/bulk', ['action' => 'done', 'ids' => [$lsK], 'back' => $lsBack], $lsEng);
$lsT = $lsToken();
db()->update('bulk_undo', ['created_at' => gmdate('Y-m-d H:i:s', time() - \RaceWorks\BulkUndo::KEEP_SECONDS - 5)], ['id' => $lsT]);
check($lsUndo('jobs', $lsT) === null && $lsStatus($lsK) === 'done', 'an Undo older than 10 minutes does nothing');

$lsPost('/job-lists/bulk', ['action' => 'archive', 'ids' => [$lsList], 'back' => '/jobs'], $lsEng);
$lsT = $lsToken();
$a->update('job_lists', $lsList, ['archived_at' => null]);                    // restored on its own page ...
$a->update('job_lists', $lsList, ['archived_at' => '2026-12-06 18:57:00']);   // ... and archived again on purpose
$lsPost('/job-lists/bulk', ['action' => 'undo', 'token' => $lsT, 'back' => '/jobs'], $lsEng);
check($a->find('job_lists', $lsList)['archived_at'] === '2026-12-06 18:57:00', 'an old Undo of an archive leaves a newer archive alone');
$a->update('job_lists', $lsList, ['archived_at' => null]);

$lsPost('/job-lists/bulk', ['action' => 'archive', 'ids' => [$lsList], 'back' => '/jobs'], $lsEng);
check($a->find('job_lists', $lsList)['archived_at'] !== null, 'bulk: a job list archives');
$lsPost('/job-lists/bulk', ['action' => 'restore', 'ids' => [$lsList], 'back' => '/jobs'], $lsEng);
check($a->find('job_lists', $lsList)['archived_at'] === null, 'bulk: ... and its Undo restores it');
$lsPart = $a->insert('parts', ['part_type_id' => $tireType, 'serial' => 'LS-1', 'initial_km' => 0]);
$lsPost('/parts/bulk', ['action' => 'retire', 'ids' => [$lsPart], 'back' => '/parts'], $lsEng);
$lsRetired = $a->find('parts', $lsPart)['retired_on'];
$lsPost('/parts/bulk', ['action' => 'unretire', 'ids' => [$lsPart], 'back' => '/parts'], $lsEng);
check($lsRetired !== null && $a->find('parts', $lsPart)['retired_on'] === null, 'bulk: a part retires today and is put back in use');
$a->update('parts', $lsPart, ['retired_on' => '2026-10-01']);
$lsPost('/parts/bulk', ['action' => 'unretire', 'ids' => [$lsPart], 'back' => '/parts'], $lsEng);
$lsPost('/parts/bulk', ['action' => 'undo', 'token' => $lsToken(), 'back' => '/parts'], $lsEng);
check($a->find('parts', $lsPart)['retired_on'] === '2026-10-01', 'Undo of Put back in use restores the original retire date');
Auth::reset();
Auth::useTeamForDisplay(db()->one('SELECT * FROM teams WHERE id = :id', ['id' => $teamA]));

// The flash's Undo is a form for one of our own pages, never anywhere else.
$lsFlash = function (array $cookie) {
	(new ReflectionProperty(\RaceWorks\Core\Flash::class, 'pending'))->setValue(null, null);
	$_COOKIE['rw_flash'] = \RaceWorks\Core\Flash::encode($cookie);
	$got = \RaceWorks\Core\Flash::take();
	unset($_COOKIE['rw_flash']);
	(new ReflectionProperty(\RaceWorks\Core\Flash::class, 'pending'))->setValue(null, null);
	return $got;
};
$lsU = $lsFlash(['t' => 'ok', 'm' => '2 jobs marked done.', 'u' => ['action' => '/jobs/bulk', 'fields' => ['action' => 'undone', 'ids' => ['a', 'b']]]]);
check($lsU['undo'] === ['action' => '/jobs/bulk', 'fields' => ['action' => 'undone', 'ids' => ['a', 'b']]], 'flash: carries its Undo form');
check($lsFlash(['t' => 'ok', 'm' => 'x', 'u' => ['action' => '//evil.example/x', 'fields' => []]])['undo'] === null && $lsFlash(['t' => 'ok', 'm' => 'x'])['undo'] === null, 'flash: an Undo for another site is dropped');

// The settings forms the sheet's windows and Summary cards link to (plan-inputs-core.js, card-links-core.js): every field is on the plan form.
$planFormFields = array_keys(Resources::get('plans')['fields'](null, ['id' => 'no-such-event', 'fueling' => 'jugs']));
foreach (['tank_capacity_l', 'reserve_l', 'fuel_per_lap_l', 'race_length_ms', 'target_lap_ms', 'track_length_km', 'full_fill_seconds', 'start_fuel_l', 'required_stops', 'jug_fill_l', 'max_drive_ms'] as $f) {
	check(in_array($f, $planFormFields, true), 'plan form: has the ' . $f . ' field the sheet links to');
}

// ── Plan revisions: a save that changes what a sheet reads reaches the open sheets ──
$pvSeries = $a->insert('series', ['name' => 'PV series']);
$pvEvent = $a->insert('events', ['name' => 'PV', 'start_date' => '2026-12-01', 'end_date' => '2026-12-02', 'series_id' => $pvSeries]);
$pvOther = $a->insert('events', ['name' => 'PV other', 'start_date' => '2026-12-01', 'end_date' => '2026-12-02']);
$pvPlan = $a->insert('strategy_plans', ['event_id' => $pvEvent, 'name' => 'PV', 'race_length_ms' => 900000, 'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
$pvElse = $a->insert('strategy_plans', ['event_id' => $pvOther, 'name' => 'PV else', 'race_length_ms' => 900000, 'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
$pvDriver = $a->insert('people', ['first_name' => 'Pat', 'is_crew' => 1]);
$pvAssign = $a->insert('event_assignments', ['event_id' => $pvEvent, 'person_id' => $pvDriver, 'is_driver' => 1]);
$pvJug = $a->insert('fuel_jugs', ['label' => 'PV1', 'capacity_l' => 20, 'empty_kg' => 2.5]);
// The resource form's save: the row updated, then its after_save hook, as ResourceController::edit runs them.
$pvSave = function (string $resource, string $id, array $data) use ($a): void {
	$def = Resources::get($resource);
	$row = $a->find($def['table'], $id);
	$parent = isset($def['parent']) ? $a->find($def['parent']['table'], (string) $row[$def['parent']['key']]) : null;
	$a->update($def['table'], $id, $data);
	if (isset($def['after_save'])) {
		($def['after_save'])($id, $data, $row, $parent, []);
	}
};
$pvRev = fn (string $plan) => (int) $a->value('SELECT revision FROM strategy_plans WHERE id = :id AND team_id = :team_id', ['id' => $plan]);
foreach ([
	['events', $pvEvent, ['fueling' => 'jugs'], 'Fueling on the event form', [$pvPlan], [$pvElse]],
	['events', $pvEvent, ['fuel_density_kg_l' => 0.74], 'Fuel density on the event form', [$pvPlan], [$pvElse]],
	['series', $pvSeries, ['cold_min_front_kpa' => 180], 'a series\' tire minimums', [$pvPlan], [$pvElse]],
	['fuel-jugs', $pvJug, ['empty_kg' => 2.6], 'a fuel jug\'s dry weight', [$pvPlan, $pvElse], []],
	['assignments', $pvAssign, ['fuel_green_l' => 3.1], 'a driver\'s fuel rates at the event', [$pvPlan], [$pvElse]],
] as [$res, $id, $data, $what, $bumped, $kept]) {
	$before = array_map($pvRev, array_merge($bumped, $kept));
	$pvSave($res, $id, $data);
	$after = array_map($pvRev, array_merge($bumped, $kept));
	$want = array_merge(array_map(fn ($r) => $r + 1, array_slice($before, 0, count($bumped))), array_slice($before, count($bumped)));
	check($after === $want, "plan revision: saving {$what} bumps the plans that read it, and only those");
}

// ── Run sheet form: the defaults and the save go through the classes the strategy code moved to ──
$rfEvent = $a->insert('events', ['name' => 'RF', 'start_date' => '2026-12-01', 'end_date' => '2026-12-02', 'layout_id' => $layout]);
$rfEntry = $a->insert('event_entries', ['event_id' => $rfEvent, 'asset_id' => $car]);
$rfDefaults = Resources::get('plans')['defaults']($a->find('events', $rfEvent));
check(($rfDefaults['entry_id'] ?? null) === $rfEntry && $rfDefaults['track_length_km'] >= 5, 'run sheet form: a new sheet for an event whose entry has a car builds its defaults');
$rfPlan = $a->insert('strategy_plans', ['event_id' => $rfEvent, 'name' => 'RF', 'race_length_ms' => 900000, 'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
$pvSave('plans', $rfPlan, ['name' => 'RF renamed', 'mode' => 'practice']);
check($a->find('strategy_plans', $rfPlan)['name'] === 'RF renamed', 'run sheet form: saving a name and mode runs the plan\'s after-save hook');

// ── Run sheets on scheduled sessions: the schedule is the truth (migration 063) ──
$ssEvent = $a->insert('events', ['name' => 'SS', 'start_date' => '2026-12-05', 'end_date' => '2026-12-06', 'layout_id' => $layout]);
$ssEntry = $a->insert('event_entries', ['event_id' => $ssEvent, 'asset_id' => $car, 'race_number' => '12']);
$ssOtherEntry = $a->insert('event_entries', ['event_id' => $ssEvent, 'asset_id' => $sCar, 'race_number' => '34']);
$ssRace = $a->insert('schedule_items', ['event_id' => $ssEvent, 'starts_at' => '2026-12-05 17:00:00', 'ends_at' => '2026-12-05 23:00:00', 'title' => 'Race 1', 'session_kind' => 'race', 'is_internal' => 0]);
$ssOpen = $a->insert('schedule_items', ['event_id' => $ssEvent, 'starts_at' => '2026-12-06 15:00:00', 'ends_at' => '2026-12-06 23:00:00', 'title' => 'Open testing', 'session_kind' => 'open', 'is_internal' => 0]);
$ssMeet = $a->insert('schedule_items', ['event_id' => $ssEvent, 'starts_at' => '2026-12-05 15:00:00', 'title' => 'Drivers\' meeting', 'is_internal' => 0]);
$ssPlanBase = ['event_id' => $ssEvent, 'entry_id' => $ssEntry, 'race_length_ms' => 900000, 'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000];
$ssSheet = $a->insert('strategy_plans', ['name' => 'Race 1', 'mode' => 'race', 'schedule_item_id' => $ssRace, 'race_start_at' => '2026-12-05 17:00:00', 'race_length_ms' => 21600000] + $ssPlanBase);
$ssTest = $a->insert('strategy_plans', ['name' => 'Test run 3', 'mode' => 'practice', 'schedule_item_id' => $ssOpen, 'race_start_at' => '2026-12-06 19:40:00'] + $ssPlanBase);
$ssLoose = $a->insert('strategy_plans', ['name' => 'Shakedown', 'mode' => 'practice', 'race_start_at' => '2026-12-05 14:00:00'] + $ssPlanBase);

check(\RaceWorks\ScheduleSessions::timing($a->find('schedule_items', $ssRace)) === ['race_start_at' => '2026-12-05 17:00:00', 'race_length_ms' => 21600000]
	&& \RaceWorks\ScheduleSessions::timing($a->find('schedule_items', $ssMeet)) === ['race_start_at' => '2026-12-05 15:00:00'],
	'sessions: a session gives its start, and its length when it has an end');
check(\RaceWorks\ScheduleSessions::isFixed($a->find('schedule_items', $ssRace)) && !\RaceWorks\ScheduleSessions::isFixed($a->find('schedule_items', $ssOpen)) && !\RaceWorks\ScheduleSessions::isFixed($a->find('schedule_items', $ssMeet)),
	'sessions: practice/qualifying/race are fixed; open track time and non-track items are not');

// The schedule changes: the person edits the session, and its run sheets follow.
$ssRev = $pvRev($ssSheet);
$pvSave('schedule', $ssRace, ['starts_at' => '2026-12-05 18:00:00']);
$ssRow = $a->find('strategy_plans', $ssSheet);
check($ssRow['race_start_at'] === '2026-12-05 18:00:00' && (int) $ssRow['race_length_ms'] === 18000000 && $pvRev($ssSheet) === $ssRev + 1,
	'sessions: moving a race session moves its run sheet\'s start and length (to the item\'s end), and open sheets hear about it');
$pvSave('schedule', $ssRace, ['title' => 'Race 1 (renamed)']);
check($pvRev($ssSheet) === $ssRev + 1, 'sessions: a save that doesn\'t change the time leaves the run sheet alone');
$pvSave('schedule', $ssOpen, ['starts_at' => '2026-12-06 14:00:00']);
check($a->find('strategy_plans', $ssTest)['race_start_at'] === '2026-12-06 19:40:00', 'sessions: open track time leaves its run sheets their own start');
check($a->find('strategy_plans', $ssLoose)['race_start_at'] === '2026-12-05 14:00:00', 'sessions: a run sheet on no session is left alone');

// The run sheet form: the session sets the start; on a fixed session the start and length are read-only.
$ssDef = Resources::get('plans');
$ssEv = $a->find('events', $ssEvent);
$ssFields = $ssDef['fields']($a->find('strategy_plans', $ssSheet), $ssEv);
$ssOpenFields = $ssDef['fields']($a->find('strategy_plans', $ssTest), $ssEv);
check(!empty($ssFields['race_start_at']['readonly']) && !empty($ssFields['race_length_ms']['readonly']) && empty($ssOpenFields['race_start_at']['readonly']),
	'run sheet form: start and length are read-only on a race session, editable on open track time');
check(array_keys($ssFields['schedule_item_id']['options']) === [$ssRace, $ssOpen], 'run sheet form: the Session choices are the event\'s track sessions, not its other items');
check(str_contains(\RaceWorks\Core\Form::field('race_start_at', $ssFields['race_start_at'], '2026-12-05T10:00', null, []), ' readonly'), 'form: a read-only field is drawn read-only');
$ssErr = [];
$ssPrep = $ssDef['prepare'](['schedule_item_id' => $ssRace, 'entry_id' => $ssEntry, 'race_start_at' => '2026-12-05 09:00:00', 'race_length_ms' => 60000, 'name' => 'x', 'fuel_per_lap_l' => 2, 'tank_capacity_l' => 100, 'target_lap_ms' => 100000], null, $ssEv, $ssErr);
check(!$ssErr && $ssPrep['race_start_at'] === '2026-12-05 18:00:00' && (int) $ssPrep['race_length_ms'] === 18000000, 'run sheet form: a new sheet on a race session takes the session\'s start and length, whatever was typed');
$ssErr = [];
$ssPrep = $ssDef['prepare'](['schedule_item_id' => $ssOpen, 'entry_id' => $ssEntry, 'race_start_at' => '2026-12-06 20:00:00', 'race_length_ms' => 1800000, 'name' => 'x', 'fuel_per_lap_l' => 2, 'tank_capacity_l' => 100, 'target_lap_ms' => 100000], null, $ssEv, $ssErr);
check(!$ssErr && $ssPrep['race_start_at'] === '2026-12-06 20:00:00', 'run sheet form: on open track time the typed start stands');
$ssCarItem = $a->insert('schedule_items', ['event_id' => $ssEvent, 'entry_id' => $ssOtherEntry, 'starts_at' => '2026-12-05 16:00:00', 'title' => '#34 Q', 'session_kind' => 'qualifying', 'is_internal' => 0]);
$ssErr = [];
$ssDef['prepare'](['schedule_item_id' => $ssCarItem, 'entry_id' => $ssEntry, 'name' => 'x'], null, $ssEv, $ssErr);
$ssErr2 = [];
$ssDef['prepare'](['schedule_item_id' => $ssMeet, 'entry_id' => $ssEntry, 'name' => 'x'], null, $ssEv, $ssErr2);
check(isset($ssErr['schedule_item_id']) && isset($ssErr2['schedule_item_id']), 'run sheet form: another car\'s session, or an item that isn\'t a session, is refused');
$ssNew = $ssDef['defaults']($ssEv, new \RaceWorks\Core\Request('GET', '/plans/new', ['event_id' => $ssEvent, 'schedule_item_id' => $ssCarItem, 'entry_id' => $ssOtherEntry, 'mode' => 'qualifying']));
check($ssNew['schedule_item_id'] === $ssCarItem && $ssNew['name'] === 'Q' && $ssNew['entry_id'] === $ssOtherEntry && $ssNew['mode'] === 'qualifying' && $ssNew['race_start_at'] === '2026-12-05 16:00:00',
	'run sheet form: "+ run sheet" on a session starts with that session, car, name (car number dropped) and time');

// No longer a track session: its run sheets let go, keeping their times.
$pvSave('schedule', $ssCarItem, ['session_kind' => null]);
$ssCarSheet = $a->insert('strategy_plans', ['name' => 'Q', 'entry_id' => $ssOtherEntry, 'schedule_item_id' => $ssCarItem, 'race_start_at' => '2026-12-05 16:00:00'] + $ssPlanBase);
$pvSave('schedule', $ssCarItem, ['session_kind' => null]);
check($a->find('strategy_plans', $ssCarSheet)['schedule_item_id'] === null && $a->find('strategy_plans', $ssCarSheet)['race_start_at'] === '2026-12-05 16:00:00', 'sessions: an item that stops being a track session unlinks its run sheets, their times kept');
$a->delete('schedule_items', $ssCarItem);

// The weekend planner's session: one already on the schedule is reused, a "grid closed" deadline never is.
$ssGrid = $a->insert('schedule_items', ['event_id' => $ssEvent, 'starts_at' => '2026-12-06 16:00:00', 'title' => '#12 Q grid closed', 'is_internal' => 1]);
$ssSeriesQ = $a->insert('schedule_items', ['event_id' => $ssEvent, 'starts_at' => '2026-12-06 17:00:00', 'title' => 'Qualifying', 'is_internal' => 0]);
$ssWant = ['event_id' => $ssEvent, 'entry_id' => $ssEntry, 'ends_at' => null, 'title' => '#12 Q', 'kind' => 'qualifying', 'notes' => null];
check(\RaceWorks\ScheduleSessions::findOrMake($a, $ssWant + ['starts_at' => '2026-12-06 17:00:00']) === $ssSeriesQ && $a->find('schedule_items', $ssSeriesQ)['session_kind'] === 'qualifying',
	'weekend planner: the series schedule\'s item at that time becomes the session (marked qualifying), not a second item');
$ssMade = \RaceWorks\ScheduleSessions::findOrMake($a, $ssWant + ['starts_at' => '2026-12-06 16:00:00']);
check($ssMade !== $ssGrid && $a->find('schedule_items', $ssMade)['session_kind'] === 'qualifying' && $a->find('schedule_items', $ssMade)['entry_id'] === $ssEntry,
	'weekend planner: a "grid closed" deadline at the same time is not the session; a session for the car is made');
$a->delete('schedule_items', $ssMade);
$a->delete('schedule_items', $ssGrid);
$a->delete('schedule_items', $ssSeriesQ);

// The Schedule tab: each session with its run sheets, the others, and running logged by hand.
$ssHand = $a->insert('track_sessions', ['event_id' => $ssEvent, 'asset_id' => $car, 'layout_id' => $layout, 'starts_at' => '2026-12-06 13:00:00', 'laps' => 5, 'kind' => 'test', 'name' => 'Paddock shakedown']);
$ssPage = (new \RaceWorks\Controllers\EventsController())->schedule(new \RaceWorks\Core\Request('GET', '/events/x/schedule'), $ssEvent);
$ssRaceRow = substr($ssPage, strpos($ssPage, 'Race 1 (renamed)'), 1500);
check(str_contains($ssRaceRow, 'mode-race') && str_contains($ssRaceRow, '/strategy/' . $ssSheet) && str_contains($ssRaceRow, '#12'),
	'schedule tab: a race session shows its tag and its car\'s run sheet');
check(str_contains($ssPage, 'Run sheets not on the schedule') && str_contains($ssPage, '/strategy/' . $ssLoose) && str_contains($ssPage, 'Paddock shakedown') && str_contains($ssPage, 'logged by hand')
	&& str_contains($ssPage, 'Drivers&#039; meeting') && str_contains($ssPage, 'Mileage this event'),
	'schedule tab: a run sheet on no session is listed apart; a session logged by hand and a non-track item are on their day; mileage below');
check(strpos($ssPage, 'Drivers&#039; meeting') < strpos($ssPage, 'Race 1 (renamed)') && strpos($ssPage, 'Paddock shakedown') < strpos($ssPage, 'Open testing'),
	'schedule tab: each day in time order');
$a->delete('track_sessions', $ssHand);

// Migration 063's backfill, run again over rows made the old way: a sheet and an item at the same moment are one session.
$bfEvent = $a->insert('events', ['name' => 'BF', 'start_date' => '2026-12-05', 'end_date' => '2026-12-05']);
$bfEntry = $a->insert('event_entries', ['event_id' => $bfEvent, 'asset_id' => $car, 'race_number' => '12']);
$bfAll = $a->insert('schedule_items', ['event_id' => $bfEvent, 'starts_at' => '2026-12-05 17:00:00', 'title' => 'Race', 'is_internal' => 0]);
$bfMine = $a->insert('schedule_items', ['event_id' => $bfEvent, 'entry_id' => $bfEntry, 'starts_at' => '2026-12-05 17:00:00', 'title' => '#12 Race', 'is_internal' => 0]);
$bfGrid = $a->insert('schedule_items', ['event_id' => $bfEvent, 'entry_id' => $bfEntry, 'starts_at' => '2026-12-05 14:00:00', 'title' => '#12 P1 grid closed', 'is_internal' => 1]);
$bfRace = $a->insert('strategy_plans', ['event_id' => $bfEvent, 'entry_id' => $bfEntry, 'name' => 'Race', 'mode' => 'race', 'race_start_at' => '2026-12-05 17:00:00'] + $ssPlanBase);
$bfP1 = $a->insert('strategy_plans', ['event_id' => $bfEvent, 'entry_id' => $bfEntry, 'name' => 'P1', 'mode' => 'practice', 'race_start_at' => '2026-12-05 14:00:00'] + $ssPlanBase);
foreach (array_slice(\RaceWorks\Core\Migrator::split((string) file_get_contents(__DIR__ . '/../migrations/063_schedule_sessions.sql')), 2) as $bfSql) {
	db()->run($bfSql);
}
check($a->find('strategy_plans', $bfRace)['schedule_item_id'] === $bfMine && $a->find('schedule_items', $bfMine)['session_kind'] === 'race' && $a->find('schedule_items', $bfAll)['session_kind'] === null,
	'migration 063: a run sheet is tied to the item at its start, the car\'s own over an every-car one, which becomes a race session');
check($a->find('strategy_plans', $bfP1)['schedule_item_id'] === null && $a->find('schedule_items', $bfGrid)['session_kind'] === null,
	'migration 063: a "grid closed" deadline at a sheet\'s start is not its session');

// ── A run sheet's lap notes are event notes: on the Notes tab and debrief, with a kind and a review (migration 064) ──
check(\RaceWorks\RunSheetNotes::typed('refuel detected · Right front vibration') === 'Right front vibration'
	&& \RaceWorks\RunSheetNotes::typed('refuel detected') === ''
	&& \RaceWorks\RunSheetNotes::typed('pit stop at 14:02:11 UTC waits: this lap has no crossing time · Radio cut out · in at T5') === 'Radio cut out · in at T5',
	'lap notes: the pieces RaceWorks wrote itself are left out, what a person typed is kept as typed');
$lnEvent = $a->insert('events', ['name' => 'LN', 'start_date' => '2026-12-05', 'end_date' => '2026-12-05']);
$lnEntry = $a->insert('event_entries', ['event_id' => $lnEvent, 'asset_id' => $car, 'race_number' => '12']);
$lnAnn = $a->insert('people', ['first_name' => 'Ann', 'last_name' => 'Driver', 'is_crew' => 1]);
$lnPlan = $a->insert('strategy_plans', ['event_id' => $lnEvent, 'entry_id' => $lnEntry, 'name' => 'Race 1', 'race_length_ms' => 3600000, 'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
$lnLap = fn (int $seq, string $flag, ?string $notes, array $more = []) => $a->insert('strategy_laps', $more + ['plan_id' => $lnPlan, 'seq' => $seq, 'flag' => $flag, 'lap_ms' => 100000, 'driver_person_id' => $lnAnn,
	'notes' => $notes, 'entered_ms' => strtotime('2026-12-05 15:00:00 UTC') * 1000 + $seq * 100000]);
$lnPace = $lnLap(1, 'P', 'Brakes feel soft');
$lnLap(2, 'G', null);
$lnVib = $lnLap(3, 'G', 'Right front vibration', ['is_pit' => 1]);
$lnLap(4, 'G', 'refuel detected');
$lnGone = $lnLap(5, 'G', 'Typed on a lap later deleted', ['deleted_at' => '2026-12-05 16:00:00']);
check(\RaceWorks\RunSheetNotes::sync($a, $lnEvent) === 2, 'lap notes: syncing adds one event note per lap a person typed on (not a deleted lap, not automatic text)');
$lnNotes = $a->all('SELECT * FROM event_notes WHERE team_id = :team_id AND event_id = :e ORDER BY created_at', ['e' => $lnEvent]);
check(array_column($lnNotes, 'lap_label') === ['Pace lap 1 · Ann Driver', 'Lap 2 (pit) · Ann Driver'] && array_column($lnNotes, 'body') === ['Brakes feel soft', 'Right front vibration']
	&& $lnNotes[1]['plan_id'] === $lnPlan && $lnNotes[1]['asset_id'] === $car && $lnNotes[1]['kind'] === 'note' && $lnNotes[1]['created_at'] === '2026-12-05 15:05:00',
	'lap notes: each is about the session and its car, labelled as the sheet labels the lap, and dated when the lap was');
check(\RaceWorks\RunSheetNotes::sync($a, $lnEvent) === 0, 'lap notes: syncing again writes nothing');

// Given a kind and reviewed on the Notes tab; then more is typed on the lap: the text follows, the kind stays, and it's open again.
$lnVibNote = $a->value('SELECT id FROM event_notes WHERE team_id = :team_id AND lap_id = :l', ['l' => $lnVib]);
(new \RaceWorks\Controllers\EventsController())->saveNote(new \RaceWorks\Core\Request('POST', '/x', [], ['kind' => 'issue', 'body' => 'Changed here']), $lnEvent, $lnVibNote);
$a->update('event_notes', $lnVibNote, ['reviewed_at' => '2026-12-05 18:00:00']);
check($a->find('event_notes', $lnVibNote)['kind'] === 'issue' && $a->find('event_notes', $lnVibNote)['body'] === 'Right front vibration', 'lap notes: the Notes tab sets a lap note\'s kind, never its text');
$a->update('strategy_laps', $lnVib, ['notes' => 'Right front vibration · worse under braking']);
\RaceWorks\RunSheetNotes::sync($a, $lnEvent);
$lnRow = $a->find('event_notes', $lnVibNote);
check($lnRow['body'] === 'Right front vibration · worse under braking' && $lnRow['kind'] === 'issue' && $lnRow['reviewed_at'] === null,
	'lap notes: text added on the sheet reaches the note, which keeps its kind and opens again for review');
(new \RaceWorks\Controllers\EventsController())->deleteNote(new \RaceWorks\Core\Request('POST', '/x'), $lnEvent, $lnVibNote);
check($a->find('event_notes', $lnVibNote) !== null, 'lap notes: deleting one on the Notes tab is refused (it is cleared on the run sheet)');
$a->update('strategy_laps', $lnPace, ['notes' => null]);
$a->update('strategy_laps', $lnVib, ['deleted_at' => '2026-12-05 17:00:00']);
check(\RaceWorks\RunSheetNotes::sync($a, $lnEvent) === 2 && (int) $a->value('SELECT COUNT(*) FROM event_notes WHERE team_id = :team_id AND event_id = :e', ['e' => $lnEvent]) === 0,
	'lap notes: a note cleared on the sheet, or its lap deleted, leaves the event notes');

// The Notes tab and the debrief catch up on their own, and show it as the lap's.
$a->update('strategy_laps', $lnVib, ['deleted_at' => null]);
$lnTyped = $a->insert('event_notes', ['event_id' => $lnEvent, 'kind' => 'learned', 'body' => 'Typed on the Notes tab', 'plan_id' => $lnPlan]);
$lnNotesPage = (new \RaceWorks\Controllers\EventsController())->notes(new \RaceWorks\Core\Request('GET', '/x'), $lnEvent);
check(str_contains($lnNotesPage, 'Lap 2 (pit) · Ann') && str_contains($lnNotesPage, 'worse under braking') && str_contains($lnNotesPage, 'Typed on the Notes tab'),
	'notes tab: lists the lap notes with the notes typed there');
$lnDebrief = (new \RaceWorks\Controllers\EventsController())->debrief(new \RaceWorks\Core\Request('GET', '/x'), $lnEvent);
check(str_contains($lnDebrief, 'worse under braking') && !str_contains($lnDebrief, '<h4>Lap notes</h4>') && str_contains($lnDebrief, '2 notes, <strong>2 not reviewed</strong>'),
	'debrief: a lap note is one of the session\'s notes and counts toward those to review');

// The old tabs forward to it.
$ssRouter = new \RaceWorks\Core\Router();
(require __DIR__ . '/../src/routes.php')($ssRouter);
foreach (['sessions' => '/events/e9/schedule?x=1#mileage', 'strategy' => '/events/e9/schedule?x=1'] as $ssOld => $ssTo) {
	$ssReq = new \RaceWorks\Core\Request('GET', '/events/e9/' . $ssOld, ['x' => '1']);
	$ssRoute = $ssRouter->match($ssReq);
	$ssRes = \RaceWorks\Core\Router::call($ssRoute['handler'], $ssReq, $ssRoute['params']);
	check($ssRes->status === 301 && str_ends_with((string) $ssRes->headers['Location'], $ssTo), "routes: /events/{id}/{$ssOld} forwards to the Schedule tab");
}

// ── An event's setups side by side ───────────────────────────────────────────
$esEvent = $a->insert('events', ['name' => 'ES', 'start_date' => '2026-11-20', 'end_date' => '2026-11-22']);
$esTpl = $a->insert('setup_templates', ['name' => 'ES sheet', 'definition' => "## Alignment\nCamber | deg | corners\n## Aero\nRear wing | deg | rear\nGurney | mm"]);
$esIds = [];
foreach ([['Setup 1', 'setup', '{"alignment.camber":{"FL":"-4.1","FR":"-4.1"},"aero.rear-wing":"7"}', '2030-11-20 09:00:00'], ['Tech', 'tech', '{"alignment.camber":{"FL":"-4.13"}}', '2030-11-20 10:00:00'], ['Setup 2', 'setup', '{"alignment.camber":{"FL":"-4.13","FR":"-4.1"},"aero.rear-wing":"8"}', '2030-11-20 14:00:00']] as [$esName, $esKind, $esVals, $esAt]) {
	$esIds[] = $a->insert('setups', ['asset_id' => $car, 'template_id' => $esTpl, 'event_id' => $esEvent, 'name' => $esName, 'kind' => $esKind, 'values_json' => $esVals, 'created_at' => $esAt]);
}
$esPage = (new \RaceWorks\Controllers\EventsController())->setups(new \RaceWorks\Core\Request('GET', '/x'), $esEvent);
check(strpos($esPage, '>Setup 1<') < strpos($esPage, '>Tech<') && strpos($esPage, '>Tech<') < strpos($esPage, '>Setup 2<') && substr_count($esPage, 'colspan="2" class="es-first') >= 3, 'event setups tab: the car\'s setups at the event as columns, oldest first');
check(substr_count($esPage, 'es-changed') === 2 && str_contains($esPage, 'title="was -4.1"') && str_contains($esPage, 'title="was 7"'), 'event setups tab: changed values highlighted with what they were');
check(str_contains($esPage, 'class="es-blank"') && str_contains($esPage, '>Gurney<'), 'event setups tab: a row no setup filled in is kept on screen, marked to leave off the printout');
$esNone = $a->insert('events', ['name' => 'ES none', 'start_date' => '2026-11-20', 'end_date' => '2026-11-20']);
check(str_contains((new \RaceWorks\Controllers\EventsController())->setups(new \RaceWorks\Core\Request('GET', '/x'), $esNone), 'No setups recorded for this event yet'), 'event setups tab: an event with no setups says so');
$esPrint = (new \RaceWorks\Controllers\SetupsController())->print(new \RaceWorks\Core\Request('GET', '/x'), $esIds[2]);
check(str_contains($esPrint, 'class="setup-car"') && preg_match('/sp-fl.*Camber.*-4\.13.*sp-rear.*Rear wing.*>8</s', $esPrint) === 1, 'printed setup sheet: the car drawn, each corner\'s values beside it, the rear wing at the rear');
$esTpl2 = $a->insert('setup_templates', ['name' => 'AAA first sheet', 'definition' => "## X\nY | mm"]);
$esCar2 = $a->insert('assets', ['kind' => 'car', 'nickname' => 'ES2']);
check((new \RaceWorks\Controllers\SetupsController())->templateFor($car) === $esTpl && (new \RaceWorks\Controllers\SetupsController())->templateFor($esCar2) === (string) $a->value('SELECT id FROM setup_templates WHERE team_id = :team_id ORDER BY created_at LIMIT 1'), 'new setup: a car starts on the template its last setup used; a car with none on the team\'s first');
$a->delete('assets', $esCar2);
foreach ($esIds as $esId) { $a->delete('setups', $esId); }
$a->delete('setup_templates', $esTpl);
$a->delete('setup_templates', $esTpl2);
$a->delete('events', $esEvent);
$a->delete('events', $esNone);

// ── Session data reports: the pages, and a layout's cars ─────────────────────
$drPlan = $a->insert('strategy_plans', ['name' => 'Report Q', 'race_start_at' => '2026-12-05 10:00:00'] + $ssPlanBase);
$drEmpty = (new \RaceWorks\Controllers\ReportsController())->session(new \RaceWorks\Core\Request('GET', '/x'), $drPlan);
check(str_contains($drEmpty, 'No data uploaded for this session yet') && !str_contains($drEmpty, 'type="file"'), 'data report: a session with no export says so (no upload for someone who can\'t edit)');
$a->insert('strategy_logger', ['plan_id' => $drPlan, 'source_name' => 'q.csv', 'columns_json' => json_encode(['columns' => $rpParsed['columns'], 'block' => 0]), 'rows_json' => json_encode($rpParsed['blocks'])]);
$drPage = (new \RaceWorks\Controllers\ReportsController())->session(new \RaceWorks\Core\Request('GET', '/x'), $drPlan);
check(str_contains($drPage, '1:45.091') && str_contains($drPage, 'guessed from the export') && str_contains($drPage, '<svg class="rpt-svg"') && str_contains($drPage, '#12 979'), 'data report: the fast lap, the car, charts, and a guessed layout said so');
$drSave = fn (string $id, array $post) => (new \RaceWorks\Controllers\ReportsController())->saveLayout(new \RaceWorks\Core\Request('POST', '/x', [], $post), $id);
$drSave('new', ['name' => 'Test layout', 'lap_time_channel' => 'Laps', 'cars' => [$car], 'ch' => [['name' => 'Laps', 'columns' => 'Lap Time', 'group' => 'Pace'], ['name' => 'FL', 'columns' => 'FL_PSI', 'unit' => 'psi', 'group' => 'Tires', 'corner' => 'FL']]]);
$drLayout = $a->one('SELECT * FROM report_layouts WHERE team_id = :team_id AND name = :n', ['n' => 'Test layout']);
check($drLayout !== null && $drLayout['lap_time_channel'] === 'Laps' && $a->find('assets', $car)['report_layout_id'] === $drLayout['id'], 'report layouts: saved with its lap time channel, and the ticked car uses it');
$drPage = (new \RaceWorks\Controllers\ReportsController())->session(new \RaceWorks\Core\Request('GET', '/x'), $drPlan);
check(!str_contains($drPage, 'guessed from the export') && str_contains($drPage, '>Pace</h2>') && str_contains($drPage, 'In the export but not in the layout: FR_PSI'), 'data report: the car\'s layout is used, and the export\'s other columns are listed');
$drEvent = (new \RaceWorks\Controllers\EventsController())->report(new \RaceWorks\Core\Request('GET', '/x'), $ssEvent);
check(str_contains($drEvent, 'Report Q') && str_contains($drEvent, '/strategy/' . $drPlan . '/report') && str_contains($drEvent, '>Pace</h2>'), 'event data tab: the car\'s sessions with exports, each linked to its own report');
$drSave($drLayout['id'], ['name' => 'Test layout', 'lap_time_channel' => 'Gone', 'ch' => [['name' => 'Laps', 'columns' => 'Lap Time']]]);
check($a->find('assets', $car)['report_layout_id'] === null && $a->find('report_layouts', $drLayout['id'])['lap_time_channel'] === null, 'report layouts: an unticked car stops using it; a lap time channel that isn\'t in the layout is dropped');
$a->delete('report_layouts', $drLayout['id']);
check(str_contains((new \RaceWorks\Controllers\ReportsController())->session(new \RaceWorks\Core\Request('GET', '/x'), $drPlan), 'the run sheet\'s <a href'), 'data report: with no upload of its own, the run sheet\'s Logger data is used, and it says so');

// A report's own uploads: kept apart from the run sheet's Logger data, several to a session (a race, a stint at a time).
$drLoggerBefore = $a->one('SELECT rows_json, columns_json FROM strategy_logger WHERE team_id = :team_id AND plan_id = :p', ['p' => $drPlan]);
$drFile = function (string $name, string $csv): array {
	$tmp = tempnam(sys_get_temp_dir(), 'rw');
	file_put_contents($tmp, $csv);
	return ['name' => $name, 'tmp_name' => $tmp, 'size' => filesize($tmp), 'error' => UPLOAD_ERR_OK];
};
$drMulti = fn (array $files) => ['csv' => ['name' => array_column($files, 'name'), 'tmp_name' => array_column($files, 'tmp_name'), 'size' => array_column($files, 'size'), 'error' => array_column($files, 'error')]];
$drUp = fn (string $plan, array $post, array $files = []) => (new \RaceWorks\Controllers\ReportsController())->upload(new \RaceWorks\Core\Request('POST', '/x', [], $post, [], $files), $plan);
$drPageOf = fn (string $plan) => (new \RaceWorks\Controllers\ReportsController())->session(new \RaceWorks\Core\Request('GET', '/x'), $plan);
$drUploads = fn (string $plan) => $a->all('SELECT * FROM report_uploads WHERE team_id = :team_id AND plan_id = :p ORDER BY seq', ['p' => $plan]);
$drTwoRuns = $rpCsv . "\n1 (Out Lap),2:30.000,24.0,24.2,130.0,4\n2,1:44.500,26.0,27.0,134.6,4";   // the engine off and on: laps start again
$drRes = $drUp($drPlan, [], ['csv' => $drFile('report.csv', $drTwoRuns)]);
check($drRes->status === 303 && count($drUploads($drPlan)) === 1 && $drUploads($drPlan)[0]['source_name'] === 'report.csv', 'report upload: stored with the report');
check($a->one('SELECT rows_json, columns_json FROM strategy_logger WHERE team_id = :team_id AND plan_id = :p', ['p' => $drPlan]) == $drLoggerBefore, 'report upload: the run sheet\'s Logger data (its lap table) is untouched');
$drPage = $drPageOf($drPlan);
check(str_contains($drPage, 'report.csv') && str_contains($drPage, '1:44.500') && str_contains($drPage, '1:45.091') && str_contains($drPage, 'Lap 8') && str_contains($drPage, 'Stint 2'), 'data report: its own upload wins over the run sheet\'s; a file whose laps start again is two stints, laps counted on through the session');
$drUp($drPlan, ['runs' => $drUploads($drPlan)[0]['id'], 'use' => ['1']]);
$drPage = $drPageOf($drPlan);
check(str_contains($drPage, '1:44.500') && !str_contains($drPage, '1:45.091') && !str_contains($drPage, 'Stint 2'), 'report upload: a run in the file that isn\'t this session can be left out');

$drRace = $a->insert('strategy_plans', ['name' => 'Report Race', 'race_start_at' => '2026-12-06 13:00:00'] + $ssPlanBase);
$drEvent = (new \RaceWorks\Controllers\EventsController())->report(new \RaceWorks\Core\Request('GET', '/x'), $ssEvent);
check(str_contains($drEvent, 'Report Race') && str_contains($drEvent, 'none yet') && str_contains($drEvent, 'report.csv'), 'event data tab: every session is listed, with or without data (the upload for one without is for editors)');
$drStint = fn (int $n, string $best) => "Lap,Lap Time,FL_PSI\n1 (Out Lap),2:31.000,24.1\n2,{$best},26.8\n3,1:46.000,27.6\n4 (In Lap),2:12.000,28.0";
$drUp($drRace, [], $drMulti([$drFile('stint10.csv', $drStint(10, '1:46.900')), $drFile('stint2.csv', $drStint(2, '1:45.500')), $drFile('stint1.csv', $drStint(1, '1:45.100'))]));
check(array_column($drUploads($drRace), 'source_name') === ['stint1.csv', 'stint2.csv', 'stint10.csv'], 'report upload: several files at once, in name order (stint2 before stint10)');
$drPage = $drPageOf($drRace);
check(str_contains($drPage, 'Stint 3') && str_contains($drPage, 'Lap 12 (In Lap)') && str_contains($drPage, '1:45.100'), 'data report: a race\'s stints laps counted on through the race, each a band');
$drUp($drRace, [], ['csv' => $drFile('stint2.csv', $drStint(2, '1:44.800'))]);
check(array_column($drUploads($drRace), 'source_name') === ['stint1.csv', 'stint2.csv', 'stint10.csv'] && str_contains($drPageOf($drRace), '1:44.800'), 'report upload: a file with the same name replaces it in its place');
$drUp($drRace, ['move' => $drUploads($drRace)[2]['id'], 'dir' => 'up']);
check(array_column($drUploads($drRace), 'source_name') === ['stint1.csv', 'stint10.csv', 'stint2.csv'], 'report upload: a file can be moved earlier or later in the session');
$drKept = "Lap,Lap Time,FL_PSI\n13 (Out Lap),2:31.000,24.1\n14,1:47.000,26.8";   // a logger that kept counting
$drUp($drRace, [], ['csv' => $drFile('stint11.csv', $drKept)]);
check(str_contains($drPageOf($drRace), 'Lap 14') && !str_contains($drPageOf($drRace), 'Lap 26'), 'data report: a run the logger kept counting through keeps its lap numbers');
$drEvent = (new \RaceWorks\Controllers\EventsController())->report(new \RaceWorks\Core\Request('GET', '/x'), $ssEvent);
check(substr_count($drEvent, '>Report Race</a></td>') === 1 && str_contains($drEvent, '4 files'), 'event data tab: a session with several files is one row');
$drSess = (new \RaceWorks\Reports\Source($a))->session($a->find('strategy_plans', $drRace));
$drEv = \RaceWorks\Reports\Builder::build(\RaceWorks\Reports\Layout::guess($drSess['columns']), [$drSess], true);
check(count($drEv['bands']) === 1 && $drEv['breaks'] === [1, 5, 9, 13], 'event report: a session is one band, its line broken at each stint (no line drawn across the stop)');
$drRes = $drUp($drRace, ['return' => 'event'], ['csv' => array_merge($drFile('big.csv', 'x'), ['size' => 9_000_000])]);
check(str_contains((string) $drRes->headers['Location'], '/events/' . $ssEvent . '/report') && count($drUploads($drRace)) === 4, 'report upload: a file too large stores nothing, and return=event goes back to the Data tab');
(new \RaceWorks\Controllers\ReportsController())->deleteUpload(new \RaceWorks\Core\Request('POST', '/x', [], ['upload' => $drUploads($drRace)[0]['id']]), $drRace);
check(array_column($drUploads($drRace), 'source_name') === ['stint10.csv', 'stint2.csv', 'stint11.csv'], 'report upload: one file can be removed');
(new \RaceWorks\Controllers\ReportsController())->deleteUpload(new \RaceWorks\Core\Request('POST', '/x', [], ['upload' => $drUploads($drPlan)[0]['id']]), $drPlan);
check($drUploads($drPlan) === [] && $a->one('SELECT id FROM strategy_logger WHERE team_id = :team_id AND plan_id = :p', ['p' => $drPlan]) !== null && str_contains($drPageOf($drPlan), 'the run sheet\'s'), 'report upload: with its uploads removed, the report goes back to the run sheet\'s Logger data');
$drReq = new \RaceWorks\Core\Request('POST', '/x', [], [], [], $drMulti([['name' => 'a.csv', 'tmp_name' => '/t/a', 'size' => 1, 'error' => 0], ['name' => '', 'tmp_name' => '', 'size' => 0, 'error' => UPLOAD_ERR_NO_FILE]]) + ['one' => ['name' => 'b.csv', 'tmp_name' => '/t/b', 'size' => 2, 'error' => 0]]);
check(array_column($drReq->files('csv'), 'name') === ['a.csv'] && array_column($drReq->files('one'), 'name') === ['b.csv'] && $drReq->file('csv') === null && $drReq->files('none') === [], 'request: files() reads one file field or several (key[] multiple), skipping empty slots');
$drUp($drRace, [], ['csv' => $drFile('stint12.csv', "Lap,Lap Time,FL_PSI\n,0:00.000,0\nOut Lap,2:40.000,24.0\n1,1:47.000,26.8")]);
$drSess = (new \RaceWorks\Reports\Source($a))->session($a->find('strategy_plans', $drRace));
$drLast = end($drSess['stints'])['rows'];
check($drSess['unnumbered'] === 1 && array_column($drLast, 'label') === ['Out Lap', '15'] && str_contains($drPageOf($drRace), 'Left out 1 row with no lap number'), 'data report: a row with no lap number isn\'t a lap (left out, and said so); one named as a lap stays');
$a->delete('strategy_plans', $drRace);
$a->delete('strategy_plans', $drPlan);

// ── Race report tab: a fake Red Mist ─────────────────────────────────────────
$rrRows = json_encode(array_merge(...array_map(fn ($c) => array_map(fn ($l) => ['n' => $c['n'], 'class' => $c['cls'], 'llp' => $l[0],
	'ttm' => sprintf('%02d:%02d:%06.3f', intdiv($l[1], 3600000), intdiv($l[1] % 3600000, 60000), ($l[1] % 60000) / 1000), 'ltm' => sprintf('00:%02d:%06.3f', intdiv($l[2], 60000), ($l[2] % 60000) / 1000),
	'lip' => (bool) $l[3], 'flg' => $l[4], 'dn' => 'Driver ' . $c['n'] . '-' . $l[5]], $c['laps']), array_slice($rrField, 0, 12))));
$rrAsked = [];
\RaceWorks\Http::$fetch = function (string $url) use ($rrRows, &$rrAsked): ?string {
	$rrAsked[] = $url;
	return match (true) {
		str_contains($url, '/Events/LoadSessions?eventId=540') => json_encode([['sid' => 34, 'n' => 'Saturday', 'st' => '2026-12-05T08:00:00'], ['sid' => 35, 'n' => 'Sunday - 7 hour', 'st' => '2026-12-06T08:00:00']]),
		str_contains($url, '/Events/LoadSessionLaps?eventId=540&sessionId=35') => $rrRows,
		str_contains($url, 'GetAvailability') => json_encode(['sessionCompleted' => true, 'pitReportAvailable' => false]),
		default => null,
	};
};
db()->run("DELETE FROM feed_cache WHERE cache_key LIKE 'rm-%:540%'");
$rrEvent = $a->insert('events', ['name' => 'RR', 'start_date' => '2026-12-05', 'end_date' => '2026-12-06', 'redmist_event' => 540]);
$a->insert('event_entries', ['event_id' => $rrEvent, 'asset_id' => $car, 'race_number' => (string) $rrField[0]['n']]);
$rrPage = (new \RaceWorks\Controllers\EventsController())->race(new \RaceWorks\Core\Request('GET', '/x'), $rrEvent);
check(str_contains($rrPage, 'Sunday - 7 hour') && str_contains($rrPage, 'results</h2>') && str_contains($rrPage, 'class="rpt-svg rpt-strategy"') && str_contains($rrPage, 'rpt-ours-row'), 'race tab: the newest Red Mist session of the event, its results, strategy chart, our car marked');
$rrBefore = count($rrAsked);
(new \RaceWorks\Controllers\EventsController())->race(new \RaceWorks\Core\Request('GET', '/x'), $rrEvent);
check(count(array_filter(array_slice($rrAsked, $rrBefore), fn ($u) => str_contains($u, 'LoadSessionLaps'))) === 0, 'race tab: a finished session\'s laps are fetched once and kept');
$rrPage34 = (new \RaceWorks\Controllers\EventsController())->race(new \RaceWorks\Core\Request('GET', '/x', ['s' => '540:34']), $rrEvent);
check(str_contains($rrPage34, 'no lap data for this session'), 'race tab: a session Red Mist has no laps for says so');
$a->update('events', $rrEvent, ['redmist_event' => null]);
check(str_contains((new \RaceWorks\Controllers\EventsController())->race(new \RaceWorks\Core\Request('GET', '/x'), $rrEvent), 'No Red Mist sessions for this event yet'), 'race tab: an event with no Red Mist sessions explains how to get some');
\RaceWorks\Http::$fetch = null;
db()->run("DELETE FROM feed_cache WHERE cache_key LIKE 'rm-%:540%'");
$a->delete('events', $rrEvent);

// ── Logger data: a corrupt or empty stored import reads as no logger, never an error ──
$lgCtl = new \RaceWorks\Controllers\Strategy\LoggerController();
$lgPayload = new \ReflectionMethod(\RaceWorks\Controllers\Strategy\LoggerController::class, 'loggerPayload');
foreach (['not json' => ['{', '[['], 'empty' => ['', ''], 'null' => ['null', 'null']] as $lgWhat => [$lgCols, $lgRows]) {
	$lgPlan = $a->insert('strategy_plans', ['event_id' => $pvEvent, 'name' => 'LG ' . $lgWhat, 'race_length_ms' => 900000, 'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
	$a->insert('strategy_logger', ['plan_id' => $lgPlan, 'source_name' => 'bad.csv', 'columns_json' => $lgCols, 'rows_json' => $lgRows]);
	$lgGot = null;
	try {
		$lgGot = $lgPayload->invoke($lgCtl, $a->find('strategy_plans', $lgPlan));
	} catch (Throwable $e) {
		$lgGot = get_class($e) . ': ' . $e->getMessage();
	}
	check(is_array($lgGot) && $lgGot['columns'] === [] && (array) $lgGot['laps'] === [], "logger: a stored import that is {$lgWhat} gives the sheet no logger columns" . (is_string($lgGot) ? " ({$lgGot})" : ''));
	$lgPage = null;
	try {
		$lgPage = $lgCtl->logger(new Request('GET', '/strategy/' . $lgPlan . '/logger'), $lgPlan);
	} catch (Throwable $e) {
		$lgPage = get_class($e) . ': ' . $e->getMessage();
	}
	check(is_string($lgPage) && !str_contains($lgPage, 'Error:') && str_contains($lgPage, 'Logger'), "logger: the import page opens when the stored import is {$lgWhat}" . (is_string($lgPage) && strlen($lgPage) < 300 ? " ({$lgPage})" : ''));
}

// ── Ingest: counts what was stored; text that isn't UTF-8 is stored with substitutes ──
$igT = 1796500000000;
$igSession = ['kind' => 'session', 'event_device_id' => 'ed-ig', 'device' => ['id' => 'dev-ig', 'name' => 'IG', 'streamingKey' => 'NOCAR'], 'event' => ['id' => 'ev-ig', 'name' => 'IG'],
	'start_time' => '2026-12-08T10:00:00+00:00', 'channels' => [['name' => 'oil', 'units' => '']]];
$tA->ingest(['event_device_id' => 'ed-ig', 'items' => [$igSession]]);
$igSid = (string) $a->value("SELECT id FROM telemetry_sessions WHERE team_id = :team_id AND podium_event_device_id = 'ed-ig'");
// A row already under (session, at) that this team's reads don't see: the insert finds the key taken.
db()->run('INSERT INTO telemetry_samples (session_id, at, team_id, data_json) VALUES (:s, :at, :t, :d)', ['s' => $igSid, 'at' => Convert::dt($igT), 't' => $teamB, 'd' => '{}']);
$igDup = $tA->ingest(['event_device_id' => 'ed-ig', 'items' => [['kind' => 'sample', 'utc' => $igT, 'data' => ['oil' => 90]]]]);
check($igDup['samples'] === 0, 'ingest: a sample whose key is already stored counts 0 samples, not 1');
$igBad = $tA->ingest(['event_device_id' => 'ed-ig', 'items' => [['kind' => 'sample', 'utc' => $igT + 5000, 'data' => ['oil' => 91, "na\xC3me" => "bad\xFFtext"]]]]);
$igRow = (string) $a->value('SELECT data_json FROM telemetry_samples WHERE team_id = :team_id AND session_id = :s AND at = :at', ['s' => $igSid, 'at' => Convert::dt($igT + 5000)]);
$igData = json_decode($igRow, true);
check($igBad['samples'] === 1 && is_array($igData) && ($igData['oil'] ?? null) === 91 && ($igData["na\u{FFFD}me"] ?? null) === "bad\u{FFFD}text",
	'ingest: a sample with text that isn\'t UTF-8 is stored with U+FFFD in its place, and its other channels read back');
db()->run('DELETE FROM telemetry_samples WHERE session_id = :s', ['s' => $igSid]);

// ── Migrations: one run at a time ────────────────────────────────────────────
$mgDir = sys_get_temp_dir() . '/rw-mig-' . bin2hex(random_bytes(4));
mkdir($mgDir);
file_put_contents($mgDir . '/999_lock_test.sql', "CREATE TABLE lock_test (x INT);\n");
$mgOther = new PDO("mysql:host={$host};dbname=" . Config::get('db.name'), $user, $pass, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$mgOther->query("SELECT GET_LOCK(CONCAT('rw_migrate:', DATABASE()), 5)")->fetchColumn();
$mgRan = null;
try {
	$mgRan = (new Migrator(db(), $mgDir))->migrate(0);
} catch (RuntimeException $e) {
	$mgRan = 'refused';
}
$mgTable = (int) db()->value("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'lock_test'");
check($mgRan === 'refused' && $mgTable === 0 && !in_array('999_lock_test', db()->column('SELECT version FROM schema_migrations'), true),
	'migrations: a run while another holds the lock applies nothing and says so');
$mgOther->query("SELECT RELEASE_LOCK(CONCAT('rw_migrate:', DATABASE()))");
check((new Migrator(db(), $mgDir))->migrate(0) === ['999_lock_test'], 'migrations: once the lock is free the run goes ahead');
db()->run('DROP TABLE lock_test');
db()->run("DELETE FROM schema_migrations WHERE version = '999_lock_test'");
unlink($mgDir . '/999_lock_test.sql');
rmdir($mgDir);

// ── Flash cookie: only one this app signed is read ───────────────────────────
$flRead = function (string $cookie) {
	(new ReflectionProperty(\RaceWorks\Core\Flash::class, 'pending'))->setValue(null, null);
	$_COOKIE['rw_flash'] = $cookie;
	$got = \RaceWorks\Core\Flash::take();
	unset($_COOKIE['rw_flash']);
	(new ReflectionProperty(\RaceWorks\Core\Flash::class, 'pending'))->setValue(null, null);
	return $got;
};
$flPlanted = json_encode(['t' => 'ok', 'm' => 'Planted', 'u' => ['action' => '/jobs/bulk', 'fields' => ['action' => 'delete', 'ids' => ['j1']]]]);
check($flRead($flPlanted) === null, 'flash: a cookie without a signature (another app on the host) is ignored');
check($flRead(str_repeat('0', 64) . '|' . $flPlanted) === null, 'flash: a cookie with a wrong signature is ignored');
check(($flRead(\RaceWorks\Core\Flash::encode(['t' => 'ok', 'm' => 'Saved.']))['message'] ?? null) === 'Saved.', 'flash: a cookie this app signed is read');
check(($flRead(\RaceWorks\Core\Flash::encode(['t' => 'ok', 'm' => 'Fuel | tires | notes saved.']))['message'] ?? null) === 'Fuel | tires | notes saved.', 'flash: a signed message holding the separator is read whole');

// ── Several editors on one run sheet: merges, conflicts, presence, the timing writer ──
require __DIR__ . '/php/integration/record-locking.php';

// ── JSON error replies: a sentence for the person, a code for a script ──
require __DIR__ . '/php/integration/json-errors.php';

// ── The debrief shows the run sheet's own figures ──
require __DIR__ . '/php/integration/debrief-summary.php';

// ── Shared plumbing: a plan's laps, the bridge's key and body ──
require __DIR__ . '/php/integration/plumbing.php';

// ── Shared tracks: the master list, a team's own copy, switching back ──
require __DIR__ . '/php/integration/shared-tracks.php';

// ── Members: who may change, reset or remove whom ──

$mbMake = function (string $role, string $email, bool $alsoTeamB = false) use ($teamA, $teamB) {
	$uid = Uuid::v7();
	$now = gmdate('Y-m-d H:i:s');
	db()->insert('users', ['id' => $uid, 'email' => $email, 'name' => $email, 'password_hash' => 'old-hash', 'created_at' => $now, 'updated_at' => $now]);
	$mid = Uuid::v7();
	db()->insert('team_members', ['id' => $mid, 'team_id' => $teamA, 'user_id' => $uid, 'role' => $role, 'created_at' => $now, 'updated_at' => $now]);
	if ($alsoTeamB) {
		db()->insert('team_members', ['id' => Uuid::v7(), 'team_id' => $teamB, 'user_id' => $uid, 'role' => 'owner', 'created_at' => $now, 'updated_at' => $now]);
	}
	return $mid;
};
$mbPost = function (string $path, array $post, string $session) {
	Auth::reset();
	$_SERVER['HTTP_COOKIE'] = 'rw_session=' . $session;
	$req = new Request('POST', $path, [], $post + ['_csrf' => hash_hmac('sha256', 'csrf|' . hash('sha256', $session), app_key())], []);
	try {
		return \RaceWorks\Core\App::handle($req);
	} catch (\RaceWorks\Core\HttpException $e) {
		return new Response('', $e->status);
	}
};
$mbHash = fn (string $mid) => db()->value('SELECT u.password_hash FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.id = :id', ['id' => $mid]);
$mbRole = fn (string $mid) => db()->value('SELECT role FROM team_members WHERE id = :id', ['id' => $mid]);
$mbAdmin = $tsUser('admin', 'mb-admin@example.com');
$mbOwner = $tsUser('owner', 'mb-owner@example.com');
$mbEng = $tsUser('engineer', 'mb-eng@example.com');
$mbReset = fn (string $mid, string $session) => $mbPost('/settings/members/' . $mid . '/reset', [], $session);

$mbOwn = $mbMake('owner', 'mb-owner2@example.com');
$r = $mbReset($mbOwn, $mbAdmin);
check($r->status === 403 && $mbHash($mbOwn) === 'old-hash', 'members: an admin cannot reset an owner\'s password');

$mbShared = $mbMake('crew', 'mb-shared@example.com', true);
$r = $mbReset($mbShared, $mbOwner);
check($r->status === 403 && $mbHash($mbShared) === 'old-hash', 'members: a reset is refused when the account is also on another team, even for an owner');

$mbOwn2 = $mbMake('owner', 'mb-owner3@example.com');
$r1 = $mbPost('/settings/members/' . $mbOwn2, ['role' => 'viewer'], $mbAdmin);
$r2 = $mbPost('/settings/members/' . $mbOwn2 . '/remove', [], $mbAdmin);
check($r1->status === 403 && $r2->status === 403 && $mbRole($mbOwn2) === 'owner', 'members: an admin cannot demote or remove an owner who is not the last one');

$mbAdm2 = $mbMake('admin', 'mb-admin2@example.com');
$mbCrew = $mbMake('crew', 'mb-crew@example.com');
$r1 = $mbReset($mbAdm2, $mbOwner);
$r2 = $mbReset($mbCrew, $mbAdmin);
check($r1->status === 200 && $mbHash($mbAdm2) !== 'old-hash' && $r2->status === 200 && $mbHash($mbCrew) !== 'old-hash', 'members: an owner can reset an admin\'s password, and an admin a crew member\'s');

// Role change, reset and removal over each (caller, target) pair, [change, reset, remove]: a manager manages only lower ranks;
// an owner also changes and removes a co-owner but can't reset one directly; an engineer manages no one.
$mbRoles = ['owner', 'admin', 'manager', 'engineer', 'crew', 'viewer'];
$mbAllowed = ['admin' => ['owner' => [0, 0, 0], 'admin' => [0, 0, 0]], 'owner' => ['owner' => [1, 0, 1], 'admin' => [1, 1, 1]], 'engineer' => []];
foreach (['manager', 'engineer', 'crew', 'viewer'] as $low) {
	$mbAllowed['admin'][$low] = [1, 1, 1];
	$mbAllowed['owner'][$low] = [1, 1, 1];
}
foreach ($mbRoles as $t) {
	$mbAllowed['engineer'][$t] = [0, 0, 0];
}
$mbSessions = ['admin' => $mbAdmin, 'owner' => $mbOwner, 'engineer' => $mbEng];
$mbWrong = [];
foreach ($mbAllowed as $caller => $targets) {
	foreach ($targets as $target => $want) {
		$mid = $mbMake($target, "mb-t-{$caller}-{$target}-u-" . getmypid() . '@example.com');
		$did = $mbPost('/settings/members/' . $mid, ['role' => $target === 'crew' ? 'viewer' : 'crew'], $mbSessions[$caller]);
		$changed = $did->status === 303 && $mbRole($mid) !== $target;
		$mid = $mbMake($target, "mb-t-{$caller}-{$target}-r-" . getmypid() . '@example.com');
		$reset = $mbReset($mid, $mbSessions[$caller]);
		$resetDone = $reset->status === 200 && $mbHash($mid) !== 'old-hash';
		$mid = $mbMake($target, "mb-t-{$caller}-{$target}-d-" . getmypid() . '@example.com');
		$gone = $mbPost('/settings/members/' . $mid . '/remove', [], $mbSessions[$caller]);
		$removed = $gone->status === 303 && $mbRole($mid) === null;
		if ([(int) $changed, (int) $resetDone, (int) $removed] !== $want) {
			$mbWrong[] = "{$caller} on {$target}: change " . (int) $changed . ', reset ' . (int) $resetDone . ', remove ' . (int) $removed;
		}
	}
}
check($mbWrong === [], 'members: role change, reset and removal follow the rank rule for every caller and target: ' . implode('; ', $mbWrong));

// Nobody resets their own password here, whatever their role.
$mbSelf = function (string $role, string $email) use ($tsUser, $mbReset, $mbHash) {
	$session = $tsUser($role, $email);
	$mid = db()->value('SELECT m.id FROM team_members m JOIN users u ON u.id = m.user_id WHERE u.email = :e', ['e' => $email]);
	return [$mbReset($mid, $session)->status, $mbHash($mid)];
};
check($mbSelf('admin', 'mb-self-admin@example.com') === [403, 'x'] && $mbSelf('owner', 'mb-self-owner@example.com') === [403, 'x'], 'members: a member cannot reset their own password, an owner included');

// Only an owner makes owners, for anyone and for themselves.
$mbSelfAdmin = db()->value('SELECT m.id FROM team_members m JOIN users u ON u.id = m.user_id WHERE u.email = :e', ['e' => 'mb-self-admin@example.com']);
$mbSelfSession = $tsUser('admin', 'mb-self-acts@example.com');
$mbSelfMid = db()->value('SELECT m.id FROM team_members m JOIN users u ON u.id = m.user_id WHERE u.email = :e', ['e' => 'mb-self-acts@example.com']);
$mbLow = $mbMake('viewer', 'mb-promote@example.com');
$r1 = $mbPost('/settings/members/' . $mbLow, ['role' => 'owner'], $mbAdmin);
$r2 = $mbPost('/settings/members/' . $mbSelfMid, ['role' => 'owner'], $mbSelfSession);
check($r1->status === 403 && $mbRole($mbLow) === 'viewer' && $r2->status === 403 && $mbRole($mbSelfMid) === 'admin', 'members: an admin cannot make anyone an owner, themselves included');
// Strict rank: an admin acts on no admin, so not on their own row either (a role change, a demotion, removal).
$r1 = $mbPost('/settings/members/' . $mbSelfMid, ['role' => 'crew'], $mbSelfSession);
$r2 = $mbPost('/settings/members/' . $mbSelfMid . '/remove', [], $mbSelfSession);
check($r1->status === 403 && $r2->status === 403 && $mbRole($mbSelfMid) === 'admin', 'members: an admin can neither re-role nor remove themselves here');

// An account on another team is not attached by an email; a new email still makes a new account.
$mbElsewhere = $mbMake('crew', 'mb-elsewhere@example.com', true);
$mbUid = db()->value('SELECT user_id FROM team_members WHERE id = :id', ['id' => $mbElsewhere]);
db()->delete('team_members', ['id' => $mbElsewhere]);
$mbCount = fn (string $email) => (int) db()->value('SELECT COUNT(*) FROM team_members m JOIN users u ON u.id = m.user_id WHERE u.email = :e AND m.team_id = :t', ['e' => $email, 't' => $teamA]);
$r = $mbPost('/settings/members', ['email' => 'mb-elsewhere@example.com', 'role' => 'viewer'], $mbAdmin);
check($r->status === 303 && $mbCount('mb-elsewhere@example.com') === 0 && (int) db()->value('SELECT COUNT(*) FROM team_members WHERE user_id = :u', ['u' => $mbUid]) === 1, 'members: adding an email whose account is on another team attaches nothing');
$r = $mbPost('/settings/members', ['email' => 'mb-brand-new@example.com', 'name' => 'Brand New', 'role' => 'viewer'], $mbAdmin);
check($r->status === 200 && $mbCount('mb-brand-new@example.com') === 1, 'members: adding a new email still creates the account and the membership');

// An account left on no team is not handed to the next team with its old password: attaching it resets the password and signs its devices out.
$mbOldPw = 'known-to-team-a';
$mbAlice = $mbMake('crew', 'mb-alice-' . getmypid() . '@example.com');
$mbAliceUid = db()->value('SELECT user_id FROM team_members WHERE id = :id', ['id' => $mbAlice]);
db()->update('users', ['password_hash' => password_hash($mbOldPw, PASSWORD_DEFAULT), 'force_password_change' => 0], ['id' => $mbAliceUid]);
$mbAliceSession = bin2hex(random_bytes(32));
db()->insert('user_sessions', ['id' => Uuid::v7(), 'user_id' => $mbAliceUid, 'team_id' => $teamA, 'token_hash' => hash('sha256', $mbAliceSession), 'ip_address' => '127.0.0.1', 'user_agent' => 't',
	'created_at' => gmdate('Y-m-d H:i:s'), 'last_seen_at' => gmdate('Y-m-d H:i:s'), 'expires_at' => gmdate('Y-m-d H:i:s', time() + 3600)]);
$mbPost('/settings/members/' . $mbAlice . '/remove', [], $mbAdmin);
$mbBOwner = bin2hex(random_bytes(32));
$mbBUid = Uuid::v7();
db()->insert('users', ['id' => $mbBUid, 'email' => 'mb-b-owner-' . getmypid() . '@example.com', 'name' => 'B', 'password_hash' => 'x', 'created_at' => gmdate('Y-m-d H:i:s'), 'updated_at' => gmdate('Y-m-d H:i:s')]);
db()->insert('team_members', ['id' => Uuid::v7(), 'team_id' => $teamB, 'user_id' => $mbBUid, 'role' => 'owner', 'created_at' => gmdate('Y-m-d H:i:s'), 'updated_at' => gmdate('Y-m-d H:i:s')]);
db()->insert('user_sessions', ['id' => Uuid::v7(), 'user_id' => $mbBUid, 'team_id' => $teamB, 'token_hash' => hash('sha256', $mbBOwner), 'ip_address' => '127.0.0.1', 'user_agent' => 't',
	'created_at' => gmdate('Y-m-d H:i:s'), 'last_seen_at' => gmdate('Y-m-d H:i:s'), 'expires_at' => gmdate('Y-m-d H:i:s', time() + 3600)]);
$r = $mbPost('/settings/members', ['email' => 'mb-alice-' . getmypid() . '@example.com', 'role' => 'admin'], $mbBOwner);
$mbAliceRow = db()->one('SELECT password_hash, force_password_change FROM users WHERE id = :id', ['id' => $mbAliceUid]);
check($r->status === 200 && (int) db()->value('SELECT COUNT(*) FROM team_members WHERE user_id = :u AND team_id = :t', ['u' => $mbAliceUid, 't' => $teamB]) === 1
	&& !password_verify($mbOldPw, $mbAliceRow['password_hash']) && (int) $mbAliceRow['force_password_change'] === 1
	&& db()->value('SELECT revoked_at FROM user_sessions WHERE token_hash = :h', ['h' => hash('sha256', $mbAliceSession)]) !== null
	&& str_contains($r->body, 'temporary password')
	&& str_contains((string) db()->value("SELECT changes FROM audit_log WHERE entity_type = 'team_members' AND action = 'create' AND changes LIKE :e ORDER BY created_at DESC LIMIT 1", ['e' => '%mb-alice-' . getmypid() . '%']), '"password":"reset"'), 'members: attaching an account left on no team gives it a new password, signs its devices out and shows the password');

// A member on several teams can still be re-roled and removed here: only a reset is refused for them.
$mbMulti = $mbMake('crew', 'mb-multi@example.com', true);
$r1 = $mbPost('/settings/members/' . $mbMulti, ['role' => 'viewer'], $mbAdmin);
$r2 = $mbPost('/settings/members/' . $mbMulti . '/remove', [], $mbAdmin);
check($r1->status === 303 && $r2->status === 303 && $mbRole($mbMulti) === null, 'members: a member on several teams can be given another role and removed here');

// The screen offers what the server allows.
Auth::reset();
$_SERVER['HTTP_COOKIE'] = 'rw_session=' . $mbAdmin;
$mbPage = \RaceWorks\Core\App::handle(new Request('GET', '/settings/members'))->body;
$mbOwnerMid = db()->value('SELECT m.id FROM team_members m JOIN users u ON u.id = m.user_id WHERE u.email = :e', ['e' => 'mb-owner@example.com']);
$mbCrewMid = $mbMake('crew', 'mb-shown@example.com');
$mbPage2 = \RaceWorks\Core\App::handle(new Request('GET', '/settings/members'))->body;
Auth::reset();
$_SERVER['HTTP_COOKIE'] = 'rw_session=' . $mbSelfSession;
$mbPageSelf = \RaceWorks\Core\App::handle(new Request('GET', '/settings/members'))->body;
check(!str_contains($mbPage, '/settings/members/' . $mbOwnerMid) && str_contains($mbPage2, '/settings/members/' . $mbCrewMid . '/reset') && str_contains($mbPage2, '/settings/members/' . $mbCrewMid . '/remove'), 'members: an admin\'s screen offers nothing on an owner and Save, Reset and Remove on a crew member');
check(str_contains($mbPageSelf, '/settings/members/' . $mbCrewMid . '/reset') && !str_contains($mbPageSelf, '/settings/members/' . $mbSelfMid), 'members: an admin\'s own row offers no Reset, Save or Remove, while a crew member\'s offers Reset');
check(Members::canManage('admin', 'owner') === false && Members::canManage('admin', 'admin') === false && Members::canManage('admin', 'manager') === true && Members::canManage('owner', 'owner') === true && Members::canManage('owner', 'owner', false, true) === false && Members::canManage('admin', 'crew', true, true) === false && Members::canManage('admin', 'crew', true) === true && Members::canManage('crew', 'viewer') === false && Members::canManage(null, 'viewer') === false, 'Members::canManage: the rule itself');

// ── Driver pace history: earlier sheets of the same car and track ───────────
$phCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Pace car', 'base_km' => 0]);
$phOther = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Pace car 2', 'base_km' => 0]);
$phTrack2 = $a->insert('tracks', ['name' => 'Elsewhere', 'timezone' => 'America/New_York']);
$phLayout2 = $a->insert('track_layouts', ['track_id' => $trackA, 'name' => 'Short course', 'length_km' => 3.0]);
$phTire = fn ($serial, $brand, $retired = null) => $a->insert('parts', ['part_type_id' => $tireType, 'serial' => $serial, 'initial_km' => 0, 'brand' => $brand, 'model' => $brand ? 'RE-71RS' : null, 'retired_on' => $retired]);
[$phY, $phB, $phN, $phSpare] = [$phTire('PH-Y', 'Yokohama', '2026-10-01'), $phTire('PH-B', 'Bridgestone'), $phTire('PH-N', null), $phTire('PH-S', 'Hoosier')];
$phSheet = function (string $name, string $car, array $event, ?string $start, array $laps, ?string $tire = null) use ($a) {
	$ev = $a->insert('events', ['name' => $name . ' weekend', 'start_date' => '2026-10-01', 'end_date' => '2026-10-02'] + $event);
	$en = $a->insert('event_entries', ['event_id' => $ev, 'asset_id' => $car]);
	$id = $a->insert('strategy_plans', ['event_id' => $ev, 'entry_id' => $en, 'name' => $name, 'mode' => 'race', 'race_length_ms' => 3600000,
		'tank_capacity_l' => 80, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 95000, 'race_start_at' => $start,
		'start_tires' => $tire ? json_encode(['set_id' => null, 'tires' => ['FL' => $tire]]) : null]);
	foreach ($laps as $n => $flag) {
		$a->insert('strategy_laps', ['plan_id' => $id, 'seq' => $n + 1, 'flag' => $flag, 'lap_ms' => 95000, 'is_pit' => 0]);
	}
	\RaceWorks\RunSheetTires::rebuild($a, $id);
	return $id;
};
$phHere = ['track_id' => $trackA];
$phOld = $phSheet('Race1', $phCar, $phHere + ['layout_id' => $layout], '2026-10-01 15:00:00', ['G', 'G', 'G'], $phY);
$phOlder = $phSheet('Practice', $phCar, ['layout_id' => $layout], '2026-09-30 15:00:00', ['G', 'G']);          // track only through its layout
$phEmpty = $phSheet('Quali', $phCar, $phHere, '2026-10-01 10:00:00', ['Y', 'P']);                                 // no green lap
$phOtherCar = $phSheet('Car 2 race', $phOther, $phHere, '2026-10-01 15:00:00', ['G']);
$phOtherTrack = $phSheet('Away', $phCar, ['track_id' => $phTrack2], '2026-09-01 15:00:00', ['G']);
$phOtherLayout = $phSheet('Short', $phCar, ['layout_id' => $phLayout2], '2026-09-02 15:00:00', ['G']);
$phNow = $phSheet('Race2', $phCar, $phHere + ['layout_id' => $layout], '2026-10-02 15:00:00', ['G'], $phB);
$phLater = $phSheet('Race3', $phCar, $phHere, '2026-10-03 15:00:00', ['G']);
$b->insert('strategy_plans', ['event_id' => $b->insert('events', ['name' => 'B', 'start_date' => '2026-10-01', 'end_date' => '2026-10-01', 'track_id' => $trackB]), 'name' => 'B race', 'race_length_ms' => 1, 'tank_capacity_l' => 80, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 95000]);
$ph = \RaceWorks\PaceHistory::forPlan($a, $a->find('strategy_plans', $phNow));
check(array_column($ph['sheets'], 'name') === ['Race1', 'Practice'], 'pace history: earlier sheets of this car on this track and layout with green laps, newest first: ' . implode(', ', array_column($ph['sheets'], 'name')));
check($ph['sheets'][0]['startedAt'] === strtotime('2026-10-01 15:00:00 UTC') * 1000 && count($ph['sheets'][0]['laps']) === 3 && $ph['sheets'][0]['plan']['start_tires']['tires']['FL'] === $phY, 'pace history: a sheet comes with its start time, laps and start tires');
check(!isset($ph['sheets'][0]['plan']['logger']) && isset($ph['sheets'][0]['plan']['tank_capacity_l']) && array_key_exists('stop_data', $ph['sheets'][0]['laps'][0]), 'pace history: the plan inputs and lap columns the engine reads, nothing else');
check(($ph['tireModels'][$phY]['brand'] ?? null) === 'Yokohama' && ($ph['tireModels'][$phB]['brand'] ?? null) === 'Bridgestone' && isset($ph['tireModels'][$phSpare]),
	'pace history: brands of the tires those sheets ran (retired ones too) and of tires in use');
check(!isset($ph['tireModels'][$phN]), 'pace history: a tire with no brand or model recorded is left out');
check(\RaceWorks\PaceHistory::forPlan($a, $a->find('strategy_plans', $phOld))['sheets'][0]['name'] === 'Practice', 'pace history: only sheets that started before this one');
$phNoCar = $a->insert('strategy_plans', ['event_id' => $a->insert('events', ['name' => 'No car', 'start_date' => '2026-10-05', 'end_date' => '2026-10-05', 'track_id' => $trackA]),
	'name' => 'Unentered', 'race_length_ms' => 1, 'tank_capacity_l' => 80, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 95000]);
check(\RaceWorks\PaceHistory::forPlan($a, $a->find('strategy_plans', $phNoCar))['sheets'] === [], 'pace history: none for a sheet with no car');
$phMany = [];
for ($i = 0; $i < 2 * \RaceWorks\PaceHistory::MAX_SHEETS; $i++) {
	$phMany[] = $phSheet('Old ' . $i, $phCar, $phHere, sprintf('2026-08-%02d 15:00:00', 10 + $i), $i % 2 ? ['Y'] : ['G']);
}
$phNames = array_column(\RaceWorks\PaceHistory::forPlan($a, $a->find('strategy_plans', $phNow))['sheets'], 'name');
check(count($phNames) === \RaceWorks\PaceHistory::MAX_SHEETS && in_array('Old 4', $phNames, true) && !in_array('Old 2', $phNames, true) && !in_array('Old 15', $phNames, true), 'pace history: sheets with no green lap don\'t use up the newest ' . \RaceWorks\PaceHistory::MAX_SHEETS . ': ' . implode(', ', $phNames));

// The demo's seed (demo/seed.php), run as bin/demo runs it, on its own scratch database: only with demo.enabled, only on an
// empty database or the demo's own, and a second run leaves exactly what the first did.
$dsName = 'rw_test_demo_' . getmypid();
$dsConfig = sys_get_temp_dir() . '/rw-demo-seed-' . getmypid() . '.php';
$dsWrite = fn (bool $on) => file_put_contents($dsConfig, '<?php return ' . var_export(['db' => ['host' => $host, 'port' => 3306, 'name' => $dsName, 'user' => $user, 'pass' => $pass],
	'app_key' => str_repeat('cd', 32), 'base_path' => '', 'demo' => ['enabled' => $on]], true) . ';');
$dsRun = function (array $args = []) use ($dsConfig): array {
	$cmd = array_merge([PHP_BINARY, RW_ROOT . '/demo/seed.php'], $args);
	$p = proc_open($cmd, [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, RW_ROOT, ['RW_CONFIG' => $dsConfig] + getenv());
	$out = stream_get_contents($pipes[1]);
	$err = stream_get_contents($pipes[2]);
	return ['code' => proc_close($p), 'out' => $out, 'err' => $err];
};
register_shutdown_function(function () use ($server, $dsName, $dsConfig) { $server->exec("DROP DATABASE IF EXISTS `{$dsName}`"); @unlink($dsConfig); });
$dsWrite(false);
$dsOff = $dsRun();
check($dsOff['code'] !== 0 && str_contains($dsOff['err'], 'demo.enabled') && $server->query("SHOW DATABASES LIKE '{$dsName}'")->fetch() === false,
	'demo seed: refuses without demo.enabled, and creates nothing');
$dsWrite(true);
$dsFirst = $dsRun();
$dsTeam = (json_decode((string) preg_replace('/^.*\n(?=\{)/s', '', trim($dsFirst['out'])), true) ?: [])['team'] ?? '';
check($dsFirst['code'] === 0 && $dsTeam !== '', 'demo seed: seeds an empty database' . ($dsFirst['code'] !== 0 ? ': ' . $dsFirst['err'] : ''));
$dsDb = new PDO("mysql:host={$host};dbname={$dsName}", $user, $pass, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
// What the demo holds: every table's rows of the demo team, the logins, and the ids and content of the people, plans and laps.
$dsState = function () use ($dsDb, $dsTeam): array {
	$st = [];
	foreach ($dsDb->query("SELECT table_name FROM information_schema.columns WHERE table_schema = DATABASE() AND column_name = 'team_id' ORDER BY table_name")->fetchAll(PDO::FETCH_COLUMN) as $t) {
		$q = $dsDb->prepare("SELECT COUNT(*) FROM `$t` WHERE team_id = ?");
		$q->execute([$dsTeam]);
		$st[$t] = (int) $q->fetchColumn();
	}
	$st['users'] = $dsDb->query("SELECT GROUP_CONCAT(CONCAT(id, ' ', email) ORDER BY email) FROM users")->fetchColumn();
	$st['teams'] = $dsDb->query('SELECT GROUP_CONCAT(id) FROM teams')->fetchColumn();
	$st['people'] = $dsDb->query("SELECT GROUP_CONCAT(CONCAT(id, ' ', first_name, ' ', COALESCE(last_name, '')) ORDER BY id) FROM people")->fetchColumn();
	$st['plans'] = $dsDb->query('SELECT GROUP_CONCAT(CONCAT(id, name, race_start_at, timing_from_at, retired_lap IS NULL) ORDER BY id) FROM strategy_plans')->fetchColumn();
	$st['laps'] = $dsDb->query('SELECT MD5(GROUP_CONCAT(CONCAT_WS("|", id, plan_id, seq, lap_ms, entered_ms, flag, driver_person_id) ORDER BY id)) FROM strategy_laps')->fetchColumn();
	return $st;
};
$dsOnce = $dsState();
check($dsOnce['strategy_plans'] === 2 && $dsOnce['strategy_laps'] === 167 + 121 && str_contains((string) $dsOnce['people'], 'Cody Forbes') && str_contains((string) $dsOnce['users'], 'demo@demo.local'),
	'demo seed: both run sheets with every lap, the drivers, the demo login: ' . $dsOnce['strategy_laps'] . ' laps');
// A lap the demo's live timing added since, as a run does: gone after the next seed.
$dsDb->exec("INSERT INTO strategy_laps (id, team_id, plan_id, seq, created_at, updated_at) VALUES ('01a20000-0000-7000-8000-0000000000aa', '{$dsTeam}', '01a229e5-92f3-795d-a429-787bf4bc880d', 999, UTC_TIMESTAMP(), UTC_TIMESTAMP())");
check($dsState() !== $dsOnce, 'demo seed: (the added lap is there)');
check($dsRun()['code'] === 0 && $dsState() === $dsOnce, 'demo seed: a second run leaves exactly what the first did');
$dsSim = $dsRun(['--race', '2', '--at', '45', '--start-ms', (string) ((time() + 20) * 1000)]);
$dsLaps = fn (string $plan) => (int) $dsDb->query("SELECT COUNT(*) FROM strategy_laps WHERE plan_id = '{$plan}'")->fetchColumn();
check($dsSim['code'] === 0 && $dsLaps('01a229e5-92f3-795d-a429-787bf4bc880d') === 45 + 2 && $dsLaps('01a229e5-92f2-7227-934e-8a35ba6b3c5e') === 167,
	'demo seed: a sim cuts its race back to the lap (its two pace rows kept), the other race whole');
check($dsRun()['code'] === 0 && $dsState() === $dsOnce, 'demo seed: seeding again after a sim gives the finished demo back');
$dsDb->exec("INSERT INTO teams (id, name, timezone, distance_unit, created_at, updated_at) VALUES ('01a20000-0000-7000-8000-0000000000bb', 'Real team', 'UTC', 'mi', UTC_TIMESTAMP(), UTC_TIMESTAMP())");
// A migration still pending on that database stays pending: the seed refuses before migrating.
$dsLastMigration = $dsDb->query('SELECT MAX(version) FROM schema_migrations')->fetchColumn();
$dsDb->exec('DELETE FROM schema_migrations WHERE version = ' . $dsDb->quote((string) $dsLastMigration));
$dsOther = $dsRun();
check($dsDb->query('SELECT COUNT(*) FROM schema_migrations WHERE version = ' . $dsDb->quote((string) $dsLastMigration))->fetchColumn() == 0,
	'demo seed: on a database that is not the demo\'s, runs no migration');
check($dsOther['code'] !== 0 && str_contains($dsOther['err'], 'other team') && $dsState()['teams'] !== null && str_contains((string) $dsState()['teams'], '01a20000-0000-7000-8000-0000000000bb') && $dsState()['strategy_laps'] === 167 + 121,
	'demo seed: refuses a database that holds another team, and changes nothing');

// ── Dashboard: phase and what it shows ──────────────────────────────────────

use RaceWorks\Dashboard;

$dbEv = ['start_date' => '2031-05-09', 'end_date' => '2031-05-11'];
$dbRace = fn (string $start, ?string $retired = null, string $mode = 'race') => ['mode' => $mode, 'race_start_at' => $start, 'race_length_ms' => 3600000, 'retired_at' => $retired];
check(Dashboard::phase($dbEv, '2031-05-08', [], '2031-05-08 12:00:00') === 'planning', 'dashboard: before the event is planning');
check(Dashboard::phase($dbEv, '2031-05-12', [], '2031-05-12 12:00:00') === 'post', 'dashboard: after the event is post-race');
check(Dashboard::phase($dbEv, '2031-05-10', [], '2031-05-10 12:00:00') === 'track', 'dashboard: during the event with no run sheets is race day');
check(Dashboard::phase($dbEv, '2031-05-10', [$dbRace('2031-05-10 14:00:00')], '2031-05-10 14:30:00') === 'track', 'dashboard: race day while the race is running');
check(Dashboard::phase($dbEv, '2031-05-10', [$dbRace('2031-05-10 14:00:00')], '2031-05-10 15:00:00') === 'post', 'dashboard: post-race once the race clock has run out');
check(Dashboard::phase($dbEv, '2031-05-10', [$dbRace('2031-05-10 14:00:00', '2031-05-10 14:20:00')], '2031-05-10 14:21:00') === 'post', 'dashboard: post-race once the car is marked retired');
check(Dashboard::phase($dbEv, '2031-05-10', [$dbRace('2031-05-10 09:00:00', null, 'practice')], '2031-05-10 15:00:00') === 'track', 'dashboard: a finished practice sheet doesn\'t end race day');
check(Dashboard::phase($dbEv, '2031-05-10', [$dbRace('2031-05-10 10:00:00'), $dbRace('2031-05-11 10:00:00')], '2031-05-10 15:00:00') === 'track', 'dashboard: with two races, race day lasts until the last one is over');

Auth::reset();
Auth::useTeamForDisplay(db()->one('SELECT * FROM teams WHERE id = :id', ['id' => $teamA]));
$dbPerson = $a->insert('people', ['first_name' => 'Dash', 'is_crew' => 1]);
(new ReflectionProperty(Auth::class, 'membership'))->setValue(null, ['role' => 'crew', 'person_id' => $dbPerson]);
$dbE = $a->insert('events', ['name' => 'Dash weekend', 'start_date' => '2031-05-09', 'end_date' => '2031-05-11']);
$a->insert('event_assignments', ['event_id' => $dbE, 'person_id' => $dbPerson, 'position' => 'Mechanic', 'pit_duty' => 'Fuel']);
$dbCk = $a->insert('checklists', ['title' => 'Car prep', 'event_id' => $dbE, 'used_when' => 'track']);
$a->insert('checklist_items', ['checklist_id' => $dbCk, 'label' => 'Torque wheels', 'status' => 'ok', 'sort_order' => 0], false);
$a->insert('checklist_items', ['checklist_id' => $dbCk, 'label' => 'Fuel', 'sort_order' => 1], false);
$a->insert('checklists', ['title' => 'Unlabelled', 'event_id' => $dbE]);
$dbTpl = $a->insert('checklists', ['title' => 'Race morning', 'is_template' => 1, 'used_when' => 'track']);
$dbPlan = $a->insert('job_lists', ['title' => 'Book hotel', 'event_id' => $dbE, 'used_when' => 'planning']);
$dbPost = $a->insert('job_lists', ['title' => 'Unload', 'event_id' => $dbE, 'used_when' => 'post']);
$dbJob = $a->insert('jobs', ['list_id' => $dbPost, 'title' => 'Wash the car', 'assignee_person_id' => $dbPerson]);

$g = Dashboard::gather('2031-05-10', '2031-05-10 15:00:00');
check($g['focus']['id'] === $dbE && $g['phase'] === 'track', 'dashboard: an event underway is in focus on race day');
check(array_column($g['lists'], 'title') === ['Car prep'] && $g['lists'][0]['done'] === 1 && $g['lists'][0]['total'] === 2,
	'dashboard: race day shows only lists marked for the track, with progress');
check(array_column($g['templates'], 'title') === ['Race morning'], 'dashboard: race-day templates are offered to start');
check($g['me']['position'] === 'Mechanic' && $g['me']['pit_duty'] === 'Fuel', 'dashboard: shows your place on the roster');
check(array_column($g['myJobs'], 'title') === ['Wash the car'], 'dashboard: my jobs are the open ones assigned to me');

$g = Dashboard::gather('2031-05-01', '2031-05-01 15:00:00');
check($g['focus']['id'] === $dbE && $g['phase'] === 'planning' && array_column($g['lists'], 'title') === ['Book hotel'] && isset($g['openItems']),
	'dashboard: before the event, planning lists and open items');

$a->insert('strategy_plans', ['event_id' => $dbE, 'name' => 'Race', 'mode' => 'race', 'race_start_at' => '2031-05-10 13:00:00', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
$g = Dashboard::gather('2031-05-10', '2031-05-10 15:00:00');
check($g['phase'] === 'post' && array_column($g['lists'], 'title') === ['Unload'] && $g['notesOpen'] === 0,
	'dashboard: once the last race is over, the post-race lists');
$g = Dashboard::gather('2031-05-10', '2031-05-10 13:30:00');
check($g['phase'] === 'track' && count($g['plans']) === 1 && $g['plans'][0]['state'] === 'Running', 'dashboard: today\'s run sheet shows as running');

$g = Dashboard::gather('2031-05-20', '2031-05-20 15:00:00');
check($g['focus']['id'] === $dbE && $g['phase'] === 'post', 'dashboard: an ended event stays in focus while its post-race list is unfinished');
$a->update('jobs', $dbJob, ['status' => 'done']);
$g = Dashboard::gather('2031-05-20', '2031-05-20 15:00:00');
check(($g['focus']['id'] ?? null) !== $dbE && $g['myJobs'] === [], 'dashboard: ...and lets go once it is done');
$g = Dashboard::gather('2031-05-13', '2031-05-13 15:00:00');
check($g['focus']['id'] === $dbE && $g['phase'] === 'post', 'dashboard: an event that ended in the last few days is in focus for the debrief');
// Where each Data Bridge install runs: the report's host block, the address and key RaceWorks saw.
$bhOwner = $tsUser('owner', 'bh-owner@example.com');
$bhPost = function (array $body, string $addr) use ($rawKeyA) {
	Auth::reset();
	$_SERVER['HTTP_COOKIE'] = '';
	$req = new Request('POST', '/api/bridge/status', [], [], ['HTTP_ACCEPT' => 'application/json', 'CONTENT_TYPE' => 'application/json',
		'HTTP_X_PODIUM_TAP_KEY' => $rawKeyA, 'REMOTE_ADDR' => $addr]);
	(new ReflectionProperty($req, 'rawBody'))->setValue($req, json_encode($body));
	return \RaceWorks\Core\App::handle($req);
};
$bhPage = function () use ($bhOwner) {
	Auth::reset();
	$_SERVER['HTTP_COOKIE'] = 'rw_session=' . $bhOwner;
	return \RaceWorks\Core\App::handle(new Request('GET', '/settings/telemetry', [], [], ['HTTP_ACCEPT' => 'text/html']))->body;
};
$bhNow = time() * 1000;
$bhBase = ['v' => 1, 'version' => '0.3.0', 'sent_utc' => $bhNow, 'podium' => ['state' => 'ok', 'cookie_saved_utc' => $bhNow - 3600000], 'cars' => [], 'race_monitor' => []];
$bhPost($bhBase + ['bridge_id' => 'bh-new', 'host' => ['name' => 'zeus-pit', 'hostname' => 'zeus-box', 'ips' => ['192.168.7.42'], 'os' => 'Linux-6.8-test',
	'container' => true, 'started_utc' => $bhNow - 7200000]], '203.0.113.9');
$bhPost($bhBase + ['bridge_id' => 'bh-old', 'version' => '0.1.0'], '198.51.100.4');
$bhRow = $a->one("SELECT remote_addr, telemetry_key_id FROM bridge_reports WHERE team_id = :team_id AND bridge_id = 'bh-new'");
check($bhRow['remote_addr'] === '203.0.113.9' && $bhRow['telemetry_key_id'] === $keyIdA, 'bridge host: the report records the address and the key it came with');
$bhHtml = $bhPage();
check(str_contains($bhHtml, 'zeus-pit') && str_contains($bhHtml, '192.168.7.42') && str_contains($bhHtml, '203.0.113.9') && str_contains($bhHtml, 'Linux-6.8-test') && str_contains($bhHtml, 'Pit laptop'), 'bridge host: the page shows the install\'s name, LAN and public address, OS and key name');
check(str_contains($bhHtml, 'host not reported') && str_contains($bhHtml, '198.51.100.4') && str_contains($bhHtml, 'bh-old'), 'bridge host: an older bridge with no host block still renders, with its public address');

// Picking one install: it gets the work, the rest stand by, and a silent pick falls back to automatic.
$pkFeed = fn (string $id) => ['v' => 1, 'bridge_id' => $id, 'version' => '0.3.0', 'sent_utc' => $bhNow, 'podium' => ['state' => 'ok'], 'cars' => [],
	'race_monitor' => [['race' => '4242', 'state' => 'live', 'last_line_utc' => (int) floor(microtime(true) * 1000)]],
	'host' => ['name' => 'host-' . $id]];
$pkA = 'pk-a';
$pkB = 'pk-b';
(new Bridge($a))->report($pkFeed($pkA));
(new Bridge($a))->report($pkFeed($pkB));
$pkCars = fn (string $id) => count((new Bridge($a))->follow(null, $id)['cars']);
$pkWriter = fn () => \RaceWorks\TimingWriter::liveBridge($a, ['event_id' => $bgEvent]);
check($pkCars($pkA) > 0 && $pkCars($pkB) > 0 && Bridge::active($a)['bridge_id'] === null, 'picker: automatic, every install gets the work');
$pkCall = function (string $session, string $id) {
	Auth::reset();
	$_SERVER['HTTP_COOKIE'] = 'rw_session=' . $session;
	$server = ['HTTP_ACCEPT' => 'text/html', 'HTTP_X_CSRF_TOKEN' => hash_hmac('sha256', 'csrf|' . hash('sha256', $session), app_key())];
	try {
		return \RaceWorks\Core\App::handle(new Request('POST', '/settings/telemetry/bridge', [], ['bridge_id' => $id, '_csrf' => $server['HTTP_X_CSRF_TOKEN']], $server))->status;
	} catch (\RaceWorks\Core\HttpException $e) {
		return $e->status;
	}
};
$pkViewer = $tsUser('viewer', 'pk-viewer@example.com');
check($pkCall($pkViewer, $pkB) === 403 && Bridge::active($a)['picked'] === null, 'picker: a viewer cannot pick');
$pkCall($bhOwner, $pkB);
check(Bridge::active($a)['picked'] === $pkB, 'picker: a manager picks an install');
$pkFollowA = (new Bridge($a))->follow(null, $pkA);
check($pkFollowA['standby'] === true && $pkFollowA['cars'] === [] && $pkFollowA['events'] === [] && $pkFollowA['podium_cookie'] === null && $pkCars($pkB) > 0, 'picker: the standby install follows nothing, the picked one everything');
check($pkWriter() === $pkB, 'picker: official timing comes from the picked install');
$bhPicked = $bhPage();
check(str_contains($bhPicked, 'tap-role-active') && str_contains($bhPicked, 'tap-role-standby'), 'picker: the page shows one install Active and the other Standby');
$a->execute("UPDATE bridge_reports SET reported_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL " . (Bridge::SILENT_S + 60) . " SECOND) WHERE team_id = :team_id AND bridge_id = :b", ['b' => $pkB]);
check($pkCars($pkA) > 0 && Bridge::active($a)['bridge_id'] === null && $pkWriter() === $pkA, 'picker: a silent pick falls back to automatic, and the other install works again');
check(str_contains($bhPage(), 'host-pk-b silent 3 min, using automatic'), 'picker: the page says the pick is silent');
$pkCall($bhOwner, '');
check(Bridge::active($a)['picked'] === null, 'picker: Automatic clears the pick');

Auth::reset();
Auth::useTeamForDisplay(db()->one('SELECT * FROM teams WHERE id = :id', ['id' => $teamA]));

// ── RaceWorks admin: teams above the teams (migration 059) ───────────────────

$saCols = array_column(db()->all("SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'"), 'c');
check(in_array('is_site_admin', $saCols, true), 'site admin: migration 059 adds users.is_site_admin');

$saUser = function (string $email, ?string $teamId, string $role = 'owner', int $admin = 0): array {
	$uid = Uuid::v7();
	$now = gmdate('Y-m-d H:i:s');
	db()->insert('users', ['id' => $uid, 'email' => $email, 'name' => $email, 'password_hash' => 'kept-hash', 'is_site_admin' => $admin, 'created_at' => $now, 'updated_at' => $now]);
	if ($teamId !== null) {
		db()->insert('team_members', ['id' => Uuid::v7(), 'team_id' => $teamId, 'user_id' => $uid, 'role' => $role, 'created_at' => $now, 'updated_at' => $now]);
	}
	$raw = bin2hex(random_bytes(32));
	db()->insert('user_sessions', ['id' => Uuid::v7(), 'user_id' => $uid, 'team_id' => $teamId, 'token_hash' => hash('sha256', $raw), 'ip_address' => '127.0.0.1', 'user_agent' => 't',
		'created_at' => $now, 'last_seen_at' => $now, 'expires_at' => gmdate('Y-m-d H:i:s', time() + 3600)]);
	return [$uid, $raw];
};

// The backfill: the owners of the oldest team, and nobody else.
[$saOwnerA] = $saUser('sa-owner-a@example.com', $teamA);
[$saOwnerB] = $saUser('sa-owner-b@example.com', $teamB);
[$saCrewA] = $saUser('sa-crew-a@example.com', $teamA, 'crew');
db()->run('UPDATE users SET is_site_admin = 0');
$saSql = file_get_contents(RW_ROOT . '/migrations/059_site_admin.sql');
db()->run(substr($saSql, strpos($saSql, 'UPDATE users')));
$saFlag = fn (string $uid) => (int) db()->value('SELECT is_site_admin FROM users WHERE id = :id', ['id' => $uid]);
check($saFlag($saOwnerA) === 1 && $saFlag($saOwnerB) === 0 && $saFlag($saCrewA) === 0, 'site admin: migration 059 flags the first team\'s owners only');
db()->run('UPDATE users SET is_site_admin = 0');

// One request through the whole app, signed in as $raw: the status, or the HttpException's.
$saCall = function (string $method, string $path, string $raw, array $post = []): array {
	Auth::reset();
	$_SERVER['HTTP_COOKIE'] = 'rw_session=' . $raw;
	if ($method === 'POST') {
		$post['_csrf'] = hash_hmac('sha256', 'csrf|' . hash('sha256', $raw), app_key());
	}
	try {
		$resp = \RaceWorks\Core\App::handle(new Request($method, $path, [], $post, []));
		return [$resp->status, $resp->body];
	} catch (HttpException $e) {
		return [$e->status, ''];
	}
};
[$saAdmin, $saAdminRaw] = $saUser('sa-admin@example.com', null, 'owner', 1);   // a RaceWorks admin on no team
[, $saOwnerRaw] = $saUser('sa-plain-owner@example.com', $teamA);               // a team owner, not an admin

[$st, $body] = $saCall('GET', '/admin', $saAdminRaw);
check($st === 200 && str_contains($body, 'Team A') && str_contains($body, 'Team B'), 'site admin: /admin lists every team, even for an admin on no team');
check($saCall('GET', '/admin', $saOwnerRaw)[0] === 403, 'site admin: a team owner who isn\'t an admin is refused /admin');
check($saCall('GET', '/', $saAdminRaw)[0] === 403, 'site admin: the flag grants nothing inside a team (no team: the No team page)');
check($saCall('GET', '/admin/teams/new', $saAdminRaw)[0] === 200, 'site admin: the new team form opens');

$saTeams = fn () => (int) db()->value('SELECT COUNT(*) FROM teams');
$saBefore = $saTeams();
check($saCall('POST', '/admin/teams/new', $saOwnerRaw, ['team_name' => 'Sneaky', 'timezone' => 'America/New_York', 'distance_unit' => 'mi', 'owner_email' => 'x@example.com', 'owner_name' => 'X'])[0] === 403
	&& $saTeams() === $saBefore, 'site admin: a non-admin can\'t create a team');

// A new owner: a new account with a temporary password, shown once.
[$st, $body] = $saCall('POST', '/admin/teams/new', $saAdminRaw, ['team_name' => 'Gamma Racing', 'short_name' => 'GR', 'timezone' => 'Europe/London', 'distance_unit' => 'km',
	'owner_email' => 'Manager@Gamma.example', 'owner_name' => 'Gina Manager']);
$saGamma = db()->one("SELECT * FROM teams WHERE name = 'Gamma Racing'");
$saGina = db()->one("SELECT * FROM users WHERE email = 'manager@gamma.example'");
check($st === 200 && $saGamma !== null && $saGamma['short_name'] === 'GR' && $saGamma['timezone'] === 'Europe/London' && $saGamma['distance_unit'] === 'km', 'site admin: the team is made with its settings');
check($saGina !== null && (int) $saGina['force_password_change'] === 1 && (int) $saGina['is_site_admin'] === 0, 'site admin: a new owner gets a new account, password to change, not an admin');
check(preg_match('/temporary password <code[^>]*>([a-z]+-\d{4}-[a-z]+)</', $body, $saPw) === 1 && password_verify($saPw[1], $saGina['password_hash']), 'site admin: the temporary password shown is the account\'s');
check(db()->value('SELECT role FROM team_members WHERE team_id = :t AND user_id = :u', ['t' => $saGamma['id'], 'u' => $saGina['id']]) === 'owner'
	&& (int) db()->value('SELECT COUNT(*) FROM team_members WHERE team_id = :t', ['t' => $saGamma['id']]) === 1, 'site admin: the owner is the only member (the admin was not added)');
check((int) db()->value('SELECT COUNT(*) FROM part_types WHERE team_id = :t', ['t' => $saGamma['id']]) === 3
	&& (int) db()->value('SELECT COUNT(*) FROM text_blocks WHERE team_id = :t', ['t' => $saGamma['id']]) === 3, 'site admin: the team starts with the standard part types and doc text');
check((int) db()->value("SELECT COUNT(*) FROM audit_log WHERE team_id = :t AND user_id = :u AND action = 'create'", ['t' => $saGamma['id'], 'u' => $saAdmin]) === 2, 'site admin: the new team\'s change log records the team and its owner, by the admin');

// An existing account: used as it is, and the admin joins when asked.
$saMade = AdminController::create(['team_name' => 'Delta', 'short_name' => '', 'timezone' => 'America/New_York', 'distance_unit' => 'mi',
	'owner_email' => 'sa-owner-b@example.com', 'owner_name' => '', 'add_me' => '1'], $saAdmin);
check(is_array($saMade) && $saMade['password'] === null && db()->value('SELECT password_hash FROM users WHERE id = :id', ['id' => $saOwnerB]) === 'kept-hash', 'site admin: an existing owner keeps their password');
$saRoles = array_column(db()->all('SELECT user_id, role FROM team_members WHERE team_id = :t', ['t' => $saMade['team_id']]), 'role', 'user_id');
check($saRoles === [$saOwnerB => 'owner', $saAdmin => 'admin'] || ($saRoles[$saOwnerB] ?? '') === 'owner' && ($saRoles[$saAdmin] ?? '') === 'admin' && count($saRoles) === 2, 'site admin: "add me" makes the admin an Admin of the team');
$saMine = AdminController::create(['team_name' => 'Epsilon', 'short_name' => '', 'timezone' => 'America/New_York', 'distance_unit' => 'mi',
	'owner_email' => 'sa-admin@example.com', 'owner_name' => '', 'add_me' => '1'], $saAdmin);
check(is_array($saMine) && db()->all('SELECT role FROM team_members WHERE team_id = :t', ['t' => $saMine['team_id']]) === [['role' => 'owner']], 'site admin: an admin who owns the new team is in it once, as owner');

// Refusals: nothing is made.
$saBefore = $saTeams();
check(is_string(AdminController::create(['team_name' => 'gamma racing', 'short_name' => '', 'timezone' => 'America/New_York', 'distance_unit' => 'mi', 'owner_email' => 'new@example.com', 'owner_name' => 'N', 'add_me' => ''], $saAdmin))
	&& $saTeams() === $saBefore, 'site admin: a name already in use (any case) is refused');
check(is_string(AdminController::create(['team_name' => 'Zeta', 'short_name' => '', 'timezone' => 'America/New_York', 'distance_unit' => 'mi', 'owner_email' => 'nobody@example.com', 'owner_name' => '', 'add_me' => ''], $saAdmin))
	&& $saTeams() === $saBefore && db()->value("SELECT id FROM users WHERE email = 'nobody@example.com'") === null, 'site admin: a new owner needs a name; nothing is made without one');
$saBad = AdminController::validate(['team_name' => '', 'short_name' => str_repeat('x', 21), 'timezone' => 'Mars/Base', 'distance_unit' => 'furlongs', 'owner_email' => 'not-an-email', 'owner_name' => '']);
check(array_keys($saBad) === ['team_name', 'short_name', 'timezone', 'distance_unit', 'owner_email'], 'site admin: the form checks every field (' . implode(', ', array_keys($saBad)) . ')');

// First-run setup makes its account a RaceWorks admin (SetupController::install sets the flag).
check(str_contains(file_get_contents(RW_ROOT . '/src/Controllers/SetupController.php'), "'is_site_admin' => 1"), 'site admin: the account made at first-run setup is a RaceWorks admin');
Auth::reset();
Auth::useTeamForDisplay(db()->one('SELECT * FROM teams WHERE id = :id', ['id' => $teamA]));
unset($_SERVER['HTTP_COOKIE']);

// ── A car's session checklists on its Garage page ────────────────────────────
$ckCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Checklist car', 'base_km' => 0]);
$ckOther = $a->insert('assets', ['kind' => 'car', 'nickname' => 'Other car', 'base_km' => 0]);
$ckEv = $a->insert('events', ['name' => 'Checklist weekend', 'start_date' => '2026-10-03', 'end_date' => '2026-10-04']);
$ckEntry = $a->insert('event_entries', ['event_id' => $ckEv, 'asset_id' => $ckCar]);
$ckOtherEntry = $a->insert('event_entries', ['event_id' => $ckEv, 'asset_id' => $ckOther]);
$ckPlan = $a->insert('strategy_plans', ['event_id' => $ckEv, 'entry_id' => $ckEntry, 'name' => 'Q1', 'mode' => 'qualifying', 'race_length_ms' => 1800000, 'tank_capacity_l' => 80, 'fuel_per_lap_l' => 3, 'target_lap_ms' => 120000]);
// A checklist with $answered of $total items answered ('ok', or 'not_ok' for the first when $bad), created at $at.
$ckMake = function (string $title, ?string $entry, int $total, int $answered, string $at, bool $bad = false, ?string $archived = null, int $template = 0) use ($a, $ckEv, $ckPlan): string {
	$id = $a->insert('checklists', ['title' => $title, 'is_template' => $template, 'event_id' => $ckEv, 'entry_id' => $entry, 'plan_id' => $entry ? $ckPlan : null, 'archived_at' => $archived]);
	db()->run('UPDATE checklists SET created_at = :at WHERE id = :id', ['at' => $at, 'id' => $id]);
	for ($i = 0; $i < $total; $i++) {
		$a->insert('checklist_items', ['checklist_id' => $id, 'label' => 'Item ' . $i, 'sort_order' => $i,
			'status' => $i < $answered ? ($bad && $i === 0 ? 'not_ok' : 'ok') : null, 'checked_at' => $i < $answered ? gmdate('Y-m-d H:i:s', strtotime($at) + 60 * ($i + 1)) : null]);
	}
	return $id;
};
$ckStarted = $ckMake('Pre-session', $ckEntry, 4, 1, '2026-10-03 13:00:00');
$ckFresh = $ckMake('Pre-race', $ckEntry, 3, 0, '2026-10-04 08:00:00');
$ckFinishedOld = $ckMake('Post-session Q', $ckEntry, 2, 2, '2026-10-03 09:00:00', true);
$ckFinishedNew = $ckMake('Post-session R', $ckEntry, 2, 2, '2026-10-04 16:00:00', false, '2026-10-04 18:00:00');   // archived once done: still listed
$ckGivenUp = $ckMake('Abandoned', $ckEntry, 2, 1, '2026-10-03 10:00:00', false, '2026-10-03 11:00:00');
$ckMake('Other car list', $ckOtherEntry, 2, 2, '2026-10-03 12:00:00');
$ckMake('No car', null, 2, 2, '2026-10-03 12:00:00');
$ckMake('A template', $ckEntry, 2, 0, '2026-10-01 12:00:00', false, null, 1);

$ckGot = \RaceWorks\Controllers\ChecklistsController::forAsset($ckCar);
check(array_column($ckGot['open'], 'id') === [$ckFresh, $ckStarted], 'car checklists: under way, newest first (not yet started included)');
check(array_column($ckGot['done'], 'id') === [$ckFinishedNew, $ckFinishedOld], 'car checklists: finished ones, newest finished first, archived or not');
check(!in_array($ckGivenUp, array_merge(array_column($ckGot['open'], 'id'), array_column($ckGot['done'], 'id')), true), 'car checklists: one archived unfinished was given up, not listed');
check((int) $ckGot['done'][1]['not_ok'] === 1 && $ckGot['open'][1]['event_name'] === 'Checklist weekend' && $ckGot['open'][1]['plan_name'] === 'Q1', 'car checklists: not OK count and the session they were for');
check(count(\RaceWorks\Controllers\ChecklistsController::forAsset($ckCar, 1)['done']) === 1, 'car checklists: the finished list is capped');
check(\RaceWorks\Controllers\ChecklistsController::forAsset($ckOther)['done'][0]['title'] === 'Other car list', 'car checklists: each car only its own');

// The page itself, for a team member.
[, $ckRaw] = $saUser('ck-viewer@example.com', $teamA, 'viewer');
[$st, $body] = $saCall('GET', '/garage/' . $ckCar, $ckRaw);
check($st === 200 && str_contains($body, '>Checklists</h2>') && str_contains($body, 'Pre-session') && str_contains($body, '1/4 done')
	&& str_contains($body, '>Completed</h3>') && str_contains($body, 'Post-session R') && !str_contains($body, 'Abandoned') && !str_contains($body, 'Other car list'), 'car page: shows the car\'s checklists under way and completed');
check(str_contains($body, 'class="user-menu"') && str_contains($body, '>Sign out</button>') && !str_contains($body, 'RaceWorks admin</a>'), 'top bar: the name menu holds Sign out, and Admin only for RaceWorks admins');
[, $body] = $saCall('GET', '/admin', $saAdminRaw);
check(str_contains($body, 'RaceWorks admin</a>'), 'top bar: a RaceWorks admin finds Admin in the name menu');
Auth::reset();
Auth::useTeamForDisplay(db()->one('SELECT * FROM teams WHERE id = :id', ['id' => $teamA]));
unset($_SERVER['HTTP_COOKIE']);

echo "{$passed} passed, {$failed} failed\n";
exit($failed > 0 ? 1 : 0);
