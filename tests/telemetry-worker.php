<?php
/**
 * Helper for tests/run.php: one side of a concurrency test, in its own
 * process and database connection, so two can run at once.
 *
 *     php tests/telemetry-worker.php HOST USER PASS DB TEAM_ID MODE ARG T0_MS
 *
 * MODE "car": ARG is an event device id. Stores a sample and, half a second
 *   later in the same transaction, a lap (two of these at once, one per car).
 * MODE "editor": ARG is a plan id. Saves lap 1 the way the sheet does (plan
 *   row locked first) and holds the lock for a second before committing.
 * MODE "lap": ARG is an event device id. Sends one lap.
 * MODE "feed-revoke": ARG is a pull feed id. Revokes it the way
 *   Stream::revokeFeed does (row locked first) and holds the lock for a
 *   second before committing.
 */

declare(strict_types=1);

require __DIR__ . '/../src/bootstrap.php';

use RaceWorks\Core\Config;
use RaceWorks\Core\Scope;
use RaceWorks\Telemetry;

[, $host, $user, $pass, $name, $team, $mode, $arg, $t0] = $argv;
Config::set(['db' => ['host' => $host, 'port' => 3306, 'name' => $name, 'user' => $user, 'pass' => $pass], 'app_key' => str_repeat('ab', 32), 'base_path' => '']);
$s = new Scope(db(), $team, null);
$t = new Telemetry($s);
$t0 = (int) $t0;
$lap = ['kind' => 'lap', 'lap' => 1, 'lap_time_s' => 100.5, 'start_utc' => $t0 + 99500, 'end_utc' => $t0 + 200000, 'partial' => false, 'laps_skipped' => 0,
	'stats' => ['ecu_toil' => ['min' => 1, 'max' => 2, 'avg' => 1.5, 'first' => 1, 'last' => 2, 'n' => 10]]];
$stamp = fn () => gmdate('H:i:s') . sprintf('.%03d', (int) (microtime(true) * 1000) % 1000);
try {
	if ($mode === 'car') {
		$filled = Telemetry::ingestTransaction($s, function () use ($t, $arg, $t0, $lap) {
			$t->ingest(['event_device_id' => $arg, 'items' => [['kind' => 'sample', 'utc' => $t0, 'data' => ['x' => 1]]]]);
			usleep(500_000);
			return $t->ingest(['event_device_id' => $arg, 'items' => [$lap]])['filled'];
		});
		echo "filled={$filled}\n";
	} elseif ($mode === 'editor') {
		$s->transaction(function () use ($s, $arg) {
			$s->one('SELECT id FROM strategy_plans WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $arg]);
			$s->insert('strategy_laps', ['plan_id' => $arg, 'seq' => 1, 'flag' => 'G', 'lap_ms' => 100400, 'created_by' => \RaceWorks\Core\Uuid::v7()], false);
			usleep(1_000_000);
		});
		echo $stamp(), " editor saved\n";
	} elseif ($mode === 'feed-revoke') {
		$s->transaction(function () use ($s, $arg) {
			$s->one('SELECT id FROM car_stream_feeds WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $arg]);
			$s->execute('UPDATE car_stream_feeds SET path_enc = NULL, revoked_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP() WHERE id = :id AND team_id = :team_id AND revoked_at IS NULL', ['id' => $arg]);
			usleep(1_000_000);
		});
		echo $stamp(), " feed revoked\n";
	} else {
		usleep(300_000);
		$r = $t->ingest(['event_device_id' => $arg, 'items' => [$lap]]);
		echo $stamp(), " lap filled={$r['filled']}\n";
	}
} catch (Throwable $e) {
	echo get_class($e), ': ', $e->getMessage(), "\n";
}
