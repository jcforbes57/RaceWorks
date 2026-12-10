<?php
declare(strict_types=1);

namespace RaceWorks\Telemetry;

use RaceWorks\Bridge;
use RaceWorks\Core\Scope;
use RaceWorks\Flags;
use RaceWorks\FuelCommands;
use RaceWorks\StartGate;
use RaceWorks\Telemetry;
use RaceWorks\Timing;

/** What a run sheet shows of the car's telemetry: the live logger columns, the feed's status, live fuel and flags. */
final class Status {
	public function __construct(private Scope $s) {
	}

	/**
	 * Columns the Logger data page offers for a sheet fed by telemetry: each
	 * channel in the car's latest session, as its per-lap average plus
	 * "<channel> min" and "<channel> max".
	 *
	 * @return string[]
	 */
	public static function liveColumns(Scope $s, array $plan): array {
		$json = $plan['entry_id'] ? $s->value(
			'SELECT ts.channels_json FROM telemetry_sessions ts JOIN event_entries en ON en.asset_id = ts.asset_id AND en.team_id = ts.team_id
			 WHERE ts.team_id = :team_id AND en.id = :entry AND ts.channels_json IS NOT NULL ORDER BY ts.last_seen_at DESC LIMIT 1',
			['entry' => $plan['entry_id']],
		) : null;
		$columns = [];
		foreach (array_column(json_decode((string) $json, true) ?: [], 'name') as $name) {
			if (is_string($name) && !in_array($name, Fill::NOT_LOGGER_CHANNELS, true)) {
				array_push($columns, $name, $name . ' min', $name . ' max');
			}
		}
		return $columns;
	}

	/**
	 * Per-lap values of the chosen columns for the laps this sheet's rows
	 * were filled from, read from the telemetry laps (nothing is stored for
	 * it). Only laps that ended after $afterMs, so an open sheet gets new
	 * laps without the whole table each time. Keyed by telemetry lap id,
	 * which the sheet's rows carry; a value the lap doesn't have is null.
	 *
	 * @param string[] $columns
	 * @return array{laps: array<string, array<string, ?float>>, cursor: int}
	 */
	public function liveLogger(array $plan, array $columns, int $afterMs): array {
		$select = [];
		$params = ['plan' => $plan['id'], 'after' => Telemetry::dt(max(0, $afterMs))];
		$keys = [];
		foreach (array_values($columns) as $i => $col) {
			$stat = 'avg';
			$channel = $col;
			if (preg_match('/^(.+) (min|max)$/', $col, $m)) {
				[$channel, $stat] = [$m[1], $m[2]];
			}
			if (!preg_match('/^[A-Za-z0-9_.\-]{1,60}$/', $channel)) {
				continue;
			}
			$select[] = "JSON_EXTRACT(tl.stats_json, :p{$i}) AS c{$i}";
			$params["p{$i}"] = '$."' . $channel . '".' . $stat;
			$keys["c{$i}"] = $col;
		}
		$rows = $this->s->all(
			'SELECT tl.id, tl.end_at' . ($select ? ', ' . implode(', ', $select) : '') . '
			 FROM strategy_laps sl JOIN telemetry_laps tl ON tl.id = sl.telemetry_lap_id AND tl.team_id = sl.team_id
			 WHERE sl.team_id = :team_id AND sl.plan_id = :plan AND sl.deleted_at IS NULL AND tl.end_at > :after
			 ORDER BY tl.end_at',
			$params,
		);
		$laps = [];
		$cursor = $afterMs;
		foreach ($rows as $r) {
			$values = [];
			foreach ($keys as $alias => $col) {
				$values[$col] = is_numeric($r[$alias]) ? (float) $r[$alias] : null;
			}
			$laps[$r['id']] = $values;
			$cursor = max($cursor, Telemetry::dtToMs((string) $r['end_at']));
		}
		return ['laps' => $laps, 'cursor' => $cursor];
	}

	/**
	 * What the run sheet shows about its car: is telemetry arriving, the last
	 * lap, and anything holding the fill back. hidden = the car has no
	 * Podium device and fill is off, so there's nothing to show.
	 */
	public function statusForPlan(array $plan, ?int $nowMs = null): array {
		$status = [
			'hidden' => false,
			'fill' => (bool) $plan['telemetry_fill'],
			'car' => null,
			'linked' => false,
			'last_seen_at' => null,
			'last_lap' => null,
			'logger_import' => null,
			'fuel_untrusted' => false,
			'live_fuel' => null,
			'second_bridge' => false,
			'alarm' => null,
			'pre_start' => null,
			'held' => 0,
			'no_official_lap' => null,
			'fuel_commands' => [],
			'flags' => null,
			'incidents' => [],
		];
		$car = $plan['entry_id'] ? $this->s->one(
			'SELECT a.id, a.nickname, a.podium_device, a.podium_fuel_used_channel, a.podium_fuel_used_unit, a.podium_fuel_refuels_channel, a.podium_fuel_trusted_channel, en.race_number FROM event_entries en JOIN assets a ON a.id = en.asset_id
			 WHERE en.id = :entry AND en.team_id = :team_id',
			['entry' => $plan['entry_id']],
		) : null;
		$status['linked'] = $car !== null && $car['podium_device'] !== null && $car['podium_device'] !== '';
		if (!$status['linked'] && !$status['fill']) {
			return ['hidden' => true] + $status;
		}
		$source = $this->s->value('SELECT source_name FROM strategy_logger WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $plan['id']]);
		$status['logger_import'] = $source;
		if ($car === null) {
			return $status;
		}
		$status['car'] = $car['nickname'];
		$status['alarm'] = (new Bridge($this->s))->alarmFor($car['id']);
		$status['fuel_commands'] = FuelCommands::recent($this->s, $car['id']);
		// A sheet with a start time shows only laps, fuel and flags from its own
		// time (Timing::shownWindowMs()): the car's telemetry session can span
		// a weekend of sheets. last_seen_at stays the car's latest, so the
		// crew can see the bridge is up before the session.
		$nowMs ??= (int) floor(microtime(true) * 1000);
		$window = Timing::shownWindowMs($this->s, $plan);
		$windowSql = $window === null ? '' : ' AND end_at >= :from' . ($window[1] === null ? '' : ' AND end_at < :to');
		$windowParams = $window === null ? [] : ['from' => Telemetry::dt($window[0])] + ($window[1] === null ? [] : ['to' => Telemetry::dt($window[1])]);
		$past = $window !== null && $window[1] !== null && $nowMs >= $window[1];
		// Once the car's next sheet has taken over: the telemetry session of the car's last lap in this sheet's time, not a later one.
		$lapSession = $past ? $this->s->value(
			'SELECT session_id FROM telemetry_laps WHERE team_id = :team_id AND asset_id = :asset' . $windowSql . ' ORDER BY end_at DESC LIMIT 1',
			['asset' => $car['id']] + $windowParams,
		) : null;
		$session = ($lapSession !== null ? $this->s->one(
			'SELECT id, last_seen_at, other_bridge_at FROM telemetry_sessions WHERE team_id = :team_id AND id = :id',
			['id' => $lapSession],
		) : null) ?? $this->s->one(
			'SELECT id, last_seen_at, other_bridge_at FROM telemetry_sessions WHERE team_id = :team_id AND asset_id = :asset
			 ORDER BY last_seen_at DESC LIMIT 1',
			['asset' => $car['id']],
		);
		if ($session !== null) {
			$status['last_seen_at'] = $session['last_seen_at'];
			$status['second_bridge'] = $session['other_bridge_at'] !== null;
			$last = $this->s->one(
				'SELECT lap_no, lap_ms, start_at, end_at, session_id, partial, stats_json FROM telemetry_laps WHERE team_id = :team_id AND session_id = :s'
				. $windowSql . ' ORDER BY end_at DESC LIMIT 1',
				['s' => $session['id']] + $windowParams,
			);
			$lapStats = $last === null ? [] : (json_decode((string) $last['stats_json'], true) ?: []);
			if ($last !== null) {
				// Dash used is waiting for a trusted count (after an outage or restart: the next refuel).
				if ($car['podium_fuel_used_channel']) {
					$trust = $lapStats[Telemetry::fuelChannels($car)['trusted']]['last'] ?? null;
					$status['fuel_untrusted'] = !is_numeric($trust) || (float) $trust !== 1.0;
				}
				unset($last['stats_json']);
				// Why the last lap is a pace row: it is from before the start.
				$green = $status['fill'] && (int) $last['partial'] === 0 ? (new StartGate($this->s))->preStart($plan, $last) : null;
				$status['pre_start'] = $green === null ? null : ['lap' => (int) $last['lap_no'], 'start_ms' => $green];
				unset($last['start_at'], $last['session_id'], $last['partial']);
			}
			$status['last_lap'] = $last;
			$status['live_fuel'] = $window !== null && ($nowMs < $window[0] || $past) ? null : $this->liveFuel($session['id'], $car, $lapStats, $nowMs);
			[$status['flags'], $status['incidents']] = $this->flagStatus($session['id'], $plan['id'], $window);
			if ($status['fill'] && $plan['race_start_at']) {
				$gate = new StartGate($this->s);
				$status['no_official_lap'] = $gate->noOfficialLap($plan) ? (string) ($car['race_number'] ?? '') : null;
				$status['held'] = count(array_filter((new Telemetry($this->s))->pendingLaps($plan, $car['id']), fn ($l) => $gate->held($plan, $l)));
			}
		}
		return $status;
	}

	/** A live fuel sample older than this (ms) is not shown: the car's fuel now is unknown. */
	public const LIVE_FUEL_MAX_AGE_MS = 60000;

	/**
	 * The session's newest sample's fuel channels, for the readout between lap
	 * crossings: {utc, used_l, refuels, trusted, lap_refuels}. lap_refuels is
	 * the refuel count at the end of the newest lap, so a higher count in the
	 * sample is a refuel the lap rows haven't reached. Null when the car has
	 * no fuel channel, the sample is older than LIVE_FUEL_MAX_AGE_MS, or it
	 * lacks any of the three channels.
	 *
	 * @param array<string, mixed> $lapStats the newest lap's channel stats
	 */
	private function liveFuel(string $sessionId, array $car, array $lapStats, int $nowMs): ?array {
		$ch = Telemetry::fuelChannels($car);
		if ($ch['used'] === null) {
			return null;
		}
		$row = $this->s->one(
			'SELECT at, data_json FROM telemetry_samples WHERE team_id = :team_id AND session_id = :s ORDER BY at DESC LIMIT 1',
			['s' => $sessionId],
		);
		if ($row === null || $nowMs - Telemetry::dtToMs((string) $row['at']) > self::LIVE_FUEL_MAX_AGE_MS) {
			return null;
		}
		$data = json_decode((string) $row['data_json'], true) ?: [];
		$used = Telemetry::litres($data[$ch['used']] ?? null, $ch['unit']);
		if ($used === null || !is_numeric($data[$ch['refuels']] ?? null) || !is_numeric($data[$ch['trusted']] ?? null)) {
			return null;
		}
		$lapRefuels = $lapStats[$ch['refuels']]['last'] ?? null;
		return [
			'utc' => (string) $row['at'],
			'used_l' => $used,
			'refuels' => (int) $data[$ch['refuels']],
			'trusted' => (int) $data[$ch['trusted']],
			'lap_refuels' => is_numeric($lapRefuels) ? (int) $lapRefuels : null,
		];
	}

	/** Levels that count as an incident in the sheet's flag log. */
	private static function incidentLevels(): array {
		return [...Flags::levels('lapCaution'), ...Telemetry::INCIDENT_EXTRA_LEVELS];
	}

	/**
	 * What the run sheet shows of race control's flags: the current period of
	 * each scope (null with no flag data at all), and the incidents, newest
	 * first, each with the sheet's laps it covered (first and last seq).
	 * With $window (Timing::shownWindowMs()), only what belongs to the
	 * sheet's time: the car's telemetry session can span a whole weekend of
	 * races. Incidents are the periods that started in it. The current flag
	 * may also be one still out from shortly before it (started within
	 * Timing::SESSION_MARGIN_MS of its start), never an older one: the last
	 * race's final red, with nothing after it, is no flag for this sheet
	 * until race control's next change.
	 *
	 * @param ?array{0: int, 1: ?int} $window
	 * @return array{0: ?array, 1: list<array>}
	 */
	private function flagStatus(string $sessionId, string $planId, ?array $window): array {
		$periods = (new Telemetry($this->s))->flagPeriods($sessionId, ['track', 'car', 'device', 'local']);
		if ($window !== null) {
			$carryFrom = $window[0] - Timing::SESSION_MARGIN_MS;
			$periods = array_values(array_filter($periods, fn ($p) => $p['start_ms'] >= $carryFrom && Telemetry::overlaps($p, $window[0], $window[1] ?? PHP_INT_MAX)));
		}
		if (!$periods) {
			return [null, []];
		}
		$current = ['track' => null, 'car' => null, 'device' => null, 'local' => null];
		foreach ($periods as $p) {
			$current[$p['scope']] = $p;
		}
		$laps = $this->s->all(
			'SELECT sl.seq, tl.start_at, tl.end_at FROM strategy_laps sl JOIN telemetry_laps tl ON tl.id = sl.telemetry_lap_id
			 WHERE sl.team_id = :team_id AND sl.plan_id = :plan AND sl.deleted_at IS NULL AND tl.session_id = :s AND tl.start_at IS NOT NULL ORDER BY sl.seq',
			['plan' => $planId, 's' => $sessionId],
		);
		foreach ($laps as &$l) {
			$l = [(int) $l['seq'], Telemetry::dtToMs((string) $l['start_at']), Telemetry::dtToMs((string) $l['end_at'])];
		}
		unset($l);
		$incidents = [];
		foreach (array_reverse($periods) as $p) {
			if (!in_array($p['level'], self::incidentLevels(), true) || ($window !== null && $p['start_ms'] < $window[0])) {
				continue;
			}
			$from = $to = null;
			foreach ($laps as [$seq, $ls, $le]) {
				if (Telemetry::overlaps($p, $ls, $le)) {
					$from ??= $seq;
					$to = $seq;
				}
			}
			$incidents[] = $p + ['laps' => $from === null ? null : [$from, $to]];
			if (count($incidents) >= 200) {
				break;
			}
		}
		return [$current, $incidents];
	}

	/** Channel names from the car's latest telemetry session, for the car form's suggestions. */
	public static function channelNames(?string $assetId): array {
		if ($assetId === null) {
			return [];
		}
		$json = scope()->value(
			'SELECT channels_json FROM telemetry_sessions WHERE team_id = :team_id AND asset_id = :asset AND channels_json IS NOT NULL
			 ORDER BY last_seen_at DESC LIMIT 1',
			['asset' => $assetId],
		);
		$names = array_column(json_decode((string) $json, true) ?: [], 'name');
		return array_values(array_filter($names, 'is_string'));
	}
}
