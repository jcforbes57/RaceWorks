<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;
use RaceWorks\Telemetry\Convert;

/**
 * A track's shape for the live map: [lat, lon] points from one clean telemetry
 * lap, simplified to at most MAX_POINTS and kept per track (track_outlines).
 *
 * "Clean" is a lap the bridge saw whole (not partial, none skipped) by a car
 * entered in an event on this track, with enough GPS fixes to draw. The
 * fastest such laps are tried first. A try that finds nothing is recorded
 * too, so the next one waits RETRY_S instead of searching on every request.
 */
final class TrackOutline {
	public const MAX_POINTS = 400;
	public const MIN_POINTS = 40;
	public const RETRY_S = 300;
	private const MIN_LAP_MS = 20_000;
	private const TRIES = 5;

	/** The cached outline for a track, built first if there is none and the last try wasn't recent. @return list<array{0: float, 1: float}>|null */
	public static function forTrack(Scope $s, string $trackId, int $nowMs): ?array {
		$row = $s->one('SELECT outline_json, built_at FROM track_outlines WHERE ' . Tracks::childVisible() . ' AND track_id = :t', ['t' => $trackId]);
		if ($row !== null && $row['outline_json'] !== null) {
			return json_decode($row['outline_json'], true) ?: null;
		}
		if ($row !== null && strtotime($row['built_at'] . ' UTC') > intdiv($nowMs, 1000) - self::RETRY_S) {
			return null;
		}
		[$outline, $lapId] = self::build($s, $trackId);
		$s->execute(
			'INSERT INTO track_outlines (track_id, team_id, outline_json, source_lap_id, built_at) VALUES (:t, :team_id, :json, :lap, :at)
			 ON DUPLICATE KEY UPDATE outline_json = VALUES(outline_json), source_lap_id = VALUES(source_lap_id), built_at = VALUES(built_at)',
			['t' => $trackId, 'json' => $outline === null ? null : json_encode($outline), 'lap' => $lapId, 'at' => gmdate('Y-m-d H:i:s', intdiv($nowMs, 1000))],
		);
		return $outline;
	}

	/** @return array{0: ?list<array>, 1: ?string} the outline and the telemetry lap it came from */
	private static function build(Scope $s, string $trackId): array {
		$laps = $s->all(
			'SELECT DISTINCT tl.id, tl.session_id, tl.lap_ms, tl.start_at, tl.end_at FROM telemetry_laps tl
			 JOIN events e ON e.team_id = tl.team_id AND e.track_id = :t
			   AND tl.end_at >= DATE_SUB(e.start_date, INTERVAL 1 DAY) AND tl.end_at < DATE_ADD(e.end_date, INTERVAL 2 DAY)
			 JOIN event_entries en ON en.team_id = e.team_id AND en.event_id = e.id AND en.asset_id = tl.asset_id
			 WHERE tl.team_id = :team_id AND tl.partial = 0 AND tl.laps_skipped = 0 AND tl.lap_ms >= ' . self::MIN_LAP_MS . '
			 ORDER BY tl.lap_ms ASC LIMIT ' . self::TRIES,
			['t' => $trackId],
		);
		foreach ($laps as $lap) {
			$session = $s->one('SELECT channels_json FROM telemetry_sessions WHERE team_id = :team_id AND id = :id', ['id' => $lap['session_id']]);
			$ch = Live::channels(json_decode((string) ($session['channels_json'] ?? ''), true) ?: []);
			if ($ch['lat'] === null || $ch['lon'] === null) {
				continue;
			}
			$endMs = Time::dbMs((string) $lap['end_at']);
			$startMs = $lap['start_at'] !== null ? Time::dbMs((string) $lap['start_at']) : $endMs - (int) $lap['lap_ms'];
			$rows = $s->all(
				'SELECT data_json FROM telemetry_samples WHERE team_id = :team_id AND session_id = :s AND at >= :a AND at <= :b ORDER BY at',
				['s' => $lap['session_id'], 'a' => Convert::dt($startMs), 'b' => Convert::dt($endMs)],
			);
			$pts = [];
			foreach ($rows as $r) {
				$d = json_decode((string) $r['data_json'], true) ?: [];
				$fix = Live::fix($d[$ch['lat']] ?? null, $d[$ch['lon']] ?? null);
				if ($fix !== null) {
					$pts[] = $fix;
				}
			}
			if (count($pts) >= self::MIN_POINTS) {
				return [self::simplify($pts, self::MAX_POINTS), $lap['id']];
			}
		}
		return [null, null];
	}

	/**
	 * Ramer-Douglas-Peucker with the tolerance raised until at most $max points
	 * remain; the lap's start and end are always kept. Points are rounded to 5
	 * decimals (about a metre).
	 *
	 * @param list<array{0: float, 1: float}> $pts
	 * @return list<array{0: float, 1: float}>
	 */
	public static function simplify(array $pts, int $max): array {
		$n = count($pts);
		if ($n > $max) {
			$k = cos(deg2rad($pts[intdiv($n, 2)][0]));
			$eps = 2e-6;
			do {
				$keep = self::rdp($pts, $eps, $k);
				$eps *= 1.5;
			} while (count($keep) > $max);
			$pts = array_values(array_intersect_key($pts, array_flip($keep)));
		}
		return array_map(fn ($p) => [round($p[0], 5), round($p[1], 5)], $pts);
	}

	/** Indexes of the points kept (iterative, so a long lap can't exhaust the stack). @return list<int> */
	private static function rdp(array $pts, float $eps, float $k): array {
		$last = count($pts) - 1;
		$keep = [0 => true, $last => true];
		$stack = [[0, $last]];
		while ($stack) {
			[$a, $b] = array_pop($stack);
			$maxD = 0.0;
			$at = null;
			for ($i = $a + 1; $i < $b; $i++) {
				$d = self::distance($pts[$i], $pts[$a], $pts[$b], $k);
				if ($d > $maxD) {
					$maxD = $d;
					$at = $i;
				}
			}
			if ($at !== null && $maxD > $eps) {
				$keep[$at] = true;
				$stack[] = [$a, $at];
				$stack[] = [$at, $b];
			}
		}
		ksort($keep);
		return array_keys($keep);
	}

	/** Distance in degrees from p to the segment a-b, longitude scaled by $k = cos(latitude). */
	private static function distance(array $p, array $a, array $b, float $k): float {
		$ax = $a[1] * $k;
		$ay = $a[0];
		$dx = $b[1] * $k - $ax;
		$dy = $b[0] - $ay;
		$px = $p[1] * $k - $ax;
		$py = $p[0] - $ay;
		$len2 = $dx * $dx + $dy * $dy;
		$t = $len2 > 0 ? max(0.0, min(1.0, ($px * $dx + $py * $dy) / $len2)) : 0.0;
		return hypot($px - $t * $dx, $py - $t * $dy);
	}
}
