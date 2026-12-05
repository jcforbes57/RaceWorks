<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

/**
 * Whether a telemetry lap belongs on a run sheet yet: only laps that start
 * at the session's green do. The grid lap, the formation and pace laps (the
 * counter ticks as the car rolls off the grid) start before it, and filling
 * them puts every real lap a row late.
 *
 * The green, best source first:
 *   1. Race Monitor's first official Green for the sheet's session (the
 *      bridge's official flags). The sheet's session is the one whose Green
 *      is nearest the scheduled green, within 3 hours; with no schedule, the
 *      session the sheet already follows.
 *   2. The FT200's first full-track green for the car, from half an hour
 *      before the scheduled green to two hours after it (without a schedule
 *      to anchor on, a restart's green mid-race would pass for the start).
 *   3. The scheduled green (the sheet's start time).
 * With none of them, nothing is known and laps fill as they always did.
 *
 * A lap starting up to 2 s before green still counts: the car's own crossing
 * of the line is read a moment either side of the flag.
 *
 * A lap that ends while the green isn't known yet is judged by the best
 * source then; it isn't held for the official Green to arrive.
 */
final class GreenGate {
	public const TOLERANCE_MS = 2000;
	private const OFFICIAL_WINDOW_MS = 10_800_000;
	private const FT200_BEFORE_MS = 1_800_000;
	private const FT200_AFTER_MS = 7_200_000;

	public function __construct(private Scope $s) {
	}

	/** The green the lap was judged against when it must be skipped (it started before it), else null. */
	public function skip(array $plan, array $lap): ?int {
		$start = $lap['start_at'] !== null ? Telemetry::dtToMs((string) $lap['start_at'])
			: ($lap['lap_ms'] !== null ? Telemetry::dtToMs((string) $lap['end_at']) - (int) $lap['lap_ms'] : null);
		if ($start === null) {
			return null;
		}
		$green = $this->greenMs($plan, $lap['session_id'] ?? null);
		return $green !== null && $start < $green - self::TOLERANCE_MS ? $green : null;
	}

	public function greenMs(array $plan, ?string $telemetrySessionId): ?int {
		$scheduled = $plan['race_start_at'] ? Telemetry::dtToMs((string) $plan['race_start_at']) : null;
		return $this->officialGreen($plan, $scheduled) ?? $this->ft200Green($telemetrySessionId, $scheduled) ?? $scheduled;
	}

	private function officialGreen(array $plan, ?int $scheduled): ?int {
		$race = $this->s->value('SELECT race_monitor_race FROM events WHERE id = :id AND team_id = :team_id', ['id' => $plan['event_id']]);
		if (!$race) {
			return null;
		}
		$greens = [];
		foreach ($this->s->all(
			"SELECT session_key, MIN(started_at) AS at FROM timing_flags WHERE team_id = :team_id AND race = :race AND flag = 'Green' GROUP BY session_key",
			['race' => $race],
		) as $r) {
			$greens[$r['session_key']] = Telemetry::dtToMs((string) $r['at']);
		}
		if ($scheduled === null) {
			return $greens[$plan['timing_session'] ?? $plan['timing_seen_session'] ?? ''] ?? null;
		}
		$near = array_filter($greens, fn ($g) => abs($g - $scheduled) <= self::OFFICIAL_WINDOW_MS);
		uasort($near, fn ($x, $y) => abs($x - $scheduled) <=> abs($y - $scheduled));
		return $near ? reset($near) : null;
	}

	private function ft200Green(?string $sessionId, ?int $scheduled): ?int {
		if ($sessionId === null || $scheduled === null) {
			return null;
		}
		foreach ((new Telemetry($this->s))->flagPeriods($sessionId, ['track']) as $p) {
			if ($p['level'] === 'green' && $p['start_ms'] >= $scheduled - self::FT200_BEFORE_MS && $p['start_ms'] <= $scheduled + self::FT200_AFTER_MS) {
				return $p['start_ms'];
			}
		}
		return null;
	}
}
