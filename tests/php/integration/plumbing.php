<?php
/**
 * Shared PHP plumbing against the database: a plan's laps (Plans::laps, Plans::raceLapCount) and how every bridge
 * endpoint reads the key and the body (BridgeRequest). Required from tests/run.php: uses its $a, $event, $tsCall,
 * $tsJ and $rawKeyA.
 */

declare(strict_types=1);

use RaceWorks\Plans;

// ── A plan's laps: sheet order, deleted rows out; race laps leave out pace laps too ──
$plPlan = $a->insert('strategy_plans', ['event_id' => $event, 'name' => 'Plumbing', 'race_length_ms' => 3600000, 'tank_capacity_l' => 100, 'fuel_per_lap_l' => 2.5, 'target_lap_ms' => 100000]);
foreach ([[3, 'G', null], [1, 'P', null], [4, 'Y', null], [2, 'G', '2026-12-01 10:00:00']] as [$plSeq, $plFlag, $plDeleted]) {
	$a->insert('strategy_laps', ['plan_id' => $plPlan, 'seq' => $plSeq, 'flag' => $plFlag, 'lap_ms' => 95000, 'deleted_at' => $plDeleted]);
}
check(array_map(fn ($r) => [(int) $r['seq'], $r['flag']], Plans::laps($a, $plPlan, 'seq, flag')) === [[1, 'P'], [3, 'G'], [4, 'Y']], 'plan laps: in seq order, the deleted lap left out');
check(array_keys(Plans::laps($a, $plPlan)[0]) === array_keys($a->one('SELECT * FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p LIMIT 1', ['p' => $plPlan])), 'plan laps: every column by default');
check(Plans::raceLapCount($a, $plPlan) === 2, 'plan laps: the race laps leave out the pace lap and the deleted one');

// ── The bridge's endpoints read the key and the body one way ──
$bpPosts = ['/api/telemetry', '/api/timing', '/api/bridge/status'];
foreach (array_merge(array_map(fn ($p) => ['POST', $p], $bpPosts), [['GET', '/api/bridge'], ['GET', '/api/tracks/cota.json']]) as [$bpMethod, $bpPath]) {
	$bpR = $tsCall($bpMethod, $bpPath, null, 'rwt_' . str_repeat('0', 48), $bpMethod === 'POST' ? '{}' : null);
	check($bpR->status === 401 && ($tsJ($bpR)['error'] ?? null) === 'Unknown or revoked telemetry key.', "bridge request: {$bpMethod} {$bpPath} with an unknown key is the same 401 (got {$bpR->status} {$bpR->body})");
}
foreach ($bpPosts as $bpPath) {
	$bpR = $tsCall('POST', $bpPath, null, $rawKeyA, 'not json');
	check($bpR->status === 400 && ($tsJ($bpR)['error'] ?? null) === 'Body is not JSON (or gzip-compressed JSON), or is over 10 MB unzipped.', "bridge request: POST {$bpPath} with a body that is not JSON is the same 400 (got {$bpR->status})");
}
foreach (['/api/telemetry' => 8_000_001, '/api/timing' => 8_000_001, '/api/bridge/status' => 256_001] as $bpPath => $bpBytes) {
	$bpR = $tsCall('POST', $bpPath, null, $rawKeyA, str_repeat(' ', $bpBytes));
	check($bpR->status === 413 && ($tsJ($bpR)['error'] ?? null) === 'Request too large; send smaller batches.', "bridge request: POST {$bpPath} over its size is the same 413 (got {$bpR->status} {$bpR->body})");
}
