<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

/**
 * Whether a telemetry lap belongs on a run sheet yet: laps before the
 * session's start don't. The lap rolling off the grid, the formation lap and
 * the pace laps before the start are laps of the counter, not of the race;
 * filling them puts every real lap rows late. A race often starts under
 * yellow behind the pace car and those laps count, so the start is not the
 * green flag: it is where Race Monitor starts counting our car's laps.
 *
 * The start, best source first:
 *   1. Our car's official lap 1 for the sheet's Race Monitor session (the one
 *      whose lap 1 crossed nearest the scheduled start, within 3 hours; with
 *      no schedule, the session the sheet already follows). The telemetry lap
 *      paired with it (same crossing) is lap 1; laps that ended before it are
 *      skipped. Unpaired, its crossing on the telemetry clock (the car's usual
 *      clock offset) stands in, and laps ending more than the pairing window
 *      before it are skipped.
 *   2. The scheduled start, when the event has a Race Monitor race but lap 1
 *      hasn't come within 20 minutes of it (Race Monitor down, or the car
 *      never counted): laps that ended before it are skipped.
 *   3. The scheduled start, when the event has no Race Monitor race: laps that
 *      started before it (2 s tolerance) are skipped.
 * With none of them, nothing is known and laps fill as they always did.
 *
 * While the event follows a Race Monitor race and lap 1 hasn't arrived, laps
 * are held (see held()), not judged by the schedule: a late start would let
 * pace laps through. Telemetry::releaseHeldForAsset() decides them when lap 1
 * arrives (Timing::record), or on the next lap after the 20 minutes are up.
 * Official timing's laps aren't gated: Race Monitor only counts laps from the
 * start.
 */
final class StartGate {
	public const TOLERANCE_MS = 2000;
	private const OFFICIAL_WINDOW_MS = 10_800_000;
	/** Laps are held from this long before the scheduled start until this long after it. */
	public const HOLD_BEFORE_MS = 1_800_000;
	public const HOLD_AFTER_MS = 1_200_000;

	public function __construct(private Scope $s) {
	}

	/** The moment the lap was judged against when it must be skipped (it is before the start), else null. */
	public function skip(array $plan, array $lap): ?int {
		$end = Telemetry::dtToMs((string) $lap['end_at']);
		$scheduled = $plan['race_start_at'] ? Telemetry::dtToMs((string) $plan['race_start_at']) : null;
		$official = $this->officialStart($plan, $scheduled);
		if ($official !== null) {
			return $end < $official['ms'] - $official['tolerance'] ? $official['ms'] : null;
		}
		if ($scheduled === null) {
			return null;
		}
		if ($this->raceOf($plan)) {
			return $end < $scheduled ? $scheduled : null;
		}
		$start = $lap['start_at'] !== null ? Telemetry::dtToMs((string) $lap['start_at'])
			: ($lap['lap_ms'] !== null ? $end - (int) $lap['lap_ms'] : null);
		return $start !== null && $start < $scheduled - self::TOLERANCE_MS ? $scheduled : null;
	}

	/**
	 * Whether the lap waits for our official lap 1: the event follows a Race
	 * Monitor race, a start is scheduled, lap 1 hasn't been received, the lap
	 * ends from half an hour before the schedule on, and it is less than 20
	 * minutes after the scheduled start.
	 */
	public function held(array $plan, array $lap, ?int $nowMs = null): bool {
		$scheduled = $plan['race_start_at'] ? Telemetry::dtToMs((string) $plan['race_start_at']) : null;
		$now = $nowMs ?? (int) floor(microtime(true) * 1000);
		return $scheduled !== null && $now < $scheduled + self::HOLD_AFTER_MS
			&& Telemetry::dtToMs((string) $lap['end_at']) >= $scheduled - self::HOLD_BEFORE_MS
			&& $this->raceOf($plan) !== null
			&& $this->officialStart($plan, $scheduled) === null;
	}

	private function raceOf(array $plan): ?string {
		$race = $this->s->value('SELECT race_monitor_race FROM events WHERE id = :id AND team_id = :team_id', ['id' => $plan['event_id']]);
		return $race ? (string) $race : null;
	}

	/**
	 * Our car's official lap 1 for the sheet's session as a start on the
	 * telemetry clock: {ms, tolerance}, or null while it hasn't come.
	 */
	private function officialStart(array $plan, ?int $scheduled): ?array {
		$race = $this->raceOf($plan);
		$asset = $plan['entry_id'] ? $this->s->value('SELECT asset_id FROM event_entries WHERE id = :id AND team_id = :team_id', ['id' => $plan['entry_id']]) : null;
		if ($race === null || $asset === null) {
			return null;
		}
		$firsts = $this->s->all(
			"SELECT * FROM timing_laps WHERE team_id = :team_id AND asset_id = :asset AND lap_no = 1 AND session_key LIKE :like ORDER BY crossed_at",
			['asset' => $asset, 'like' => 'rm:' . $race . ':%'],
		);
		$lap = null;
		if ($scheduled !== null) {
			$bestD = self::OFFICIAL_WINDOW_MS + 1;
			foreach ($firsts as $f) {
				$d = abs(Telemetry::dtToMs((string) $f['crossed_at']) - $scheduled);
				if ($d < $bestD) {
					[$lap, $bestD] = [$f, $d];
				}
			}
		} else {
			$known = $plan['timing_session'] ?? $plan['timing_seen_session'] ?? null;
			foreach ($firsts as $f) {
				$lap = $f['session_key'] === $known ? $f : $lap;
			}
		}
		if ($lap === null) {
			return null;
		}
		if ($lap['telemetry_lap_id'] !== null) {
			$end = $this->s->value('SELECT end_at FROM telemetry_laps WHERE id = :id AND team_id = :team_id', ['id' => $lap['telemetry_lap_id']]);
			if ($end !== null) {
				return ['ms' => Telemetry::dtToMs((string) $end), 'tolerance' => 0];
			}
		}
		return ['ms' => Telemetry::dtToMs((string) $lap['crossed_at']) + (new Timing($this->s))->clockOffset($lap['asset_id'], $lap['crossed_at']), 'tolerance' => Timing::window((int) $lap['lap_ms'])];
	}
}
