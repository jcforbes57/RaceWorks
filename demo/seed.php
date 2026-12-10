<?php
/**
 * Seeds the demo's database: the demo team, its two logins, COTA, the car, the drivers and the two run sheets
 * (demo/data/sheet-race*.json, the team's real sheets) with their tire sets. Run by bin/demo with RW_CONFIG
 * naming the demo's own config:
 *   php demo/seed.php                                   both sheets as they finished
 *   php demo/seed.php --race 2 --at 45 --start-ms E     that race cut back to lap 45, its clocks moved so the lap
 *                                                       crosses at wall time E (ms), live timing and telemetry filling on
 * Idempotent: the demo team's rows are deleted and written again with the same ids. It refuses unless the config has
 * demo.enabled, and refuses a database that holds any other team.
 */
declare(strict_types=1);

require __DIR__ . '/../src/bootstrap.php';

use RaceWorks\Controllers\SetupController;
use RaceWorks\Core\Migrator;
use RaceWorks\Core\Scope;



/** A fixed UUID for one of the demo's own rows, so a reseed writes the same ids. */
function demo_id(string $what): string {
	$h = substr(hash('sha256', 'rw-demo|' . $what), 0, 32);
	return sprintf('%s-%s-7%s-8%s-%s', substr($h, 0, 8), substr($h, 8, 4), substr($h, 13, 3), substr($h, 17, 3), substr($h, 20, 12));
}

function demo_fail(string $why): never {
	fwrite(STDERR, 'demo seed: ' . $why . PHP_EOL);
	exit(1);
}

$opt = getopt('', ['race:', 'at:', 'start-ms:']);
$simRace = (int) ($opt['race'] ?? 0);
$simLap = (int) ($opt['at'] ?? 0);
$simStart = (int) ($opt['start-ms'] ?? 0);
$sim = $simRace > 0;
if ($sim && ($simLap < 1 || $simStart < 1)) {
	demo_fail('--race needs --at LAP and --start-ms MS');
}
if (config('demo.enabled', false) !== true) {
	demo_fail("config 'demo.enabled' is not true; the seed writes only to a demo's own database (bin/demo sets it).");
}

// The database: created when missing, then migrated.
$name = (string) config('db.name', '');
if (!preg_match('/^[A-Za-z0-9_]+$/', $name)) {
	demo_fail('db.name must be a plain name');
}
$server = new PDO('mysql:host=' . config('db.host', 'localhost') . ';port=' . (int) config('db.port', 3306), (string) config('db.user', ''), (string) config('db.pass', ''), [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$server->exec("CREATE DATABASE IF NOT EXISTS `$name` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
// Checked before anything is written, migrations included: a database with any other team is not the demo's.
$team = demo_id('team');
$hasTeams = (int) db()->value("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'teams'") > 0;
$others = $hasTeams ? (int) db()->value('SELECT COUNT(*) FROM teams WHERE id <> :id', ['id' => $team]) : 0;
if ($others > 0) {
	demo_fail("database '$name' holds $others other team(s); the demo seeds only an empty database or its own.");
}
(new Migrator(db(), RW_ROOT . '/migrations'))->migrate();

// Clear the demo's earlier rows: every table's rows of the demo team, its logins, and the shared caches.
$emails = ['demo@demo.local', 'shots@demo.local'];
$tables = db()->column("SELECT table_name FROM information_schema.columns WHERE table_schema = DATABASE() AND column_name = 'team_id'");
db()->run('SET FOREIGN_KEY_CHECKS = 0');
foreach ($tables as $t) {
	db()->run("DELETE FROM `$t` WHERE team_id = :id", ['id' => $team]);
}
db()->run('DELETE FROM part_set_members WHERE set_id NOT IN (SELECT id FROM part_sets)');
db()->run('DELETE FROM users WHERE email IN (' . implode(',', array_fill(0, count($emails), '?')) . ')', $emails);
db()->run('DELETE FROM teams WHERE id = :id', ['id' => $team]);
db()->run('DELETE FROM feed_cache');
db()->run('SET FOREIGN_KEY_CHECKS = 1');

SetupController::createTeam('Demo Team', 'America/Chicago', 'mi', $team);
$s = new Scope(db(), $team, null);
$now = gmdate('Y-m-d H:i:s');
// The demo's login, and a second one for screenshot scripts so their layout changes never touch the first's.
foreach (['demo@demo.local' => 'Demo', 'shots@demo.local' => 'Screenshots'] as $email => $who) {
	$uid = demo_id('user|' . $email);
	db()->insert('users', ['id' => $uid, 'email' => $email, 'name' => $who, 'password_hash' => password_hash('demo-race-979', PASSWORD_DEFAULT), 'created_at' => $now, 'updated_at' => $now]);
	db()->insert('team_members', ['id' => demo_id('member|' . $email), 'team_id' => $team, 'user_id' => $uid, 'role' => 'admin', 'created_at' => $now, 'updated_at' => $now]);
}
$creator = demo_id('user|demo@demo.local');

$races = json_decode((string) file_get_contents(__DIR__ . '/races.json'), true);
$sheets = [];
foreach ($races['races'] as $n => $r) {
	$sheets[(int) $n] = json_decode((string) file_get_contents(__DIR__ . '/data/' . $r['sheet']), true);
}
$track = $s->insert('tracks', ['id' => demo_id('track'), 'name' => 'Circuit of the Americas', 'timezone' => 'America/Chicago'], false);
$series = $s->insert('series', ['id' => demo_id('series'), 'name' => 'World Racing League'], false);
$car = $s->insert('assets', ['id' => demo_id('car'), 'kind' => 'car', 'nickname' => $races['car'], 'default_number' => $races['car'], 'podium_device' => 'demo-979',
	'podium_fuel_used_channel' => 'calc_fuel_used_l', 'podium_fuel_used_unit' => 'L'], false);
// The telemetry replay's key (demo/run.js sends it); only its hash is stored.
$s->insert('telemetry_keys', ['id' => demo_id('telemetry-key'), 'name' => 'Demo telemetry replay', 'key_hash' => \RaceWorks\Telemetry\Keys::keyHash('rwt_demo979key')], false);
$ev = $s->insert('events', ['id' => demo_id('event'), 'name' => 'WRL @ COTA 2026', 'series_id' => $series,
	'start_date' => $sim ? gmdate('Y-m-d') : '2026-12-05', 'end_date' => $sim ? gmdate('Y-m-d', time() + 86400) : '2026-12-06',
	'track_id' => $track, 'fueling' => 'jugs', 'fuel_density_kg_l' => 0.74173, 'redmist_event' => $races['event']], false);
$en = $s->insert('event_entries', ['id' => demo_id('entry'), 'event_id' => $ev, 'asset_id' => $car, 'race_number' => $races['car']], false);
foreach (array_values($sheets[1]['drivers']) as $i => $d) {
	[$first, $last] = array_pad(explode(' ', $d['full'], 2), 2, null);
	$s->insert('people', ['id' => $d['id'], 'first_name' => $first, 'last_name' => $last, 'is_driver' => 1], false);
	$s->insert('event_assignments', ['id' => $d['rates_key'], 'event_id' => $ev, 'person_id' => $d['id'], 'entry_id' => $en, 'is_driver' => 1, 'sort_order' => $i], false);
}

// The garage's tire sets, from both sheets' tire inventory. A set fitted on the Race 1 sheet was a Yokohama, on Race 2 a
// Bridgestone; any other set, and every model, stays blank (unknown).
$tireType = $s->value("SELECT id FROM part_types WHERE team_id = :team_id AND category = 'tire' ORDER BY sort_order LIMIT 1");
$brandOfSet = [];
foreach ([1 => 'Yokohama', 2 => 'Bridgestone'] as $n => $brand) {
	$b = $sheets[$n];
	$used = isset($b['plan']['start_tires']['set_id']) ? [$b['plan']['start_tires']['set_id']] : [];
	foreach ($b['laps'] as $l) {
		$sd = is_string($l['stop_data'] ?? null) ? json_decode($l['stop_data'], true) : ($l['stop_data'] ?? null);
		foreach (is_array($sd) ? (isset($sd['tire_set_id']) ? [$sd] : $sd) : [] as $x) {
			if (!empty($x['tire_set_id'])) { $used[] = $x['tire_set_id']; }
		}
	}
	foreach ($used as $id) { $brandOfSet[$id] = $brand; }
}
$setOfTire = [];
foreach ($sheets as $b) { foreach ($b['tires']['sets'] as $set) { foreach ($set['tires'] as $pid) { $setOfTire[$pid] = $set['id']; } } }
$seenTire = $seenSet = [];
foreach ($sheets as $b) {
	foreach ($b['tires']['tires'] as $t) {
		if (isset($seenTire[$t['id']])) { continue; }
		$seenTire[$t['id']] = 1;
		$s->insert('parts', ['id' => $t['id'], 'part_type_id' => $tireType, 'serial' => trim(explode(' (', $t['label'])[0]), 'brand' => $brandOfSet[$setOfTire[$t['id']] ?? ''] ?? null, 'initial_km' => 0], false);
	}
	foreach ($b['tires']['sets'] as $set) {
		if (isset($seenSet[$set['id']])) { continue; }
		$seenSet[$set['id']] = 1;
		$s->insert('part_sets', ['id' => $set['id'], 'part_type_id' => $tireType, 'name' => $set['name']], false);
		foreach ($set['tires'] as $pos => $partId) {
			$s->insert('part_set_members', ['set_id' => $set['id'], 'part_id' => $partId, 'slot' => $pos, 'joined_at' => '2026-12-01 00:00:00'], false);
		}
	}
}

// The run sheets. Each keeps its production id. timing_fill on lets the field windows read the replay; timing_from_at
// far ahead keeps it from adding laps to a stored sheet. A sim's race is cut back to the lap and its clocks moved so
// that lap crosses at --start-ms, with live timing and telemetry filling from there.
$cols = fn (string $t) => array_flip(db()->column('SELECT column_name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = :t', ['t' => $t]));
$planCols = $cols('strategy_plans');
$lapCols = $cols('strategy_laps');
$ms = fn (int $ms) => gmdate('Y-m-d H:i:s', intdiv($ms, 1000)) . '.' . sprintf('%03d', $ms % 1000);
$out = ['team' => $team, 'event' => $ev, 'plans' => []];
foreach ($sheets as $n => $b) {
	$p = $b['plan'];
	$row = array_intersect_key($p, $planCols);
	foreach (['start_tires', 'data_columns', 'tire_summary'] as $j) { if (isset($row[$j]) && is_array($row[$j])) { $row[$j] = json_encode($row[$j]); } }
	$row = array_diff_key($row, array_flip(['team_id', 'event_id', 'entry_id', 'session_id', 'revision', 'editor_user_id', 'editor_seen_at', 'created_at', 'updated_at']));
	$row['event_id'] = $ev; $row['entry_id'] = $en; $row['timing_fill'] = 1; $row['telemetry_fill'] = 0; $row['timing_from_at'] = '2030-01-01 00:00:00';
	$laps = $b['laps'];
	$shift = 0;
	if ($sim && $n === $simRace) {
		$rowOff = (int) $races['races'][$n]['rowOffset'];
		$field = json_decode((string) file_get_contents(RW_ROOT . '/tests/fixtures/field-cota-race' . $n . '.json'), true);
		$t0 = null;
		foreach ($field['cars'] as $c) { if ($c['n'] === $races['car']) { foreach ($c['laps'] as $l) { if ($l[0] === $simLap) { $t0 = $l[1]; } } } }
		if ($t0 === null) { demo_fail("car {$races['car']} has no lap $simLap in race $n"); }
		foreach ($laps as $l) { if ((int) $l['seq'] === $simLap + $rowOff) { $shift = $simStart - (int) $l['entered_ms']; } }
		$laps = array_values(array_filter($laps, fn ($l) => (int) $l['seq'] <= $simLap + $rowOff));
		$row['race_start_at'] = gmdate('Y-m-d H:i:s', intdiv($simStart - $t0, 1000));
		$row['timing_from_at'] = $ms($simStart - 30000);
		$row['timing_seq_base'] = $simLap + $rowOff;
		$row['telemetry_fill'] = 1;
		$row['telemetry_from_at'] = $ms($simStart + 20000);
		$row['telemetry_seq_base'] = $simLap + $rowOff;
	}
	$s->insert('strategy_plans', $row, false);
	foreach ($laps as $l) {
		$r = array_intersect_key($l, $lapCols);
		foreach ($r as $k => $v) { if (is_array($v)) { $r[$k] = json_encode($v); } }
		if ($shift !== 0 && $r['entered_ms'] !== null) { $r['entered_ms'] = (int) $r['entered_ms'] + $shift; }
		$r['plan_id'] = $p['id']; $r['telemetry_lap_id'] = null; $r['timing_lap_id'] = null; $r['created_by'] = $creator;
		$s->insert('strategy_laps', $r, false);
	}
	foreach ($p['driver_rates'] ?? [] as $person => $rt) {
		db()->update('event_assignments', ['fuel_green_l' => $rt['green_l'], 'fuel_caution_l' => $rt['caution_l'], 'fuel_save_l' => $rt['save_l']], ['event_id' => $ev, 'person_id' => $person]);
	}
	$out['plans'][$p['name']] = $p['id'];
	echo "plan {$p['name']} {$p['id']}: " . count($laps) . " laps\n";
}
echo json_encode($out) . "\n";
