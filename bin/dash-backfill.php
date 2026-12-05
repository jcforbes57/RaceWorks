<?php
/**
 * Fill a strategy plan's blank Used dash cells from bridge readings, as the
 * live telemetry ingest would have (src/DashBackfill.php):
 *
 *     php bin/dash-backfill.php <plan-id> <readings.json>           dry run: lists what it would do
 *     php bin/dash-backfill.php <plan-id> <readings.json> --apply   writes it
 *
 * readings.json is a list of {"seq": 12, "dash_used_l": 37.61, "estimated": true, "gap_s": 9.6}:
 * the litres used since the stint's fill at that row's line crossing. Rows that
 * already have a value, pit rows and missing rows are skipped and listed.
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
	http_response_code(404);
	exit;
}

require_once __DIR__ . '/../src/bootstrap.php';

use RaceWorks\Core\Config;
use RaceWorks\Core\Scope;
use RaceWorks\DashBackfill;

$args = array_values(array_filter(array_slice($argv, 1), fn ($a) => $a !== '--apply'));
$apply = in_array('--apply', $argv, true);
if (count($args) !== 2) {
	fwrite(STDERR, "usage: php bin/dash-backfill.php <plan-id> <readings.json> [--apply]\n");
	exit(2);
}
[$planId, $file] = $args;
if (!Config::loaded()) {
	fwrite(STDERR, "No config/config.php yet. Copy config/config.example.php and fill it in.\n");
	exit(1);
}
$readings = json_decode((string) @file_get_contents($file), true);
if (!is_array($readings) || !array_is_list($readings)) {
	fwrite(STDERR, "{$file}: not a JSON list of readings\n");
	exit(1);
}
$teamId = db()->value('SELECT team_id FROM strategy_plans WHERE id = :id', ['id' => $planId]);
if ($teamId === null || $teamId === false) {
	fwrite(STDERR, "no strategy plan {$planId}\n");
	exit(1);
}

$rows = DashBackfill::run(new Scope(db(), (string) $teamId, null), $planId, $readings, $apply);
$fill = 0;
foreach ($rows as $r) {
	$fill += $r['action'] === 'fill' ? 1 : 0;
	printf("%s  row %3d  %-4s %6.2f L%s  %s\n", gmdate('Y-m-d\TH:i:s\Z'), $r['seq'], $r['action'], $r['value'], $r['estimated'] ? ' est' : '    ',
		$r['action'] === 'fill' ? ($apply ? 'written' : 'would write') : $r['reason'] . ($r['current'] !== null ? " ({$r['current']})" : ''));
}
printf("%s  %s %d of %d rows%s\n", gmdate('Y-m-d\TH:i:s\Z'), $apply ? 'filled' : 'would fill', $fill, count($rows), $apply ? '' : '; nothing written (pass --apply to write)');
