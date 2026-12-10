<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Db;
use RaceWorks\Core\Scope;
use RaceWorks\Telemetry\Convert;
use RaceWorks\Telemetry\LapRows;

/**
 * A lap's flag (G, Y, GY, YG, R, B) from the track flags over it.
 *
 * Race Monitor's official flags (timing_flags, from the bridge) are the
 * primary source. The FT200's track flags (telemetry) fill the stretches of
 * time official data doesn't cover: Race Monitor down, no bridge, before the
 * first official flag, or after the session's last official line. Both are
 * read as track periods and judged by Telemetry::lapFlag().
 *
 * Official data covers a time from one flag's start to the next flag of the
 * same session. The session's last flag runs until the last official lap or
 * flag seen for that session plus GRACE_MS: the bridge only sends a flag when
 * it changes, so silence doesn't prove the flag held; two minutes is about a
 * lap, long enough that a car lapping under a steady flag stays covered, short
 * enough that a bridge that has died doesn't hide the FT200 for the rest of
 * the day.
 *
 * The FT200's Code 35 overrides an official green, white or yellow (Race Monitor doesn't show it).
 * The FT200's local (flag station) flags are never used here: they'd make
 * nearly every lap a caution lap.
 */
final class LapFlags {
	public const GRACE_MS = 120_000;
	/** The kind Code 35 is in the flag table: the FT200's purple. */
	private const CODE35 = 'code35';
	/** Official flags are looked for this far before a lap: the flag a lap started under. */
	private const LOOKBACK_MS = 86_400_000;

	public function __construct(private Scope $s) {
	}

	/**
	 * When official silence stops covering a session: GRACE_MS after the later of its last flag and its last lap. The one
	 * freshness rule for official flags, here and in Live (which also lets a flag that 'holds' stand until the next one).
	 */
	public static function seenUntil(int $lastFlagMs, ?int $lastLapMs): int {
		return max($lastFlagMs, $lastLapMs ?? 0) + self::GRACE_MS;
	}

	/** A Race Monitor flag name as a flag level (the flag table's); null for one we don't know (it says nothing). */
	public static function level(?string $raw): ?string {
		return Flags::level($raw);
	}

	/**
	 * Official track periods with the FT200's: the FT200's track periods are
	 * clipped to the time official periods don't cover. Other scopes pass through.
	 * One exception: Code 35 (the FT200's purple level) is a caution Race
	 * Monitor doesn't show, so it overrides an official green, white or yellow.
	 *
	 * @param list<array> $official periods with an end
	 * @param list<array> $ft200
	 * @return list<array> by start
	 */
	public static function merge(array $official, array $ft200): array {
		$code35 = array_values(array_filter($ft200, fn ($p) => $p['scope'] === 'track' && $p['level'] === Flags::prop(self::CODE35, 'level')));
		$kept = [];
		foreach ($official as $p) {
			array_push($kept, ...(in_array($p['level'], Flags::levelsYieldingTo(self::CODE35), true) ? self::clip($p, $code35) : [$p]));
		}
		$out = $kept;
		foreach ($ft200 as $p) {
			array_push($out, ...($p['scope'] === 'track' ? self::clip($p, $kept) : [$p]));
		}
		usort($out, fn ($x, $y) => $x['start_ms'] <=> $y['start_ms']);
		return $out;
	}

	/**
	 * The parts of a period outside the $cut periods (an open end is forever).
	 *
	 * @param list<array> $cut
	 * @return list<array>
	 */
	private static function clip(array $p, array $cut): array {
		usort($cut, fn ($x, $y) => $x['start_ms'] <=> $y['start_ms']);
		$out = [];
		$cursor = $p['start_ms'];
		$end = $p['end_ms'] ?? PHP_INT_MAX;
		foreach ($cut as $c) {
			$ce = $c['end_ms'] ?? PHP_INT_MAX;
			if ($ce <= $cursor || $c['start_ms'] >= $end) {
				continue;
			}
			if ($c['start_ms'] > $cursor) {
				$out[] = [...$p, 'start_ms' => $cursor, 'end_ms' => $c['start_ms']];
			}
			$cursor = max($cursor, $ce);
			if ($cursor >= $end) {
				return $out;
			}
		}
		$out[] = [...$p, 'start_ms' => $cursor, 'end_ms' => $p['end_ms']];
		return $out;
	}

	/**
	 * The official track periods of a Race Monitor race overlapping [$fromMs, $toMs]:
	 * each a flag from its start to the next flag of its session; a flag we
	 * don't know ends the one before it and covers nothing itself.
	 *
	 * @return list<array{scope: string, state: string, label: string, level: string, start_ms: int, end_ms: int}>
	 */
	public function officialPeriods(string $race, int $fromMs, int $toMs): array {
		$rows = $this->s->all(
			'SELECT session_key, flag, started_at FROM timing_flags
			 WHERE team_id = :team_id AND race = :race AND started_at <= :to AND started_at >= :from ORDER BY session_key, started_at',
			['race' => $race, 'to' => Convert::dt($toMs), 'from' => Convert::dt($fromMs - self::LOOKBACK_MS)],
		);
		if (!$rows) {
			return [];
		}
		// One session seen through both sources is one run of flags: a key that is any car's alias joins the session it names.
		$keep = [];
		foreach (array_unique(array_column($rows, 'session_key')) as $key) {
			$to = $this->s->value('SELECT session_key FROM timing_session_aliases WHERE team_id = :team_id AND alias_key = :k LIMIT 1', ['k' => $key]);
			$keep[$key] = $to === null ? $key : (string) $to;
		}
		$sessions = [];
		foreach ($rows as $r) {
			$sessions[$keep[$r['session_key']]][] = [$r['flag'], Convert::dtToMs((string) $r['started_at'])];
		}
		$out = [];
		foreach ($sessions as $key => $flags) {
			usort($flags, fn ($x, $y) => $x[1] <=> $y[1]);
			[$in, $keys] = Db::inList(array_merge([$key], array_keys($keep, $key, true)), 'k');
			$lap = $this->s->value('SELECT MAX(crossed_at) FROM timing_laps WHERE team_id = :team_id AND session_key IN (' . $in . ')', $keys);
			$seenUntil = self::seenUntil(end($flags)[1], $lap === null ? null : Convert::dtToMs((string) $lap));
			$prev = null;   // [state, start, level] of the period being built
			$periods = [];
			foreach ($flags as [$flag, $start]) {
				if ($prev !== null && $prev[0] === $flag) {
					continue;   // the same flag sent again
				}
				if ($prev !== null) {
					$periods[] = [...$prev, $start];
				}
				$prev = [$flag, $start, self::level($flag)];
			}
			$periods[] = [...$prev, $seenUntil];
			foreach ($periods as [$flag, $start, $level, $end]) {
				if ($level !== null && $start < $toMs && $end > $fromMs) {
					$out[] = ['scope' => 'track', 'state' => strtolower($flag), 'label' => $flag, 'level' => $level, 'start_ms' => $start, 'end_ms' => $end];
				}
			}
		}
		usort($out, fn ($x, $y) => $x['start_ms'] <=> $y['start_ms']);
		return $out;
	}

	/**
	 * A lap's flag for a run sheet: official flags of its event's Race Monitor
	 * race first, the FT200's track flags of the telemetry session $sessionId
	 * (if any) elsewhere. Null when neither says.
	 */
	public function forLap(array $plan, ?string $sessionId, int $startMs, int $endMs): ?string {
		$event = $this->s->one('SELECT race_monitor_race, redmist_event FROM events WHERE id = :id AND team_id = :team_id', ['id' => $plan['event_id']]);
		$race = $event ? Timing::raceKey($event) : null;
		$official = $race ? $this->officialPeriods((string) $race, $startMs, $endMs) : [];
		$ft200 = $sessionId === null ? [] : (new Telemetry($this->s))->flagPeriods($sessionId, ['track']);
		return Telemetry::lapFlag(self::merge($official, $ft200), $startMs, $endMs);
	}

	/**
	 * Judge again the rows of a run sheet that race control (not the crew)
	 * flagged, for laps ending after $sinceMs: official flags may have arrived
	 * since. A pace lap and a flag the crew set are left alone.
	 *
	 * @return int rows changed
	 */
	public function rejudge(string $planId, int $sinceMs): int {
		return count($this->rejudgeLaps($planId, $sinceMs, true));
	}

	/**
	 * The laps whose flag the race control data now says is another one, from $sinceMs on; written when
	 * $apply, else only listed (bin/rejudge-flags.php).
	 *
	 * Normally only the laps race control flagged (telemetry_flag = 1). $unjudged adds the laps no flag was ever found
	 * for, which keep the sheet's default G: that is the laps a table change reaches (a Code 60 the old words ignored).
	 * It cannot tell such a lap from one the crew set back to G, so only the operator's tool passes it.
	 *
	 * @return list<array{id: string, seq: int, from: string, to: string}>
	 */
	public function rejudgeLaps(string $planId, int $sinceMs, bool $apply, bool $unjudged = false): array {
		return Telemetry::ingestTransaction($this->s, function () use ($planId, $sinceMs, $apply, $unjudged) {
			$plan = $this->s->one('SELECT * FROM strategy_plans WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $planId]);
			if ($plan === null) {
				return [];
			}
			$rows = $this->s->all(
				"SELECT sl.id, sl.seq, sl.flag, tl.session_id, COALESCE(tl.start_at, DATE_SUB(tm.crossed_at, INTERVAL tm.lap_ms * 1000 MICROSECOND)) AS start_at,
					COALESCE(tl.end_at, tm.crossed_at) AS end_at
				 FROM strategy_laps sl
				 LEFT JOIN telemetry_laps tl ON tl.id = sl.telemetry_lap_id AND tl.team_id = sl.team_id
				 LEFT JOIN timing_laps tm ON tm.id = sl.timing_lap_id AND tm.team_id = sl.team_id
				 WHERE sl.team_id = :team_id AND sl.plan_id = :plan AND sl.deleted_at IS NULL AND sl.flag <> 'P' AND (sl.telemetry_flag = 1" . ($unjudged ? " OR sl.flag = 'G'" : '') . ")
					AND COALESCE(tl.end_at, tm.crossed_at) >= :since
				 ORDER BY sl.seq",
				['plan' => $planId, 'since' => Convert::dt($sinceMs)],
			);
			$changes = [];
			foreach ($rows as $r) {
				if ($r['start_at'] === null || $r['end_at'] === null) {
					continue;
				}
				$flag = $this->forLap($plan, $r['session_id'], Convert::dtToMs((string) $r['start_at']), Convert::dtToMs((string) $r['end_at']));
				if ($flag !== null && $flag !== $r['flag']) {
					$changes[] = ['id' => $r['id'], 'seq' => (int) $r['seq'], 'from' => $r['flag'], 'to' => $flag];
					if ($apply) {
						LapRows::write($this->s, 'strategy_laps', $r['id'], ['flag' => $flag, 'telemetry_flag' => 1]);
					}
				}
			}
			if ($apply && $changes) {
				Plans::touch($this->s, $planId);
			}
			return $changes;
		});
	}
}
