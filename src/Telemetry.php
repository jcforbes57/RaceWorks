<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Db;
use RaceWorks\Core\Scope;
use RaceWorks\Telemetry\Convert;
use RaceWorks\Telemetry\Fill;
use RaceWorks\Telemetry\Keys;
use RaceWorks\Telemetry\LapRows;
use RaceWorks\Telemetry\PitStops;
use RaceWorks\Telemetry\Status;

/**
 * Live telemetry from Podium, as sent by the podium-tap bridge.
 *
 * A batch is {"v": 1, "batch_id", "sent_utc", "event_device_id", "items": [...]}
 * where each item is a "session" (device, event and channel list), a "sample"
 * (every channel at one instant) or a "lap" (one completed lap with its time,
 * fuel readings and per-channel stats). The bridge re-sends a batch until it
 * gets a 2xx, so every write here is safe to repeat: sessions are keyed by
 * Podium's event-device id, laps by the time they ended, samples by their time.
 *
 * Completed laps also fill the strategy lap log when the car's plan has
 * the Telemetry light switched on (see fillStrategy()).
 */
final class Telemetry {
	public const MAX_ITEMS = 20000;
	/** Samples closer together than this to the last one kept are dropped (~1 Hz). */
	public const SAMPLE_GAP_MS = 900;

	public function __construct(private Scope $s) {
	}

	// ── Keys (Telemetry\Keys) ─────────────────────────────────────────────────

	public static function newKey(): string {
		return Keys::newKey();
	}

	public static function keyHash(string $raw): string {
		return Keys::keyHash($raw);
	}

	public static function keyFor(Db $db, ?string $raw): ?array {
		return Keys::keyFor($db, $raw);
	}

	public static function decodeBody(string $body, ?string $encoding, int $maxBytes = 10_000_000): ?array {
		return Keys::decodeBody($body, $encoding, $maxBytes);
	}

	// ── Ingest ────────────────────────────────────────────────────────────────

	/**
	 * Store one batch. Malformed batches throw \InvalidArgumentException;
	 * malformed items inside a good batch are skipped and counted as ignored.
	 *
	 * @return array{samples: int, samples_dropped: int, flags: int, laps: int, filled: int, ignored: int}
	 */
	public function ingest(array $batch): array {
		$edId = $batch['event_device_id'] ?? null;
		$items = $batch['items'] ?? null;
		if (!is_string($edId) || !preg_match('/^[A-Za-z0-9-]{1,64}$/', $edId) || !is_array($items) || !array_is_list($items)) {
			throw new \InvalidArgumentException('A batch needs event_device_id and a list of items.');
		}
		if (count($items) > self::MAX_ITEMS) {
			throw new \InvalidArgumentException('At most ' . self::MAX_ITEMS . ' items per batch.');
		}
		// A batch that doesn't name its podium-tap install counts as one more
		// install ('') rather than whichever one the session follows.
		$bridge = is_string($batch['bridge_id'] ?? null) && preg_match('/^[A-Za-z0-9._:-]{1,64}$/', $batch['bridge_id']) ? $batch['bridge_id'] : '';
		$counts = ['samples' => 0, 'samples_dropped' => 0, 'flags' => 0, 'laps' => 0, 'filled' => 0, 'pit_stops' => 0, 'dash_resets' => 0, 'ignored' => 0];

		// First the batch itself (session, samples, laps) in one transaction;
		// then each lap fills the run sheet in a transaction of its own that
		// starts by locking the sheet (fill()).
		$fills = [];
		$sessionAsset = null;
		$pitAssets = [];
		self::ingestTransaction($this->s, function () use ($edId, $items, $bridge, &$counts, &$fills, &$sessionAsset, &$pitAssets) {
			$sessionItem = null;
			foreach ($items as $item) {
				if (is_array($item) && ($item['kind'] ?? null) === 'session') {
					$sessionItem = $item;
				}
			}
			$session = $this->session($edId, $sessionItem);
			$fuelFromThisBridge = $this->pinBridge($session, $bridge);
			$sessionAsset = $session['asset_id'];
			$lastSampleMs = $this->lastSampleMs($session['id']);
			$seenMs = null;
			// A press during a stop comes just before its pit_stop item: resets go after the batch's stops.
			$resets = [];

			foreach ($items as $item) {
				$kind = is_array($item) ? ($item['kind'] ?? null) : null;
				if ($kind === 'sample') {
					$utc = Convert::utcMs($item['utc'] ?? null);
					$data = $item['data'] ?? null;
					if ($utc === null || !is_array($data)) {
						$counts['ignored']++;
						continue;
					}
					$seenMs = max($seenMs ?? $utc, $utc);
					if ($lastSampleMs !== null && $utc - $lastSampleMs < self::SAMPLE_GAP_MS) {
						$counts['samples_dropped']++;
						continue;
					}
					// Text that isn't UTF-8 is stored with U+FFFD in its place, never as an empty row.
					$counts['samples'] += $this->s->execute(
						'INSERT IGNORE INTO telemetry_samples (session_id, at, team_id, data_json) VALUES (:session, :at, :team_id, :data)',
						['session' => $session['id'], 'at' => self::dt($utc),
							'data' => json_encode($data, JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION | JSON_INVALID_UTF8_SUBSTITUTE | JSON_THROW_ON_ERROR)],
					);
					$lastSampleMs = $utc;
				} elseif ($kind === 'flag') {
					if (!$this->flag($session, $item)) {
						$counts['ignored']++;
						continue;
					}
					$counts['flags']++;
				} elseif ($kind === 'lap') {
					$lap = $this->lap($session, $item, $bridge, $fuelFromThisBridge);
					if ($lap === null) {
						$counts['ignored']++;
						continue;
					}
					$counts['laps']++;
					if (!empty($lap['is_new'])) {
						// Pair it with official timing's lap for the same crossing.
						(new Timing($this->s))->matchTelemetryLap($lap);
					}
					$seenMs = max($seenMs ?? 0, Convert::utcMs($item['end_utc']));
					if ($session['asset_id'] !== null) {
						$fills[] = [$lap, $session['asset_id'], $fuelFromThisBridge];
					}
				} elseif ($kind === 'pit_stop') {
					if (!$this->pitStop($session, $item, $bridge)) {
						$counts['ignored']++;
						continue;
					}
					$counts['pit_stops']++;
					$pitAssets[$session['asset_id']] = true;
				} elseif ($kind === 'dash_reset') {
					$resets[] = $item;
				} elseif ($kind !== 'session') {
					$counts['ignored']++;
				}
			}
			foreach ($resets as $item) {
				$counts[$this->dashReset($session, $item) ? 'dash_resets' : 'ignored']++;
			}
			if ($seenMs !== null) {
				$this->s->execute(
					'UPDATE telemetry_sessions SET last_seen_at = GREATEST(COALESCE(last_seen_at, :at), :at) WHERE id = :id AND team_id = :team_id',
					['id' => $session['id'], 'at' => self::dt($seenMs)],
				);
			}
		});
		// Laps held for a race's official lap 1 go first when they can be decided now (lap 1 is in, or the wait is over): any batch checks.
		// The batch's own laps are stored by now, so the release fills them with the held ones, in order, in one locked transaction:
		// lap 1 arriving between the two can't put rows out of order.
		$released = [];
		foreach (array_unique(array_filter([...array_column($fills, 1), $sessionAsset])) as $assetId) {
			$releasedNow = $this->releaseHeldForAsset($assetId);
			if ($releasedNow) {
				// Released laps are new rows a stored pit stop may belong on.
				$pitAssets[$assetId] = true;
			}
			$released = array_merge($released, $releasedNow);
		}
		$counts['filled'] += count(array_intersect($released, array_column(array_column($fills, 0), 'id')));
		foreach ($fills as [$lap, $assetId, $fuelOk]) {
			if (in_array($lap['id'], $released, true)) {
				continue;
			}
			if ($this->fill($lap, $assetId, $fuelOk)) {
				$counts['filled']++;
			}
			$pitAssets[$assetId] = true;
		}
		// After the laps, so a stop the refuel count already ticked is seen as ticked.
		foreach (array_keys($pitAssets) as $assetId) {
			$this->applyPitStops((string) $assetId);
		}
		return $counts;
	}

	/**
	 * Telemetry laps of the car not on a run sheet yet that the green gate may
	 * have held: from half an hour before the sheet's scheduled green (or its
	 * fill switch-on, if later), oldest first.
	 *
	 * @return list<array>
	 */
	public function pendingLaps(array $plan, string $assetId): array {
		$from = max((new StartGate($this->s))->pendingFrom($plan), $plan['telemetry_from_at'] ? self::dtToMs((string) $plan['telemetry_from_at']) : 0);
		// Left out: a race lap no crossing paired with that official timing has crossed well past (Timing::unpairedPlan's
		// 'leave' with margin for the clock offset), as nothing can still place it. Paired laps stay, to fill when their row comes.
		$left = (int) $plan['timing_fill'] !== 1 ? '' : '
				AND NOT (NOT EXISTS (SELECT 1 FROM timing_laps x WHERE x.team_id = tl.team_id AND x.telemetry_lap_id = tl.id)
					AND EXISTS (SELECT 1 FROM timing_laps x WHERE x.team_id = tl.team_id AND x.asset_id = tl.asset_id AND x.crossed_at > tl.end_at + INTERVAL ' . self::LEFT_MARGIN_S . ' SECOND)
					AND EXISTS (SELECT 1 FROM timing_laps x WHERE x.team_id = tl.team_id AND x.asset_id = tl.asset_id
						AND x.crossed_at BETWEEN tl.end_at - INTERVAL ' . intdiv(Timing::OFFICIAL_LIVE_MS, 1000) . ' SECOND AND tl.end_at))';
		// The newest PENDING_MAX, oldest first: laps that can't be placed yet don't keep new ones from filling.
		return array_reverse($this->s->all(
			'SELECT tl.*, ts.fuel_bridge_id FROM telemetry_laps tl JOIN telemetry_sessions ts ON ts.id = tl.session_id AND ts.team_id = tl.team_id
			 WHERE tl.team_id = :team_id AND tl.asset_id = :asset AND tl.partial = 0 AND tl.end_at >= :from
				AND NOT EXISTS (SELECT 1 FROM strategy_laps sl WHERE sl.team_id = tl.team_id AND sl.telemetry_lap_id = tl.id)' . $left . '
			 ORDER BY tl.end_at DESC LIMIT ' . self::PENDING_MAX,
			['asset' => $assetId, 'from' => self::dt($from)],
		));
	}

	/** How far past a lap's end (s) official timing's crossing shows it has gone past the lap, whatever the clock offset. */
	private const LEFT_MARGIN_S = 60;
	/** The most laps one batch re-tries. */
	public const PENDING_MAX = 60;

	/**
	 * Sheets of the car (fill on, following official timing: a Race Monitor
	 * race or a Red Mist event) while their planned session is on
	 * (Timing::sessionWindowMs()). Ends at the planned end, not the next sheet: laps must never wait for an official lap 1
	 * indefinitely, and by then lap 1 has come or never will. The end instant
	 * itself still holds (>=), unlike sessionWindowMs()'s half-open end.
	 */
	public function holdingPlans(string $assetId, ?string $planId = null): array {
		return $this->s->all(
			"SELECT sp.* FROM strategy_plans sp JOIN event_entries en ON en.id = sp.entry_id AND en.team_id = sp.team_id JOIN events e ON e.id = sp.event_id AND e.team_id = sp.team_id
			 WHERE sp.team_id = :team_id AND en.asset_id = :asset AND sp.telemetry_fill = 1 AND ((e.race_monitor_race IS NOT NULL AND e.race_monitor_race <> '') OR e.redmist_event > 0)
				AND sp.race_start_at IS NOT NULL AND sp.race_start_at <= DATE_ADD(UTC_TIMESTAMP(), INTERVAL " . intdiv(Timing::SESSION_MARGIN_MS, 1000) . " SECOND)
				AND DATE_ADD(sp.race_start_at, INTERVAL (sp.race_length_ms DIV 1000) + " . intdiv(Timing::SESSION_MARGIN_MS, 1000) . " SECOND) >= UTC_TIMESTAMP()"
				. ($planId === null ? '' : ' AND sp.id = :plan'),
			['asset' => $assetId] + ($planId === null ? [] : ['plan' => $planId]),
		);
	}

	/**
	 * Decide the laps the start gate held for this car, now that something may
	 * have changed (lap 1 came, the wait ran out, or more of the batch is in):
	 * in order, as they would have filled. Per sheet, in one transaction that
	 * starts by locking the plan row, as fill() does, so no lap fills between.
	 */
	public function releaseHeldForAsset(string $assetId, ?string $planId = null): array {
		$filled = [];
		foreach ($this->holdingPlans($assetId, $planId) as $plan) {
			// Nothing waiting: no lock, no re-judging.
			if ($this->pendingLaps($plan, $assetId) === []) {
				continue;
			}
			$filled = array_merge($filled, self::ingestTransaction($this->s, function () use ($plan, $assetId) {
				$locked = $this->s->one('SELECT * FROM strategy_plans WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $plan['id']]);
				$ids = [];
				foreach ($locked === null ? [] : $this->pendingLaps($locked, $assetId) as $lap) {
					if ($this->fill($lap, $assetId, $lap['bridge_id'] === $lap['fuel_bridge_id'])) {
						$ids[] = $lap['id'];
					}
				}
				return $ids;
			}));
		}
		return $filled;
	}

	/**
	 * Run $fn in the transaction a batch is stored in: READ COMMITTED, so its
	 * reads see what was committed meanwhile.
	 *
	 * MySQL refuses writes under READ COMMITTED when the binary log is on in
	 * STATEMENT format; then it stays REPEATABLE READ. Filling the run sheet
	 * is correct either way: it runs in its own transaction that starts by
	 * locking the plan row, so its reads (and REPEATABLE READ's snapshot,
	 * taken at the first plain read) come after every lap save before it.
	 */
	public static function ingestTransaction(Scope $s, callable $fn): mixed {
		$pdo = $s->db()->pdo();
		if (!$pdo->inTransaction() && self::readCommittedOk($s)) {
			$pdo->exec('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
		}
		return $s->transaction($fn);
	}

	private static ?bool $readCommittedOk = null;

	private static function readCommittedOk(Scope $s): bool {
		if (self::$readCommittedOk === null) {
			$vars = $s->db()->one('SELECT @@log_bin AS log_bin, @@binlog_format AS binlog_format');
			self::$readCommittedOk = self::readCommittedSafe((string) ($vars['log_bin'] ?? '0'), (string) ($vars['binlog_format'] ?? ''));
		}
		return self::$readCommittedOk;
	}

	/**
	 * Whether READ COMMITTED can write with this binary log setting. MIXED is
	 * fine: MySQL logs those statements row-based by itself.
	 */
	public static function readCommittedSafe(string $logBin, string $binlogFormat): bool {
		return !in_array(strtoupper($logBin), ['1', 'ON'], true) || strtoupper($binlogFormat) !== 'STATEMENT';
	}

	/**
	 * The podium-tap install whose fuel counts this session uses: the first
	 * one seen (claimed with a conditional UPDATE, so two laptops starting at
	 * once can't both win). Returns whether this batch's install is it;
	 * another one (a second laptop following the same car) is noted for the
	 * status line.
	 */
	private function pinBridge(array &$session, string $bridge): bool {
		if ($session['fuel_bridge_id'] === null) {
			$this->s->execute('UPDATE telemetry_sessions SET fuel_bridge_id = :b WHERE id = :id AND team_id = :team_id AND fuel_bridge_id IS NULL',
				['id' => $session['id'], 'b' => $bridge]);
			$session['fuel_bridge_id'] = $this->s->value('SELECT fuel_bridge_id FROM telemetry_sessions WHERE id = :id AND team_id = :team_id', ['id' => $session['id']]);
		}
		if ($session['fuel_bridge_id'] === $bridge) {
			return true;
		}
		$this->s->execute('UPDATE telemetry_sessions SET other_bridge_at = :now WHERE id = :id AND team_id = :team_id',
			['id' => $session['id'], 'now' => self::dt((int) floor(microtime(true) * 1000))]);
		return false;
	}

	/** Find or create the session row, applying a session item's details when there is one. */
	private function session(string $edId, ?array $item): array {
		$row = $this->s->one('SELECT * FROM telemetry_sessions WHERE team_id = :team_id AND podium_event_device_id = :ed', ['ed' => $edId]);
		$data = [];
		if ($item !== null) {
			$device = is_array($item['device'] ?? null) ? $item['device'] : [];
			$event = is_array($item['event'] ?? null) ? $item['event'] : [];
			$data = [
				'podium_device_id' => Convert::str($device['id'] ?? null, 64),
				'podium_streaming_key' => Convert::str($device['streamingKey'] ?? null, 64),
				'device_name' => Convert::str($device['name'] ?? null, 120),
				'event_name' => Convert::str($event['name'] ?? null, 160),
				'channels_json' => is_array($item['channels'] ?? null) ? json_encode($item['channels'], JSON_UNESCAPED_SLASHES) : null,
				'started_at' => Convert::isoToDt($item['start_time'] ?? null),
			];
		}
		if ($row === null) {
			$id = $this->s->insert('telemetry_sessions', $data + ['podium_event_device_id' => $edId], false);
			$row = $this->s->find('telemetry_sessions', $id);
		} elseif ($data) {
			$this->s->update('telemetry_sessions', $row['id'], $data, false);
			$row = array_merge($row, $data);
		}
		// Link to the car every time, so setting a car's Podium device later
		// (or moving the logger to another car) takes effect on the next batch.
		$assetId = $this->assetFor($row['podium_device_id'], $row['podium_streaming_key']);
		if ($assetId !== $row['asset_id'] && ($assetId !== null || $item !== null)) {
			$this->s->update('telemetry_sessions', $row['id'], ['asset_id' => $assetId], false);
			$row['asset_id'] = $assetId;
		}
		return $row;
	}

	private function assetFor(?string $deviceId, ?string $streamingKey): ?string {
		$candidates = array_values(array_filter([$deviceId, $streamingKey], fn ($v) => $v !== null && $v !== ''));
		if (!$candidates) {
			return null;
		}
		// Device id first: when the id and the streaming key match two
		// different cars, the id is the one Podium can't reuse.
		return $this->s->value(
			'SELECT id FROM assets WHERE team_id = :team_id AND podium_device IN (:a, :b) ORDER BY podium_device = :a DESC LIMIT 1',
			['a' => $candidates[0], 'b' => $candidates[1] ?? $candidates[0]],
		);
	}

	private function lastSampleMs(string $sessionId): ?int {
		$at = $this->s->value('SELECT MAX(at) FROM telemetry_samples WHERE team_id = :team_id AND session_id = :s', ['s' => $sessionId]);
		return $at === null ? null : self::dtToMs((string) $at);
	}

	/** How a flag period is shown; see migration 021. */
	public const FLAG_LEVELS = ['green', 'yellow', 'purple', 'red', 'black', 'white', 'checkered', 'blue', 'warn', 'info', 'none'];

	/** The FT200's own levels that are not a flag name in config/flags.json: they never make a lap a caution, and 'info' makes it green. */
	private const GREEN_EXTRA_LEVELS = ['info'];
	public const INCIDENT_EXTRA_LEVELS = ['warn'];
	/** A flag station's levels shown to the overlay's readers although no flag name in the table says them. */
	public const LOCAL_EXTRA_LEVELS = ['blue'];

	/** Full-track levels that make a lap a caution lap (Y; red and black make it R and B): the flag table's lapCaution kinds. */
	private static function cautionLevels(): array {
		return Flags::levels('lapCaution');
	}

	/** The levels that make a lap green: the flag table's lapGreen kinds, and 'info'. Anything else says nothing. */
	private static function greenLevels(): array {
		return [...Flags::levels('lapGreen'), ...self::GREEN_EXTRA_LEVELS];
	}

	/** Store the start of a flag period; false if the item is unusable. Re-sent starts are ignored. */
	private function flag(array $session, array $item): bool {
		$startMs = Convert::utcMs($item['start_utc'] ?? null);
		$scope = $item['scope'] ?? null;
		$state = $item['state'] ?? null;
		$level = $item['level'] ?? null;
		if ($startMs === null || !in_array($scope, ['track', 'car', 'device', 'local'], true)
			|| !is_string($state) || !preg_match('/^[a-z0-9_]{1,32}$/', $state) || !in_array($level, self::FLAG_LEVELS, true)) {
			return false;
		}
		$code = filter_var($item['code'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => -2147483648, 'max_range' => 2147483647]]);
		$this->s->execute(
			'INSERT IGNORE INTO telemetry_flags (session_id, scope, started_at, team_id, state, label, level, code)
			 VALUES (:session, :scope, :at, :team_id, :state, :label, :level, :code)',
			['session' => $session['id'], 'scope' => $scope, 'at' => self::dt($startMs), 'state' => $state,
				'label' => Convert::str($item['label'] ?? null, 80) ?? $state, 'level' => $level, 'code' => $code === false ? null : $code],
		);
		return true;
	}

	/**
	 * A session's flag periods, oldest first: each with start_ms and end_ms
	 * (when the next period of its scope started; null while it lasts). A
	 * period repeating the state before it (a bridge restart sends the
	 * current state again) is folded into that one.
	 *
	 * @param string[] $scopes
	 * @return list<array{scope: string, state: string, label: string, level: string, start_ms: int, end_ms: ?int}>
	 */
	public function flagPeriods(string $sessionId, array $scopes = ['track', 'car', 'device']): array {
		if (!$scopes) {
			return [];
		}
		$in = [];
		$params = ['s' => $sessionId];
		foreach (array_values($scopes) as $i => $scope) {
			$in[] = ":scope{$i}";
			$params["scope{$i}"] = $scope;
		}
		$rows = $this->s->all(
			'SELECT scope, state, label, level, started_at FROM telemetry_flags
			 WHERE team_id = :team_id AND session_id = :s AND scope IN (' . implode(', ', $in) . ') ORDER BY started_at, scope',
			$params,
		);
		$out = [];
		$open = [];   // scope => index in $out of its latest period
		foreach ($rows as $r) {
			$ms = self::dtToMs((string) $r['started_at']);
			$prev = $open[$r['scope']] ?? null;
			if ($prev !== null && $out[$prev]['state'] === $r['state']) {
				continue;
			}
			if ($prev !== null) {
				$out[$prev]['end_ms'] = $ms;
			}
			$open[$r['scope']] = count($out);
			$out[] = ['scope' => $r['scope'], 'state' => $r['state'], 'label' => $r['label'], 'level' => $r['level'], 'start_ms' => $ms, 'end_ms' => null];
		}
		return $out;
	}

	/**
	 * A lap's flag from the full-track periods over it: R when a red flag
	 * was out at any time in it (session stopped), else B for a black flag
	 * to every car; otherwise G or Y when it was one throughout, GY when it
	 * started green and saw a caution, YG when it started under caution and
	 * went green.
	 * Null when no period says (no flag data, or only "no flag" states).
	 *
	 * @param list<array{scope: string, level: string, start_ms: int, end_ms: ?int}> $periods
	 */
	public static function lapFlag(array $periods, int $startMs, int $endMs): ?string {
		$seen = [];
		$stopped = null;   // the Flags::lapStop of the stopping period seen (R or B): the lap is that whatever else it saw
		foreach ($periods as $p) {
			if ($p['scope'] !== 'track' || !self::overlaps($p, $startMs, $endMs)) {
				continue;
			}
			$stop = Flags::lapStop($p['level']);
			if ($stop !== null && ($stopped === null || $stop['rank'] < $stopped['rank'])) {
				$stopped = $stop;
			}
			if (in_array($p['level'], self::cautionLevels(), true)) {
				$seen[] = 'Y';
			} elseif (in_array($p['level'], self::greenLevels(), true)) {
				$seen[] = 'G';
			}
		}
		if ($stopped !== null) {
			return $stopped['letter'];
		}
		if (!$seen) {
			return null;
		}
		// A caution that came and went within the lap still makes it GY: not a green-flag lap.
		if (count(array_unique($seen)) === 1) {
			return $seen[0];
		}
		return $seen[0] === 'G' ? 'GY' : 'YG';
	}

	/** Whether a flag period was out at any time during [$startMs, $endMs). */
	public static function overlaps(array $period, int $startMs, int $endMs): bool {
		return $period['start_ms'] < $endMs && ($period['end_ms'] === null || $period['end_ms'] > $startMs);
	}

	/** Upsert one lap item; returns the stored row, or null if the item is unusable. */
	private function lap(array $session, array $item, string $bridge, bool $fuelBridge): ?array {
		$endMs = Convert::utcMs($item['end_utc'] ?? null);
		$lapNo = filter_var($item['lap'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 0, 'max_range' => 1_000_000]]);
		if ($endMs === null || $lapNo === false) {
			return null;
		}
		$startMs = Convert::utcMs($item['start_utc'] ?? null);
		$seconds = $item['lap_time_s'] ?? null;
		$lapMs = is_numeric($seconds) && $seconds > 0 && $seconds < 86400 ? (int) round($seconds * 1000) : null;
		$data = [
			'lap_no' => $lapNo,
			'lap_ms' => $lapMs,
			'lap_time_source' => Convert::str($item['lap_time_source'] ?? null, 10),
			'start_at' => $startMs === null ? null : self::dt($startMs),
			'end_at' => self::dt($endMs),
			'partial' => empty($item['partial']) ? 0 : 1,
			'laps_skipped' => max(0, min(1000, (int) ($item['laps_skipped'] ?? 0))),
			'fuel_json' => is_array($item['fuel'] ?? null) ? json_encode($item['fuel'], JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION) : null,
			'stats_json' => is_array($item['stats'] ?? null) ? json_encode($item['stats'], JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION) : null,
		];
		$existing = $this->s->one(
			'SELECT * FROM telemetry_laps WHERE team_id = :team_id AND session_id = :s AND end_at = :end',
			['s' => $session['id'], 'end' => $data['end_at']],
		);
		if ($existing !== null) {
			// Two laptops following one car send the same lap: the fuel
			// laptop's copy wins, so its fuel counts stay consistent lap to lap.
			if ($existing['bridge_id'] === $bridge || $fuelBridge) {
				$this->s->update('telemetry_laps', $existing['id'], $data + ['bridge_id' => $bridge], false);
				$existing = array_merge($existing, $data, ['bridge_id' => $bridge]);
			}
			return $existing + ['is_new' => false];
		}
		$id = $this->s->insert('telemetry_laps', $data + ['session_id' => $session['id'], 'asset_id' => $session['asset_id'], 'bridge_id' => $bridge], false);
		return $this->s->find('telemetry_laps', $id) + ['is_new' => true];
	}

	// ── Pit stops (Telemetry\PitStops) ──────────────────────────────────────────

	private function pitStop(array $session, array $item, string $bridge): bool {
		return (new PitStops($this->s))->pitStop($session, $item, $bridge);
	}

	private function dashReset(array $session, array $item): bool {
		return (new PitStops($this->s))->dashReset($session, $item);
	}

	public static function stopRowIndex(array $crossings, int $atMs): ?int {
		return PitStops::stopRowIndex($crossings, $atMs);
	}

	public function applyPitStops(string $assetId): void {
		(new PitStops($this->s))->applyPitStops($assetId);
	}

	public const STOP_WAITING_NOTE = PitStops::STOP_WAITING_NOTE;

	// ── Run sheet lap log (Telemetry\Fill) ──────────────────────────────────────

	public const LOGGER_SOURCE = Fill::LOGGER_SOURCE;

	public const TYPED_LAP_TIME_WINS = Fill::TYPED_LAP_TIME_WINS;

	public const DEFAULT_REFUELS_CHANNEL = Fill::DEFAULT_REFUELS_CHANNEL;

	public const PARTIAL_SKIP_S = Fill::PARTIAL_SKIP_S;

	public const DEFAULT_TRUSTED_CHANNEL = Fill::DEFAULT_TRUSTED_CHANNEL;

	public const DEFAULT_UNDONE_CHANNEL = Fill::DEFAULT_UNDONE_CHANNEL;

	public const REFUEL_NOTE = Fill::REFUEL_NOTE;

	public const PRESTART_REFUEL_NOTE = Fill::PRESTART_REFUEL_NOTE;

	public const REFUEL_MISSED_NOTE = Fill::REFUEL_MISSED_NOTE;

	public static function isAutoNote(string $segment): bool {
		return Fill::isAutoNote($segment);
	}

	private function fill(array $lap, string $assetId, bool $fuelOk): bool {
		return (new Fill($this->s))->fill($lap, $assetId, $fuelOk);
	}

	public static function fuelChannels(array $car): array {
		return Fill::fuelChannels($car);
	}

	public function fillPlanId(string $assetId, string $endAt, string $source = 'telemetry', ?string $eventId = null): ?string {
		return (new Fill($this->s))->fillPlanId($assetId, $endAt, $source, $eventId);
	}

	public static function eventCovers(array $event, string $zone, string $utc): bool {
		return Fill::eventCovers($event, $zone, $utc);
	}

	public function fillStrategy(array $lap, array $plan, array $fuel): bool {
		return (new Fill($this->s))->fillStrategy($lap, $plan, $fuel);
	}

	// ── Lap rows (Telemetry\LapRows) ────────────────────────────────────────────

	public static function reconcile(Scope $s, string $planId): void {
		LapRows::reconcile($s, $planId);
	}

	public const DASH_TELEMETRY = LapRows::DASH_TELEMETRY;

	public const DASH_TYPED = LapRows::DASH_TYPED;

	public static function dashSource(array $values, ?array $existing, string $by): array {
		return LapRows::dashSource($values, $existing, $by);
	}

	public static function write(Scope $s, string $table, string $id, array $data): void {
		LapRows::write($s, $table, $id, $data);
	}

	public static function lapTimeValues(?array $row, mixed $telemetryMs): array {
		return LapRows::lapTimeValues($row, $telemetryMs);
	}

	public static function lapTime(mixed $typed, mixed $telemetry): mixed {
		return LapRows::lapTime($typed, $telemetry);
	}

	public static function litres(mixed $value, ?string $unit): ?float {
		return LapRows::litres($value, $unit);
	}

	public static function keepFilled(array $row, array $existing, ?string $userId = null, ?int $pitSeen = null, ?string $flagSeen = null, ?float $dashSeen = null): array {
		return LapRows::keepFilled($row, $existing, $userId, $pitSeen, $flagSeen, $dashSeen);
	}

	public static function absorbTwin(Scope $s, string $planId, array $row, array &$absorbed): array {
		return LapRows::absorbTwin($s, $planId, $row, $absorbed);
	}

	// ── Logger data, live (Telemetry\Status) ────────────────────────────────────

	public static function liveColumns(Scope $s, array $plan): array {
		return Status::liveColumns($s, $plan);
	}

	public function liveLogger(array $plan, array $columns, int $afterMs): array {
		return (new Status($this->s))->liveLogger($plan, $columns, $afterMs);
	}

	public function statusForPlan(array $plan, ?int $nowMs = null): array {
		return (new Status($this->s))->statusForPlan($plan, $nowMs);
	}

	public const LIVE_FUEL_MAX_AGE_MS = Status::LIVE_FUEL_MAX_AGE_MS;

	public static function channelNames(?string $assetId): array {
		return Status::channelNames($assetId);
	}

	// ── Conversions (Telemetry\Convert) ───────────────────────────────────────

	public static function dt(int $ms): string {
		return Convert::dt($ms);
	}

	public static function nowDt(): string {
		return Convert::nowDt();
	}

	public static function dtToMs(string $dt): int {
		return Convert::dtToMs($dt);
	}
}
