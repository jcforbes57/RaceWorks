<?php
/**
 * Judge a strategy plan's stored lap flags again by the flag table, from the race control data on file:
 * the laps flagged by race control (not the crew) whose flag would now be another one.
 *
 *     php bin/rejudge-flags.php <plan-id> [--since=<ISO time>]           dry run: lists the laps it would change
 *     php bin/rejudge-flags.php <plan-id> [--since=<ISO time>] --apply   writes them
 *
 * Without --since every lap is judged. A pace lap is never touched. A lap the crew set back to G is judged like one no flag
 * was ever found for, so read the dry run before --apply.
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
	http_response_code(404);
	exit;
}

require_once __DIR__ . '/../src/bootstrap.php';

use RaceWorks\Core\Config;
use RaceWorks\Core\Scope;
use RaceWorks\LapFlags;

$apply = in_array('--apply', $argv, true);
$since = 0;
$args = [];
foreach (array_slice($argv, 1) as $a) {
	if (str_starts_with($a, '--since=')) {
		$t = strtotime(substr($a, 8));
		if ($t === false) {
			fwrite(STDERR, "--since: not a time: {$a}\n");
			exit(2);
		}
		$since = $t * 1000;
	} elseif ($a !== '--apply') {
		$args[] = $a;
	}
}
if (count($args) !== 1) {
	fwrite(STDERR, "usage: php bin/rejudge-flags.php <plan-id> [--since=<ISO time>] [--apply]\n");
	exit(2);
}
if (!Config::loaded()) {
	fwrite(STDERR, "No config/config.php yet. Copy config/config.example.php and fill it in.\n");
	exit(1);
}
$planId = $args[0];
$teamId = db()->value('SELECT team_id FROM strategy_plans WHERE id = :id', ['id' => $planId]);
if ($teamId === null || $teamId === false) {
	fwrite(STDERR, "no strategy plan {$planId}\n");
	exit(1);
}

$changes = (new LapFlags(new Scope(db(), (string) $teamId, null)))->rejudgeLaps($planId, $since, $apply, true);
foreach ($changes as $c) {
	printf("%s  row %3d  %-2s -> %-2s  %s\n", gmdate('Y-m-d\TH:i:s\Z'), $c['seq'], $c['from'], $c['to'], $apply ? 'written' : 'would change');
}
printf("%s  %s %d laps%s\n", gmdate('Y-m-d\TH:i:s\Z'), $apply ? 'changed' : 'would change', count($changes), $apply ? '' : '; nothing written (pass --apply to write)');
