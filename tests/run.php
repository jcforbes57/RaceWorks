<?php
/**
 * tests/run.php — integration tests against a real MySQL/MariaDB database.
 *
 *     php tests/run.php
 *
 * Like ShopWorks' tests, it creates a scratch database, runs every migration
 * into it, exercises the code, then drops it. It never touches the app's own
 * database. Connection details come from RW_TEST_DB_HOST / RW_TEST_DB_USER /
 * RW_TEST_DB_PASS (defaults: 127.0.0.1, root, no password). Without a
 * database it prints SKIP and exits 0.
 *
 * What it guards, most important first:
 *   - one team can never read or attach another team's records
 *   - part mileage is derived correctly from installs x sessions
 *   - private data is encrypted and tamper-evident
 *   - time zone, unit and duration conversions round-trip
 */

declare(strict_types=1);

require __DIR__ . '/../src/bootstrap.php';

use RaceWorks\Controllers\ImportController;
use RaceWorks\Controllers\SetupController;
use RaceWorks\Core\Auth;
use RaceWorks\Core\Config;
use RaceWorks\Core\Crypto;
use RaceWorks\Core\Db;
use RaceWorks\Core\Form;
use RaceWorks\Core\Migrator;
use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;
use RaceWorks\Core\Uuid;
use RaceWorks\Garage;

$host = getenv('RW_TEST_DB_HOST') ?: '127.0.0.1';
$user = getenv('RW_TEST_DB_USER') ?: 'root';
$pass = getenv('RW_TEST_DB_PASS') ?: '';
$name = 'rw_test_' . getmypid();

try {
	$server = new PDO("mysql:host={$host}", $user, $pass, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
	$server->exec("CREATE DATABASE `{$name}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
} catch (PDOException $e) {
	echo "SKIP: no test database reachable ({$host} as {$user}): {$e->getMessage()}\n";
	exit(0);
}
register_shutdown_function(fn () => $server->exec("DROP DATABASE IF EXISTS `{$name}`"));

Config::set([
	'db' => ['host' => $host, 'port' => 3306, 'name' => $name, 'user' => $user, 'pass' => $pass],
	'app_key' => str_repeat('ab', 32),
	'base_path' => '',
]);

$passed = 0;
$failed = 0;
function check(bool $ok, string $label): void {
	global $passed, $failed;
	if ($ok) {
		$passed++;
	} else {
		$failed++;
		echo "FAIL: {$label}\n";
	}
}
function throws(callable $fn): bool {
	try {
		$fn();
	} catch (Throwable) {
		return true;
	}
	return false;
}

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
check($u[$t1]['sessions'] === 1, 'the logged session is not counted again through the installation');

// Bulk naming: "18-R08-{S}{P}" in sets of four gives 18-R08-11..14, 21..24.
[$names, $groups] = \RaceWorks\Controllers\GarageController::fromPattern('18-R08-{S}{P}', 2, 1, true, ['FL', 'FR', 'RL', 'RR']);
check($names === ['18-R08-11', '18-R08-12', '18-R08-13', '18-R08-14', '18-R08-21', '18-R08-22', '18-R08-23', '18-R08-24'], 'tire names from a set/position pattern');
check($groups['18-R08-23'] === [2, 2], 'each name knows its set and position');
[$names] = \RaceWorks\Controllers\GarageController::fromPattern('P-{NNN}', 3, 9, false, ['FL']);
check($names === ['P-009', 'P-010', 'P-011'], 'running numbers pad to the number of Ns');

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

// ── Encryption ───────────────────────────────────────────────────────────────
$secret = Crypto::encrypt('TT1274B76');
check(str_starts_with((string) $secret, 'v1:') && !str_contains((string) $secret, 'TT1274'), 'encrypted value hides the plain text');
check(Crypto::decrypt($secret) === 'TT1274B76', 'decrypts back to the original');
$tampered = substr((string) $secret, 0, -2) . (substr((string) $secret, -2) === 'AA' ? 'BB' : 'AA');
check(Crypto::decrypt($tampered) === null, 'a tampered value fails to decrypt instead of returning garbage');
check(Crypto::mask('TT1274B76') === '••••B76', 'masking shows only the tail');

// ── Time, units, durations ───────────────────────────────────────────────────
check(Time::toUtc('2026-12-05T10:00', 'America/Chicago') === '2026-12-05 16:00:00', 'track local time → UTC (CST)');
check(Time::toUtc('2026-07-05T10:00', 'America/Chicago') === '2026-07-05 15:00:00', 'track local time → UTC (CDT)');
check(Time::inputValue('2026-12-05 16:00:00', 'America/Chicago') === '2026-12-05T10:00', 'UTC → form value in track time');
check(Time::parseDuration('1:35.5') === 95500 && Time::parseDuration('2:00:00') === 7200000, 'durations parse');
check(Time::duration(95500) === '1:35.500' && Time::duration(7200000, true, 0) === '2:00:00', 'durations format');
check(abs(Units::toKm(2.279, 'mi') - 3.66766) < 0.0001, 'miles → km');
check(abs(Units::mmTo(Units::toMm(10.0, '32nds'), '32nds') - 10.0) < 1e-9, 'tread 32nds round-trip');
check(Uuid::valid(Uuid::v7()) && Uuid::v7() !== Uuid::v7(), 'UUIDv7 ids are valid and unique');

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

echo "{$passed} passed, {$failed} failed\n";
exit($failed > 0 ? 1 : 0);
