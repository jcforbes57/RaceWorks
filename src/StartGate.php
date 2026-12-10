<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;
use RaceWorks\Telemetry\Convert;

/**
 * Where a telemetry lap goes on a run sheet: laps before the session's start
 * are pre-start laps. The lap rolling off the grid, the formation lap and the
 * pace laps before the start burn fuel and wear the car, so they fill rows,
 * but as pace laps (flag P) ahead of lap 1: they are not race laps, and
 * counting them would put every real lap's number late. A race often starts
 * under yellow behind the pace car and those laps count, so the start is not
 * the green flag: it is where official timing starts counting our car's laps.
 *
 * Official timing is the event's Red Mist event and Race Monitor race, either
 * or both; a session's laps are kept under either source's key (Timing aliases
 * one to the other), so lap 1 is looked for under both.
 *
 * The start, best source first:
 *   1. Our car's official lap 1 for the sheet's own official session (the
 *      one it follows; with none yet, the lap 1 nearest the scheduled start,
 *      within 3 hours and not before half an hour ahead of it). The telemetry lap
 *      paired with it (same crossing) is lap 1; laps that ended before it are
 *      pre-start. Unpaired, its crossing on the telemetry clock (the car's usual
 *      clock offset) stands in, and laps ending more than the pairing window
 *      before it are pre-start.
 *   2. The scheduled start, when the event follows official timing but lap 1
 *      hasn't come and the wait is over (see held()): laps that ended before it
 *      are pre-start.
 *   3. The scheduled start, when the event follows no official timing: laps
 *      that started before it (2 s tolerance) are pre-start.
 * With none of them, nothing is known and laps fill as they always did.
 *
 * While the event follows official timing and lap 1 hasn't arrived, laps
 * are held (see held()), not judged by the schedule: a late start would let
 * pace laps through. Telemetry::releaseHeldForAsset() decides them when lap 1
 * arrives (Timing::record), on any telemetry batch once the wait is over.
 * Official timing's laps aren't gated: it only counts laps from the start.
 */
final class StartGate {
	public const TOLERANCE_MS = 2000;
	private const OFFICIAL_WINDOW_MS = 10_800_000;
	/** Laps are held from this long before the scheduled start until this long after it. */
	public const HOLD_BEFORE_MS = 1_800_000;
	public const HOLD_AFTER_MS = 1_200_000;
	private const SILENT_MS = 600_000;
	/** After the scheduled start, how long before a leader with 2 laps is taken to have started the race for real (2 laps and 5 minutes). */
	private const LEADER_AFTER_MS = 600_000;

	public function __construct(private Scope $s) {
	}

	/** The start the lap was judged against when it is a pre-start lap (its last lap is before the start), else null. */
	public function preStart(array $plan, array $lap): ?int {
		[$ref, $before] = $this->judge($plan, $lap);
		if ($ref === null) {
			return null;
		}
		// A single lap starts where the record says; of several, the last one starts a lap time before the end.
		$start = (int) ($lap['laps_skipped'] ?? 0) === 0 && $lap['start_at'] !== null ? Convert::dtToMs((string) $lap['start_at']) : $this->lastLapStart($lap);
		return $before($start, Convert::dtToMs((string) $lap['end_at'])) ? $ref : null;
	}

	/**
	 * How many of the laps a record covers beyond its last (laps_skipped: the
	 * bridge missed those crossings) are from before the start. Their times
	 * aren't known: the record's span before its last lap is shared equally.
	 */
	public function missedBefore(array $plan, array $lap): int {
		$missed = (int) ($lap['laps_skipped'] ?? 0);
		$last = $this->lastLapStart($lap);
		if ($missed < 1 || $last === null || $lap['start_at'] === null) {
			return 0;
		}
		[$ref, $before] = $this->judge($plan, $lap);
		if ($ref === null) {
			return 0;
		}
		$from = Convert::dtToMs((string) $lap['start_at']);
		$each = ($last - $from) / $missed;
		$n = 0;
		for ($i = 0; $i < $missed; $i++) {
			$n += $before((int) round($from + $i * $each), (int) round($from + ($i + 1) * $each)) ? 1 : 0;
		}
		return $n;
	}

	/** The start the lap is judged against, or null when none is known. */
	public function start(array $plan, array $lap): ?int {
		return $this->judge($plan, $lap)[0];
	}

	private function lastLapStart(array $lap): ?int {
		return $lap['lap_ms'] !== null ? Convert::dtToMs((string) $lap['end_at']) - (int) $lap['lap_ms'] : ($lap['start_at'] !== null ? Convert::dtToMs((string) $lap['start_at']) : null);
	}

	/**
	 * The start the sheet is judged by and how a lap (its start and end) is
	 * before it: [ref ms, fn(?int start, int end): bool], or [null, null].
	 */
	private function judge(array $plan, array $lap): array {
		$scheduled = $plan['race_start_at'] ? Convert::dtToMs((string) $plan['race_start_at']) : null;
		$official = $this->officialStart($plan, $scheduled);
		if ($official !== null) {
			return [$official['ms'], fn (?int $start, int $end) => $end < $official['ms'] - $official['tolerance']];
		}
		if ($scheduled === null) {
			return [null, null];
		}
		if ($this->followed($plan) !== null) {
			return [$scheduled, fn (?int $start, int $end) => $end < $scheduled];
		}
		return [$scheduled, fn (?int $start, int $end) => $start !== null && $start < $scheduled - self::TOLERANCE_MS];
	}

	/**
	 * Whether the lap waits for our official lap 1: the event follows official
	 * timing, a start is scheduled, lap 1 hasn't been received, and the lap
	 * ends from half an hour before the schedule on. The wait ends 20 minutes
	 * after the scheduled start if official timing has sent nothing for the
	 * event for 10 minutes (it is down, or the car never counted), and whatever
	 * it is sending, when the session is over.
	 */
	public function held(array $plan, array $lap, ?int $nowMs = null): bool {
		$scheduled = $plan['race_start_at'] ? Convert::dtToMs((string) $plan['race_start_at']) : null;
		$now = $nowMs ?? (int) floor(microtime(true) * 1000);
		$race = $this->followed($plan);
		if ($scheduled === null || $race === null || Convert::dtToMs((string) $lap['end_at']) < $scheduled - self::HOLD_BEFORE_MS || $this->officialStart($plan, $scheduled) !== null) {
			return false;
		}
		return !$this->waitOver($plan, $race, $scheduled, $now);
	}

	/** Whether the wait for lap 1 has ended by the schedule: official timing silent, the session over, or the leader well under way. */
	private function waitOver(array $plan, array $race, int $scheduled, int $now): bool {
		$over = $now >= $scheduled + self::HOLD_AFTER_MS && ($now >= $scheduled + (int) $plan['race_length_ms'] || $this->silent($race, $now));
		return $over || $this->leaderStarted($race, $scheduled, $now);
	}

	/**
	 * The earliest end time (ms) of a telemetry lap the start gate may have
	 * held: from half an hour before the schedule. Pre-start laps fill too, so
	 * this doesn't move once the start is decided; laps already on the sheet
	 * drop out of the pending list by themselves.
	 */
	public function pendingFrom(array $plan): int {
		return Convert::dtToMs((string) $plan['race_start_at']) - self::HOLD_BEFORE_MS;
	}

	/**
	 * Whether the race has clearly started without our car being scored: the
	 * bridge reports the session's leader (any car) with 2 laps, and ten minutes
	 * have passed since the scheduled start (a leader's 2 laps and 5 minutes
	 * more, at the earliest). A dead transponder or a wrong race number must not
	 * hold the sheet all race.
	 */
	private function leaderStarted(array $race, int $scheduled, int $nowMs): bool {
		if ($nowMs < $scheduled + self::LEADER_AFTER_MS) {
			return false;
		}
		foreach ($this->reports($race) as $m) {
			if (is_numeric($m['leader_laps'] ?? null) && (int) $m['leader_laps'] >= 2) {
				return true;
			}
		}
		return false;
	}

	/** True when the lap is no longer held only because the leader has started the race and we have no lap 1. */
	public function noOfficialLap(array $plan, ?int $nowMs = null): bool {
		$scheduled = $plan['race_start_at'] ? Convert::dtToMs((string) $plan['race_start_at']) : null;
		$race = $this->followed($plan);
		return $scheduled !== null && $race !== null && $this->officialStart($plan, $scheduled) === null
			&& $this->leaderStarted($race, $scheduled, $nowMs ?? (int) floor(microtime(true) * 1000));
	}

	/**
	 * The latest bridge reports' entries for the event's feeds, each with
	 * leader_laps and its last data as last_utc: the Race Monitor race's and
	 * the Red Mist event's.
	 */
	private function reports(array $race): array {
		$out = [];
		foreach ($this->s->column('SELECT report_json FROM bridge_reports WHERE team_id = :team_id AND reported_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 15 MINUTE)') as $json) {
			$report = json_decode((string) $json, true) ?: [];
			foreach ($report['race_monitor'] ?? [] as $m) {
				if (is_array($m) && $race['race'] !== null && (string) ($m['race'] ?? '') === $race['race']) {
					$out[] = ['leader_laps' => $m['leader_laps'] ?? null, 'last_utc' => $m['last_line_utc'] ?? null];
				}
			}
			foreach ($report['redmist'] ?? [] as $m) {
				if (is_array($m) && $race['redmist'] !== null && (int) ($m['event'] ?? 0) === $race['redmist']) {
					$out[] = ['leader_laps' => $m['leader_laps'] ?? null, 'last_utc' => $m['last_data_utc'] ?? null];
				}
			}
		}
		return $out;
	}

	/** Whether official timing has sent nothing for the event for 10 minutes: flags, our laps, or the bridge's own report of its feeds. */
	private function silent(array $race, int $nowMs): bool {
		$last = 0;
		$flag = $this->s->value('SELECT MAX(started_at) FROM timing_flags WHERE team_id = :team_id AND race = :race', ['race' => $race['key']]);
		[$where, $params] = $this->keysWhere($race);
		$lap = $this->s->value('SELECT MAX(crossed_at) FROM timing_laps WHERE team_id = :team_id AND ' . $where, $params);
		foreach ([$flag, $lap] as $at) {
			$last = $at === null ? $last : max($last, Convert::dtToMs((string) $at));
		}
		foreach ($this->reports($race) as $m) {
			if (is_numeric($m['last_utc'])) {
				$last = max($last, (int) $m['last_utc']);
			}
		}
		return $nowMs - $last >= self::SILENT_MS;
	}

	/**
	 * The official timing the sheet's event follows: {race: Race Monitor race
	 * or null, redmist: Red Mist event id or null, key: Timing::raceKey(), the
	 * key its flags are kept under}, or null when it follows none.
	 */
	private function followed(array $plan): ?array {
		$event = $this->s->one('SELECT race_monitor_race, redmist_event FROM events WHERE id = :id AND team_id = :team_id', ['id' => $plan['event_id']]);
		$key = $event === null ? null : Timing::raceKey($event);
		if ($key === null) {
			return null;
		}
		$race = trim((string) $event['race_monitor_race']);
		return ['race' => $race === '' ? null : $race, 'redmist' => (int) $event['redmist_event'] > 0 ? (int) $event['redmist_event'] : null, 'key' => $key];
	}

	/** SQL matching timing_laps.session_key to any of the event's official sessions, and its parameters. */
	private function keysWhere(array $race): array {
		$likes = [];
		if ($race['race'] !== null) {
			$likes['rm_like'] = 'rm:' . $race['race'] . ':%';
		}
		if ($race['redmist'] !== null) {
			$likes['redmist_like'] = 'redmist:' . $race['redmist'] . ':%';
		}
		return ['(' . implode(' OR ', array_map(fn ($k) => 'session_key LIKE :' . $k, array_keys($likes))) . ')', $likes];
	}

	/**
	 * Our car's official lap 1 for the sheet's session as a start on the
	 * telemetry clock: {ms, tolerance}, or null while it hasn't come.
	 */
	private function officialStart(array $plan, ?int $scheduled): ?array {
		$race = $this->followed($plan);
		$asset = $plan['entry_id'] ? $this->s->value('SELECT asset_id FROM event_entries WHERE id = :id AND team_id = :team_id', ['id' => $plan['entry_id']]) : null;
		if ($race === null || $asset === null) {
			return null;
		}
		[$where, $params] = $this->keysWhere($race);
		$firsts = $this->s->all(
			'SELECT * FROM timing_laps WHERE team_id = :team_id AND asset_id = :asset AND lap_no = 1 AND ' . $where . ' ORDER BY crossed_at',
			['asset' => $asset] + $params,
		);
		// The sheet's own session when it follows one; else the lap 1 nearest the scheduled start, from half an hour before it
		// (a warmup's or qualifying's lap 1 in the same race is not ours).
		$lap = null;
		$known = $plan['timing_session'] ?? $plan['timing_seen_session'] ?? null;
		if ($known !== null) {
			$timing = new Timing($this->s);
			$known = $timing->canonicalKey((string) $asset, (string) $known);
			foreach ($firsts as $f) {
				// A warmup noted as seen ends before the race: its lap 1 isn't ours.
				$early = $scheduled !== null && Convert::dtToMs((string) $f['crossed_at']) < $scheduled - self::HOLD_BEFORE_MS;
				$lap = $timing->canonicalKey((string) $asset, (string) $f['session_key']) === $known && !$early ? $f : $lap;
			}
		} elseif ($scheduled !== null) {
			$bestD = self::OFFICIAL_WINDOW_MS + 1;
			foreach ($firsts as $f) {
				$at = Convert::dtToMs((string) $f['crossed_at']);
				$d = abs($at - $scheduled);
				if ($at >= $scheduled - self::HOLD_BEFORE_MS && $d < $bestD) {
					[$lap, $bestD] = [$f, $d];
				}
			}
		}
		if ($lap === null) {
			return null;
		}
		if ($lap['telemetry_lap_id'] !== null) {
			$end = $this->s->value('SELECT end_at FROM telemetry_laps WHERE id = :id AND team_id = :team_id', ['id' => $lap['telemetry_lap_id']]);
			if ($end !== null) {
				return ['ms' => Convert::dtToMs((string) $end), 'tolerance' => 0];
			}
		}
		return ['ms' => Convert::dtToMs((string) $lap['crossed_at']) + (new Timing($this->s))->clockOffset($lap['asset_id'], $lap['crossed_at']), 'tolerance' => Timing::window((int) $lap['lap_ms'])];
	}
}
