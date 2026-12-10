<?php
/**
 * Several people on one run sheet (docs/architecture.md, "Several editors, one merge"): saves merge field by
 * field, a clash on one field is refused with a conflict, presence is advisory and lapses, and only the elected
 * writer's official laps land. Required from tests/run.php: uses its $a, $teamA, $tsUser, $tsCall, $tsJ.
 */

declare(strict_types=1);

use RaceWorks\Core\Uuid;

$rlUser = function (string $name) use ($tsUser): array {
	$email = 'rl-' . strtolower($name) . '-' . bin2hex(random_bytes(3)) . '@example.com';
	$raw = $tsUser('engineer', $email);
	db()->run('UPDATE users SET name = :n WHERE email = :e', ['n' => $name, 'e' => $email]);
	return [$raw, (string) db()->value('SELECT id FROM users WHERE email = :e', ['e' => $email])];
};
[$rlP, $rlPid] = $rlUser('Preston');
[$rlC] = $rlUser('Cody');
$rlPost = fn (string $path, string $who, array $body) => $tsCall('POST', $path, $who, null, json_encode($body));
$rlRace = (string) random_int(100000, 999999);
$rlCar = $a->insert('assets', ['kind' => 'car', 'nickname' => 'RL car', 'base_km' => 0, 'podium_device' => 'rl-dev']);
$rlEvent = $a->insert('events', ['name' => 'RL', 'start_date' => '2026-12-01', 'end_date' => '2026-12-02', 'race_monitor_race' => $rlRace]);
$rlEntry = $a->insert('event_entries', ['event_id' => $rlEvent, 'asset_id' => $rlCar, 'race_number' => '979']);
$rlPlan = $a->insert('strategy_plans', ['event_id' => $rlEvent, 'entry_id' => $rlEntry, 'name' => 'RL', 'race_length_ms' => 3600000, 'tank_capacity_l' => 80,
	'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'mode' => 'practice']);
$rlUrl = '/strategy/' . $rlPlan;
$rlState = fn (string $who, array $query = []) => $tsJ($tsCall('GET', $rlUrl . '/state', $who, null, null, $query + ['rev' => '-1']));
$rlLap = function (string $id) use ($rlState, $rlP): ?array {
	foreach ($rlState($rlP)['laps'] as $l) {
		if ($l['id'] === $id) {
			return $l;
		}
	}
	return null;
};
$rlRow = fn (string $id) => $a->one('SELECT * FROM strategy_laps WHERE team_id = :team_id AND id = :id', ['id' => $id]);
// A lap as the page sends it: the stored copy with changes, and the copy it started from as the base.
$rlEdit = fn (array $copy, array $changes) => array_merge($copy, $changes, ['base' => $copy]);
// "Use mine" as the page sends it (conflict-core.js resolve): the same lap, its base moved to theirs where it clashed.
$rlMine = function (array $sent, array $conflict): array {
	$base = $conflict['kind'] === 'insert' ? [] : $sent['base'];
	foreach ($conflict['fields'] as $f) {
		$base[$f['path']] = $f['theirs'];
	}
	return ['id' => $conflict['record']['id'], 'base' => $base] + $sent;
};
$rlSend = fn (string $who, array $laps) => $tsJ($rlPost($rlUrl . '/laps', $who, ['laps' => $laps]));

// ── Laps ──
$rl1 = Uuid::v7();
$rlSend($rlP, [['id' => $rl1, 'seq' => 1, 'flag' => 'G', 'lap_ms' => 95000]]);
$rl1Old = $rlLap($rl1);
$rlCodySaved = $rlSend($rlC, [$rlEdit($rl1Old, ['lap_ms' => 95300])]);
$rlStale = $rlSend($rlP, [$rlEdit($rl1Old, ['lap_ms' => 95500])]);
$rlC1 = $rlStale['conflicts'][0] ?? [];
check(in_array($rl1, $rlCodySaved['saved'], true) && !in_array($rl1, $rlStale['saved'], true) && (int) $rlRow($rl1)['lap_ms'] === 95300
	&& ($rlC1['fields'][0]['path'] ?? null) === 'lap_ms' && (int) $rlC1['fields'][0]['theirs'] === 95300 && (int) $rlC1['fields'][0]['mine'] === 95500
	&& ($rlC1['by']['name'] ?? null) === 'Cody' && ($rlC1['sent_id'] ?? null) === $rl1 && $rlC1['kind'] === 'edit',
	'record locking: a lap saved from an old copy over someone else\'s change to the same field is refused, with who changed it and both values');
$rlSame = $rlSend($rlP, [$rlEdit($rl1Old, ['lap_ms' => 95300])]);
check(!$rlSame['conflicts'] && in_array($rl1, $rlSame['saved'], true), 'record locking: the same value from both sides is no conflict');
$rlNotes = $rlSend($rlP, [$rlEdit($rl1Old, ['notes' => 'brakes soft'])]);
check(!$rlNotes['conflicts'] && $rlRow($rl1)['notes'] === 'brakes soft' && (int) $rlRow($rl1)['lap_ms'] === 95300,
	'record locking: a lap saved from an old copy with another field changed lands, and keeps the other person\'s lap time');

// Telemetry filling the lap doesn't count as someone's change.
$rl1Now = $rlLap($rl1);
$rlSend($rlC, [$rlEdit($rl1Now, ['seconds_plugged' => 10])]);
$a->execute("UPDATE strategy_laps SET dash_fuel_used_l = 2.2, dash_fuel_source = 'telemetry' WHERE team_id = :team_id AND id = :id", ['id' => $rl1]);
$rlTele = $rlSend($rlP, [$rlEdit($rl1Now, ['fuel_save' => 1])]);
check(!$rlTele['conflicts'] && (int) $rlRow($rl1)['fuel_save'] === 1 && (float) $rlRow($rl1)['dash_fuel_used_l'] === 2.2 && (float) $rlRow($rl1)['seconds_plugged'] === 10.0,
	'record locking: a telemetry fill since the copy is no conflict, and stays');

// An outbox lap sent long after it was typed, against two newer saves.
$rl1Typed = $rlLap($rl1);
$rlSend($rlC, [$rlEdit($rl1Typed, ['fuel_added_l' => 30])]);
$rlSend($rlC, [$rlEdit($rlLap($rl1), ['seconds_plugged' => 41])]);
$rlLate = $rlSend($rlP, [$rlEdit($rl1Typed, ['excluded' => 1])]);
$rlLateClash = $rlSend($rlP, [$rlEdit($rl1Typed, ['fuel_added_l' => 28])]);
check(!$rlLate['conflicts'] && (int) $rlRow($rl1)['excluded'] === 1 && (float) $rlRow($rl1)['fuel_added_l'] === 30.0 && (float) $rlRow($rl1)['seconds_plugged'] === 41.0
	&& count($rlLateClash['conflicts']) === 1 && (float) $rlRow($rl1)['fuel_added_l'] === 30.0,
	'record locking: a lap from the outbox against newer saves merges what doesn\'t overlap and is refused, unwritten, where it does');

// Two people log the same lap: one row, merged.
[$rlX, $rlY, $rlZ] = [Uuid::v7(), Uuid::v7(), Uuid::v7()];
$rlSend($rlC, [['id' => $rlX, 'seq' => 2, 'flag' => 'G', 'lap_ms' => 96000]]);
$rlTwin = $rlSend($rlP, [['id' => $rlY, 'seq' => 2, 'flag' => 'G', 'lap_ms' => null, 'notes' => 'traffic']]);
$rlLive2 = (int) $a->value('SELECT COUNT(*) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq = 2 AND deleted_at IS NULL', ['p' => $rlPlan]);
check(($rlTwin['merged_into'][$rlY] ?? null) === $rlX && $rlLive2 === 1 && (int) $rlRow($rlX)['lap_ms'] === 96000 && $rlRow($rlX)['notes'] === 'traffic' && $rlRow($rlY) === null,
	'record locking: a new lap on a lap number someone else already logged merges into their row');
$rlTwinClash = $rlSend($rlP, [['id' => $rlZ, 'seq' => 2, 'flag' => 'G', 'lap_ms' => 97000]]);
check(($rlTwinClash['conflicts'][0]['kind'] ?? null) === 'insert' && $rlTwinClash['conflicts'][0]['record']['id'] === $rlX && $rlTwinClash['conflicts'][0]['sent_id'] === $rlZ
	&& (int) $rlRow($rlX)['lap_ms'] === 96000 && $rlRow($rlZ) === null, 'record locking: the same lap logged twice with two lap times asks which');

// Deletes.
$rlX0 = $rlLap($rlX);
$rlSend($rlC, [$rlEdit($rlX0, ['notes' => 'traffic, then a spin'])]);
$rlDel = $rlSend($rlP, [$rlEdit($rlX0, ['deleted' => true])]);
check(($rlDel['conflicts'][0]['kind'] ?? null) === 'delete_mine' && $rlRow($rlX)['deleted_at'] === null, 'record locking: deleting a lap someone has changed since asks first');
$rlX1 = $rlLap($rlX);
$rlSend($rlC, [$rlEdit($rlX1, ['deleted' => true])]);
$rlEditGone = $rlSend($rlP, [$rlEdit($rlX1, ['fuel_save' => 1])]);
check(($rlEditGone['conflicts'][0]['kind'] ?? null) === 'deleted_theirs' && $rlRow($rlX)['deleted_at'] !== null, 'record locking: editing a lap someone deleted asks first');

// "Use mine" writes only what clashed, over theirs: everything else they changed stays.
$rlU = Uuid::v7();
$rlSend($rlP, [['id' => $rlU, 'seq' => 10, 'flag' => 'G', 'lap_ms' => 95000, 'base' => []]]);
$rlU0 = $rlLap($rlU);
$rlSend($rlC, [$rlEdit($rlU0, ['notes' => 'pit', 'fuel_added_l' => 20])]);
$rlUSent = $rlEdit($rlU0, ['fuel_added_l' => 25]);
$rlUClash = $rlSend($rlP, [$rlUSent]);
$rlUMine = $rlSend($rlP, [$rlMine($rlUSent, $rlUClash['conflicts'][0])]);
check(count($rlUClash['conflicts']) === 1 && !$rlUMine['conflicts'] && (float) $rlRow($rlU)['fuel_added_l'] === 25.0 && $rlRow($rlU)['notes'] === 'pit',
	'record locking: "Use mine" on a lap writes the clashing field and keeps the other person\'s other changes');
[$rlT1, $rlT2] = [Uuid::v7(), Uuid::v7()];
$rlSend($rlC, [['id' => $rlT1, 'seq' => 11, 'flag' => 'G', 'lap_ms' => 96000, 'fuel_added_l' => 20, 'notes' => 'cody', 'base' => []]]);
$rlTSent = ['id' => $rlT2, 'seq' => 11, 'flag' => 'G', 'lap_ms' => 97000, 'base' => []];
$rlTClash = $rlSend($rlP, [$rlTSent]);
$rlTMine = $rlSend($rlP, [$rlMine($rlTSent, $rlTClash['conflicts'][0])]);
check(($rlTClash['conflicts'][0]['kind'] ?? null) === 'insert' && !$rlTMine['conflicts'] && (int) $rlRow($rlT1)['lap_ms'] === 97000
	&& (float) $rlRow($rlT1)['fuel_added_l'] === 20.0 && $rlRow($rlT1)['notes'] === 'cody',
	'record locking: "Use mine" on a lap logged twice writes my lap time into their row and keeps their fuel and note');

// A note typed on a lap whose row is there counts as a change: a save from an older copy keeps it.
$rlN = Uuid::v7();
$rlSend($rlP, [['id' => $rlN, 'seq' => 12, 'flag' => 'G', 'lap_ms' => 95000, 'base' => []]]);
$rlN0 = $rlLap($rlN);
$rlPost($rlUrl . '/planned-note', $rlC, ['seq' => 12, 'note' => 'box next lap']);
check((int) $rlRow($rlN)['edit_rev'] === (int) $rlN0['edit_rev'] + 1, 'record locking: a note added by lap number to an existing row counts as a save of that row');
$rlSend($rlP, [$rlEdit($rlN0, ['fuel_save' => 1])]);
check($rlRow($rlN)['notes'] === 'box next lap' && (int) $rlRow($rlN)['fuel_save'] === 1 && (int) $rlRow($rlN)['edit_rev'] >= 2,
	'record locking: a note added by lap number to an existing row is kept when someone saves the lap from an older copy');

// A new lap sent again after its first send landed (the reply was lost) keeps changes made to it in between.
$rlR = Uuid::v7();
$rlNew = ['id' => $rlR, 'seq' => 13, 'flag' => 'G', 'lap_ms' => 95000, 'base' => []];
$rlSend($rlP, [$rlNew]);
$rlSend($rlC, [$rlEdit($rlLap($rlR), ['fuel_added_l' => 18])]);
$rlAgain = $rlSend($rlP, [$rlNew]);
check(!$rlAgain['conflicts'] && in_array($rlR, $rlAgain['saved'], true) && (float) $rlRow($rlR)['fuel_added_l'] === 18.0 && (int) $rlRow($rlR)['lap_ms'] === 95000,
	'record locking: a new lap resent after it landed keeps what someone changed on it meanwhile');

// What telemetry writes in a lap's notes ("refuel detected") is not someone's change: a crew save over it merges.
$rlF = Uuid::v7();
$rlSend($rlP, [['id' => $rlF, 'seq' => 14, 'flag' => 'G', 'lap_ms' => 95000, 'base' => []]]);
$rlF0 = $rlLap($rlF);
$a->execute('UPDATE strategy_laps SET notes = :n WHERE team_id = :team_id AND id = :id', ['n' => \RaceWorks\Telemetry\Fill::REFUEL_NOTE, 'id' => $rlF]);
$rlFill = $rlSend($rlP, [$rlEdit($rlF0, ['notes' => 'box, 4 tires', 'fuel_added_l' => 30])]);
check(!$rlFill['conflicts'] && (float) $rlRow($rlF)['fuel_added_l'] === 30.0 && $rlRow($rlF)['notes'] === 'box, 4 tires · ' . \RaceWorks\Telemetry\Fill::REFUEL_NOTE,
	'record locking: a crew note saved over telemetry\'s "refuel detected" since the copy lands, with telemetry\'s note kept after it');
$rlF1 = $rlLap($rlF);
$rlSend($rlC, [$rlEdit($rlF1, ['notes' => 'box, 4 tires, tight'])]);
$rlFClash = $rlSend($rlP, [$rlEdit($rlF1, ['notes' => 'box, 2 tires'])]);
check(count($rlFClash['conflicts']) === 1 && $rlRow($rlF)['notes'] === 'box, 4 tires, tight', 'record locking: a note a person changed since still clashes');

// What a tab sends after its first save landed while it edited the lap again: the body RWConflict.rebase and
// settleLaps build (tests/conflict-core.test.js has the same cases), so the server's half of each case is here.
// A field I changed that someone changed before my first save landed keeps its old base: it still clashes.
$rlK = Uuid::v7();
$rlSend($rlP, [['id' => $rlK, 'seq' => 30, 'flag' => 'G', 'lap_ms' => 95000, 'base' => []]]);
$rlK0 = $rlLap($rlK);
$rlSend($rlC, [$rlEdit($rlK0, ['fuel_added_l' => 20])]);
$rlSend($rlP, [$rlEdit($rlK0, ['notes' => 'pit'])]);
$rlK1 = $rlLap($rlK);
$rlKRes = $rlSend($rlP, [array_merge($rlK1, ['fuel_added_l' => 25, 'base' => array_merge($rlK1, ['fuel_added_l' => null])])]);
check(count($rlKRes['conflicts']) === 1 && ($rlKRes['conflicts'][0]['fields'][0]['path'] ?? null) === 'fuel_added_l' && (float) $rlRow($rlK)['fuel_added_l'] === 20.0,
	'record locking: an edit made while my save was out still clashes with someone\'s change to the same field');
// A stop reading I added while my save was out sits beside one someone else added: theirs survives.
$rlS = Uuid::v7();
$rlSend($rlP, [['id' => $rlS, 'seq' => 31, 'flag' => 'G', 'lap_ms' => 95000, 'is_pit' => 1, 'base' => []]]);
$rlS0 = $rlLap($rlS);
$rlSend($rlC, [$rlEdit($rlS0, ['stop_data' => ['readings' => ['FL' => ['kpa' => 180]]]])]);
$rlSend($rlP, [$rlEdit($rlS0, ['notes' => 'pit'])]);
$rlS1 = $rlLap($rlS);
$rlSRes = $rlSend($rlP, [array_merge($rlS1, ['stop_data' => ['readings' => ['FL' => ['kpa' => 180], 'FR' => ['kpa' => 175]]], 'base' => $rlS1])]);
$rlSData = json_decode((string) $rlRow($rlS)['stop_data'], true);
check(!$rlSRes['conflicts'] && ($rlSData['readings']['FL']['kpa'] ?? null) == 180 && ($rlSData['readings']['FR']['kpa'] ?? null) == 175,
	'record locking: a stop reading added while my save was out lands beside the one someone else added');
// A new lap merged into someone's row and edited again is resent as that row: no clash with my own first save.
$rlM = Uuid::v7();
$rlSend($rlC, [['id' => $rlM, 'seq' => 32, 'flag' => 'G', 'lap_ms' => 96000, 'base' => []]]);
$rlMine2 = Uuid::v7();
$rlMRes = $rlSend($rlP, [['id' => $rlMine2, 'seq' => 32, 'flag' => 'G', 'lap_ms' => 96000, 'notes' => 'pit', 'base' => []]]);
$rlM1 = $rlLap($rlM);
$rlMAgain = $rlSend($rlP, [array_merge($rlM1, ['notes' => 'pit, fuel', 'base' => $rlM1])]);
check(($rlMRes['merged_into'][$rlMine2] ?? null) === $rlM && !$rlMAgain['conflicts'] && $rlRow($rlM)['notes'] === 'pit, fuel',
	'record locking: a lap merged into someone\'s row and edited again lands on that row without clashing with itself');

// A checklist that sets the run sheet's start fuel is a person's change: it names them.
$rlList = $a->insert('checklists', ['title' => 'RL pre-race', 'event_id' => $rlEvent, 'plan_id' => $rlPlan]);
$rlItem = $a->insert('checklist_items', ['checklist_id' => $rlList, 'label' => 'Fuel loaded', 'spec' => json_encode(['link' => 'fuel_next'])]);
$rlCk = $rlPost('/checklists/' . $rlList . '/items/' . $rlItem, $rlC, ['status' => 'ok', 'value' => ['l' => 44]]);
$rlWho = json_decode((string) $a->value('SELECT edited_fields FROM strategy_plans WHERE team_id = :team_id AND id = :id', ['id' => $rlPlan]), true)['start_fuel_l'][0] ?? null;
check($rlCk->status === 200 && (float) $a->value('SELECT start_fuel_l FROM strategy_plans WHERE team_id = :team_id AND id = :id', ['id' => $rlPlan]) === 44.0
	&& $rlWho === (string) db()->value("SELECT id FROM users WHERE name = 'Cody' ORDER BY created_at DESC LIMIT 1"),
	'record locking: a checklist setting the start fuel is recorded as that person\'s change to it');
$rlPrev = $a->insert('strategy_plans', ['event_id' => $rlEvent, 'entry_id' => $rlEntry, 'name' => 'RL before', 'race_length_ms' => 3600000,
	'tank_capacity_l' => 80, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000, 'mode' => 'practice', 'race_start_at' => '2026-11-01 12:00:00']);
$rlPumpItem = $a->insert('checklist_items', ['checklist_id' => $rlList, 'label' => 'Pumped out', 'spec' => json_encode(['link' => 'pumpout'])]);
$rlPump = $rlPost('/checklists/' . $rlList . '/items/' . $rlPumpItem, $rlP, ['status' => 'ok', 'value' => ['l' => 6]]);
$rlPrevRow = $a->one('SELECT pumpout_l, edited_fields FROM strategy_plans WHERE team_id = :team_id AND id = :id', ['id' => $rlPrev]);
check($rlPump->status === 200 && (float) $rlPrevRow['pumpout_l'] === 6.0 && (json_decode((string) $rlPrevRow['edited_fields'], true)['pumpout_l'][0] ?? null) === $rlPid,
	'record locking: a checklist recording the pump-out names the person who posted it as the last to change it');

// ── The plan's fields (Fuel plan window) ──
$rlFp = $rlState($rlP)['plan'];
$rlFpFields = fn (array $p) => array_intersect_key($p, array_flip(['start_fuel_l', 'transit_fuel_l', 'pumpout_l', 'dash_start_l', 'dash_end_l', 'fuel_per_lap_l', 'intended_laps']));
$rlFpBody = fn (array $p, array $changes) => array_merge($rlFpFields($p), $changes, ['base' => $rlFpFields($p)]);
$rlPlanRow = fn () => $a->one('SELECT * FROM strategy_plans WHERE team_id = :team_id AND id = :id', ['id' => $rlPlan]);
check($rlPost($rlUrl . '/fuel-plan', $rlC, $rlFpBody($rlFp, ['start_fuel_l' => 50]))->status === 200
	&& $rlPost($rlUrl . '/fuel-plan', $rlP, $rlFpBody($rlFp, ['pumpout_l' => 5]))->status === 200
	&& (float) $rlPlanRow()['start_fuel_l'] === 50.0 && (float) $rlPlanRow()['pumpout_l'] === 5.0,
	'record locking: two windows saving different fuel plan fields both land; the second doesn\'t write its old start fuel back');
$rlFpClash = $rlPost($rlUrl . '/fuel-plan', $rlP, $rlFpBody($rlFp, ['start_fuel_l' => 60]));
check($rlFpClash->status === 409 && ($tsJ($rlFpClash)['conflicts'][0]['fields'][0]['path'] ?? null) === 'start_fuel_l'
	&& ($tsJ($rlFpClash)['conflicts'][0]['by']['name'] ?? null) === 'Cody' && (float) $rlPlanRow()['start_fuel_l'] === 50.0,
	'record locking: a fuel plan field someone else changed to another value is refused (409), theirs kept');

// ── A run's readings (Tire pressures) ──
$rlRun = fn () => json_decode((string) $a->value('SELECT data FROM strategy_runs WHERE team_id = :team_id AND plan_id = :p AND after_lap_id IS NULL', ['p' => $rlPlan]), true);
$rlEmpty = ['start' => [], 'end' => []];
check($rlPost($rlUrl . '/runs', $rlC, ['after_lap_id' => null, 'data' => ['start' => ['cold' => ['FL' => 120]], 'end' => []], 'base' => $rlEmpty])->status === 200
	&& $rlPost($rlUrl . '/runs', $rlP, ['after_lap_id' => null, 'data' => ['start' => [], 'end' => ['hot' => ['FL' => ['kpa' => 150]]]], 'base' => $rlEmpty])->status === 200
	&& (float) ($rlRun()['start']['cold']['FL'] ?? 0) === 120.0 && (float) ($rlRun()['end']['hot']['FL']['kpa'] ?? 0) === 150.0,
	'record locking: cold pressures from one person and hot pressures from another on one run both land');
$rlRunClash = $rlPost($rlUrl . '/runs', $rlP, ['after_lap_id' => null, 'data' => ['start' => ['cold' => ['FL' => 125]], 'end' => []], 'base' => $rlEmpty]);
check($rlRunClash->status === 409 && ($tsJ($rlRunClash)['conflicts'][0]['fields'][0]['path'] ?? null) === 'start.cold.FL'
	&& (float) $rlRun()['start']['cold']['FL'] === 120.0, 'record locking: one reading typed by two people with two values is refused, theirs kept');

// ── The summary is kept only from the sheet's current revision ──
$rlRev = (int) $rlPlanRow()['revision'];
$rlSum = fn (int $rev, int $best) => $tsJ($rlPost($rlUrl . '/summary', $rlP, ['summary' => ['best_ms' => $best], 'rev' => $rev]));
check(($rlSum($rlRev - 1, 90000)['kept'] ?? null) === false && $rlPlanRow()['summary_best_ms'] === null
	&& ($rlSum($rlRev, 91000)['kept'] ?? null) === true && (int) $rlPlanRow()['summary_best_ms'] === 91000,
	'record locking: a summary worked out from an older revision is not stored; one from the current revision is');

// ── Fuel presses ──
$a->execute('DELETE FROM fuel_commands WHERE team_id = :team_id AND asset_id = :a', ['a' => $rlCar]);
$rlPress1 = $rlPost($rlUrl . '/fuel-command', $rlC, ['kind' => 'refuel', 'client_id' => Uuid::v7(), 'seen' => null]);
$rlPressed = (string) $a->value('SELECT id FROM fuel_commands WHERE team_id = :team_id AND asset_id = :a', ['a' => $rlCar]);
$rlPress2 = $rlPost($rlUrl . '/fuel-command', $rlP, ['kind' => 'refuel', 'client_id' => Uuid::v7(), 'seen' => null]);
$rlPress3 = $rlPost($rlUrl . '/fuel-command', $rlP, ['kind' => 'refuel', 'client_id' => Uuid::v7(), 'seen' => $rlPressed]);
check($rlPress1->status === 200 && $rlPress2->status === 409 && ($tsJ($rlPress2)['conflicts'][0]['by']['name'] ?? null) === 'Cody' && $rlPress3->status === 200,
	'record locking: "Refuelled now" pressed moments after someone else did, unseen, asks first; pressed again having seen it, it goes');

// ── Presence ──
[$rlA, $rlB] = [Uuid::v7(), Uuid::v7()];
$rlState($rlP, ['client' => $rlA, 'editing' => 'fuel-plan']);
$rlWho = function () use ($rlState, $rlC, $rlB): array {
	$out = [];
	foreach ($rlState($rlC, ['client' => $rlB])['presence'] as $p) {
		$out[$p['name']] = array_column($p['editing'], 'window');
	}
	return $out;
};
check(($rlWho()['Preston'] ?? null) === ['fuel-plan'] && array_key_exists('Cody', $rlWho()), 'presence: someone typing in a window shows on the others\' sheets as editing it');
$rlPres = fn (string $sql) => $a->execute('UPDATE sheet_presence SET ' . $sql . ' WHERE team_id = :team_id AND plan_id = :p AND client_id = :c', ['p' => $rlPlan, 'c' => $rlA]);
$rlPres('editing_at = UTC_TIMESTAMP(3) - INTERVAL 61 SECOND');
check(($rlWho()['Preston'] ?? null) === [], 'presence: editing lapses after a minute without a poll saying so');
$rlState($rlP, ['client' => $rlA, 'editing' => 'fuel-plan']);
$rlPost($rlUrl . '/fuel-plan', $rlP, $rlFpBody($rlState($rlP)['plan'], ['transit_fuel_l' => 1]) + ['client' => $rlA]);
check(($rlWho()['Preston'] ?? null) === [], 'presence: a save from the tab clears its editing');
$rlPres('seen_at = UTC_TIMESTAMP(3) - INTERVAL 16 SECOND');
check(!array_key_exists('Preston', $rlWho()), 'presence: a tab not heard from for 15 s has left the sheet');

// ── The official timing writer ──
$rlTiming = fn (string $who, string $client) => $rlPost($rlUrl . '/timing', $who, ['client' => $client, 'car' => '979', 'session' => ['key' => 'rm:' . $rlRace . ':1', 'name' => 'Race'],
	'sent_ms' => (int) floor(microtime(true) * 1000), 'laps' => []]);
$rlWriter = fn (string $who, string $client) => $rlState($who, ['client' => $client, 'feed' => '1'])['writer'];
$rlWa = $rlWriter($rlP, $rlA);
$rlWb = $rlWriter($rlC, $rlB);
check($rlWa['me'] === true && $rlWb['me'] === false && $rlWb['source'] === 'browser' && $rlWb['name'] === 'Preston'
	&& $rlTiming($rlC, $rlB)->status === 409 && $rlTiming($rlP, $rlA)->status === 200,
	'timing writer: of two tabs with a live feed only the elected one\'s official laps are taken');
$a->execute('UPDATE strategy_plans SET writer_seen_at = UTC_TIMESTAMP(3) - INTERVAL 21 SECOND WHERE team_id = :team_id AND id = :id', ['id' => $rlPlan]);
check($rlWriter($rlC, $rlB)['me'] === true && $rlTiming($rlP, $rlA)->status === 409 && $rlTiming($rlC, $rlB)->status === 200,
	'timing writer: a lease not renewed for 20 s goes to the next tab that asks, and the old holder\'s posts are refused');
$rlBridge = 'rl-bridge-' . bin2hex(random_bytes(3));
$rlReport = fn (string $age) => db()->run(
	"INSERT INTO bridge_reports (id, team_id, bridge_id, report_json, reported_at, created_at, updated_at) VALUES (:id, :t, :b, :j, UTC_TIMESTAMP() - INTERVAL {$age} SECOND, UTC_TIMESTAMP(), UTC_TIMESTAMP())
	 ON DUPLICATE KEY UPDATE report_json = VALUES(report_json), reported_at = VALUES(reported_at)",
	['id' => Uuid::v7(), 't' => $teamA, 'b' => $rlBridge, 'j' => json_encode(['race_monitor' => [['race' => $rlRace, 'state' => 'live', 'last_line_utc' => (int) floor(microtime(true) * 1000)]]])],
);
$rlReport('0');
$rlBridged = $rlTiming($rlC, $rlB);
check($rlBridged->status === 409 && ($tsJ($rlBridged)['writer']['source'] ?? null) === 'bridge' && $rlWriter($rlP, $rlA)['source'] === 'bridge',
	'timing writer: while the bridge follows the race live no browser posts official laps');
$rlReport('120');
check($rlWriter($rlC, $rlB)['source'] === 'browser' && $rlTiming($rlC, $rlB)->status === 200, 'timing writer: a bridge report 2 minutes old no longer counts: the browser lease applies again');
db()->run('DELETE FROM bridge_reports WHERE bridge_id = :b', ['b' => $rlBridge]);
