<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;
use RaceWorks\Telemetry\Convert;

/**
 * Our car's speed round the lap at a track, from its own logged laps: what the
 * maps run every car's dot on between fixes (public/js/map-anim-core.js), so a
 * dot brakes into the corners where our car brakes. Without it they use a
 * model from the outline's corners (TrackMapCore.cornerSpeeds).
 *
 * The laps are our car's fastest clean ones at the track and layout (an event
 * naming no layout runs the track's default; whole, none skipped,
 * within GREEN of the fastest: green laps, not caution or pit laps). Each fix
 * is placed on the map's outline (TrackMap::outlineFor), so the profile lines
 * up with the fractions the maps use, and the speeds are spread over BUCKETS
 * equal steps of the lap, linear between fixes; the laps are averaged. Kept per
 * track and car in the cache directory for KEEP_S.
 */
final class SpeedProfile {
	public const BUCKETS = 200;
	/** At most this many laps are averaged. */
	public const LAPS = 8;
	/** A lap slower than this times the fastest is not a green lap. */
	public const GREEN = 1.07;
	public const KEEP_S = 600;
	private const MIN_LAP_MS = 20_000;
	private const MIN_FIXES = 20;
	/** A lap with fixes further apart than this on average misses the corners' slowest points: not used. */
	public const MAX_SPACING_M = 60;
	/** Laps must reach this share of the buckets between them. */
	private const MIN_COVER = 0.5;
	private const MPS_PER_MPH = 0.44704;

	/** Tests point this elsewhere. */
	public static ?string $cacheDir = null;

	/**
	 * The profile for a plan's car at its event's track: BUCKETS speeds in m/s from the line, or null with no
	 * clean lap logged there. @return list<float>|null
	 */
	public static function forPlan(Scope $s, array $plan, int $nowMs): ?array {
		$here = $s->one(
			'SELECT COALESCE(e.track_id, tl.track_id) AS track_id, ' . TrackMap::EVENT_LAYOUT_SQL . ' AS layout_id
			 FROM events e LEFT JOIN track_layouts tl ON tl.id = e.layout_id WHERE e.team_id = :team_id AND e.id = :id',
			['id' => $plan['event_id']],
		);
		$trackId = $here['track_id'] ?? null;
		$layoutId = $here['layout_id'] ?? null;
		$assetId = $plan['entry_id'] ? $s->value('SELECT asset_id FROM event_entries WHERE team_id = :team_id AND id = :id', ['id' => $plan['entry_id']]) : null;
		if (!$trackId || !$assetId) {
			return null;
		}
		$key = fn ($id) => preg_replace('/[^a-f0-9-]/', '', (string) $id);
		$file = (self::$cacheDir ?? RW_ROOT . '/storage/cache') . '/speed-profile-' . $key($trackId) . '-' . $key($layoutId) . '-' . $key($assetId) . '.json';
		$kept = is_file($file) ? json_decode((string) @file_get_contents($file), true) : null;
		if (is_array($kept) && ($kept['at'] ?? 0) > intdiv($nowMs, 1000) - self::KEEP_S) {
			return $kept['speeds'];
		}
		$track = $s->one('SELECT id, name, short_name FROM tracks t WHERE ' . \RaceWorks\Tracks::visible() . ' AND t.id = :t', ['t' => $trackId]);
		[$outline] = TrackMap::outlineFor($s, $track, null, $nowMs);
		$speeds = $outline === null ? null : self::fromLaps(self::laps($s, (string) $trackId, $layoutId === null ? null : (string) $layoutId, (string) $assetId), $outline);
		if (is_dir(dirname($file)) || @mkdir(dirname($file), 0775, true)) {
			$tmp = $file . '.' . getmypid();
			if (@file_put_contents($tmp, json_encode(['at' => intdiv($nowMs, 1000), 'speeds' => $speeds])) !== false) {
				@rename($tmp, $file);
			}
		}
		return $speeds;
	}

	/**
	 * Each clean green lap's fixes: [lat, lon, ms, speed m/s or null].
	 *
	 * @return list<list<array{0: float, 1: float, 2: int, 3: ?float}>>
	 */
	private static function laps(Scope $s, string $trackId, ?string $layoutId, string $assetId): array {
		$laps = $s->all(
			'SELECT DISTINCT tl.id, tl.session_id, tl.lap_ms, tl.start_at, tl.end_at FROM telemetry_laps tl
			 JOIN events e ON e.team_id = tl.team_id
			   AND tl.end_at >= DATE_SUB(e.start_date, INTERVAL 1 DAY) AND tl.end_at < DATE_ADD(e.end_date, INTERVAL 2 DAY)
			 LEFT JOIN track_layouts lay ON lay.id = e.layout_id
			 WHERE tl.team_id = :team_id AND tl.asset_id = :a AND tl.partial = 0 AND tl.laps_skipped = 0 AND tl.lap_ms >= ' . self::MIN_LAP_MS . '
			   AND COALESCE(e.track_id, lay.track_id) = :t AND ' . TrackMap::EVENT_LAYOUT_SQL . ' <=> :layout
			 ORDER BY tl.lap_ms ASC LIMIT ' . self::LAPS,
			['t' => $trackId, 'layout' => $layoutId, 'a' => $assetId],
		);
		$out = [];
		$channels = [];
		foreach ($laps as $lap) {
			if ((int) $lap['lap_ms'] > self::GREEN * (int) $laps[0]['lap_ms']) {
				break;
			}
			$sid = $lap['session_id'];
			if (!isset($channels[$sid])) {
				$session = $s->one('SELECT channels_json FROM telemetry_sessions WHERE team_id = :team_id AND id = :id', ['id' => $sid]);
				$channels[$sid] = Live::channels(json_decode((string) ($session['channels_json'] ?? ''), true) ?: []);
			}
			$ch = $channels[$sid];
			if ($ch['lat'] === null || $ch['lon'] === null) {
				continue;
			}
			$endMs = Time::dbMs((string) $lap['end_at']);
			$startMs = $lap['start_at'] !== null ? Time::dbMs((string) $lap['start_at']) : $endMs - (int) $lap['lap_ms'];
			$rows = $s->all(
				'SELECT at, data_json FROM telemetry_samples WHERE team_id = :team_id AND session_id = :s AND at >= :a AND at <= :b ORDER BY at',
				['s' => $sid, 'a' => Convert::dt($startMs), 'b' => Convert::dt($endMs)],
			);
			$fixes = [];
			foreach ($rows as $r) {
				$d = json_decode((string) $r['data_json'], true) ?: [];
				$fix = Live::fix($d[$ch['lat']] ?? null, $d[$ch['lon']] ?? null);
				if ($fix !== null) {
					$v = $ch['speed'] !== null && is_numeric($d[$ch['speed']] ?? null) ? (float) $d[$ch['speed']] * $ch['speed_to_mph'] * self::MPS_PER_MPH : null;
					$fixes[] = [$fix[0], $fix[1], Time::dbMs((string) $r['at']), $v];
				}
			}
			$out[] = $fixes;
		}
		return $out;
	}

	/**
	 * BUCKETS speeds (m/s, one decimal) averaged over laps and smoothed, or null when the laps cover under
	 * MIN_COVER of the lap. A lap with too few fixes for its length (MAX_SPACING_M) is left out. Each fix is placed by its nearest point on the outline ([lat, lon] points from the line); a lap's
	 * fixes: [lat, lon, ms, speed m/s or null], with no speed the speed between it and the fix before. A bucket
	 * takes the speed interpolated between the fixes either side of its centre; one no lap reached, its
	 * neighbours'.
	 *
	 * @param list<list<array{0: float, 1: float, 2: int, 3: ?float}>> $laps
	 * @param list<array{0: float, 1: float}> $outline
	 * @return list<float>|null
	 */
	public static function fromLaps(array $laps, array $outline): ?array {
		$line = self::flatten($outline);
		if ($line === null) {
			return null;
		}
		$B = self::BUCKETS;
		$sum = array_fill(0, $B, 0.0);
		$count = array_fill(0, $B, 0);
		foreach ($laps as $fixes) {
			if (count($fixes) < max(self::MIN_FIXES, $line['length'] / self::MAX_SPACING_M)) {
				continue;
			}
			$seg = null;
			$prev = null;
			foreach ($fixes as $fx) {
				[$f, $seg] = self::project($line, $fx[0], $fx[1], $seg);
				$v = $fx[3];
				if ($prev !== null) {
					$d = $f - $prev[0];
					$d -= round($d);   // the shortest way round: across the line is forward
					$dt = ($fx[2] - $prev[1]) / 1000;
					$v ??= $dt > 0 && $d > 0 ? $d * $line['length'] / $dt : null;
					$pv = $prev[2] ?? $v;
					if ($d > 0 && $d < 0.25 && $v !== null && $pv !== null) {
						for ($k = (int) ceil($prev[0] * $B - 0.5); $k + 0.5 <= ($prev[0] + $d) * $B; $k++) {
							$t = (($k + 0.5) / $B - $prev[0]) / $d;
							$i = (($k % $B) + $B) % $B;
							$sum[$i] += $pv + ($v - $pv) * $t;
							$count[$i]++;
						}
					}
				}
				$prev = [$f, $fx[2], $v];
			}
		}
		$have = array_keys(array_filter($count));
		if (count($have) < self::MIN_COVER * $B) {
			return null;
		}
		$out = [];
		for ($k = 0; $k < $B; $k++) {
			$out[] = $count[$k] ? $sum[$k] / $count[$k] : null;
		}
		// Fill a bucket no lap reached from the nearest filled ones either side.
		for ($k = 0; $k < $B; $k++) {
			if ($out[$k] !== null) {
				continue;
			}
			$a = $k;
			while ($count[(($a - 1) % $B + $B) % $B] === 0) { $a--; }
			$b = $k;
			while ($count[($b + 1) % $B] === 0) { $b++; }
			$va = $sum[(($a - 1) % $B + $B) % $B] / $count[(($a - 1) % $B + $B) % $B];
			$vb = $sum[($b + 1) % $B] / $count[($b + 1) % $B];
			$out[$k] = $va + ($vb - $va) * ($k - $a + 1) / ($b - $a + 2);
		}
		// A median of three, then an average of three, round the lap: one bad fix doesn't make a corner.
		$med = [];
		for ($k = 0; $k < $B; $k++) {
			$w = [$out[($k + $B - 1) % $B], $out[$k], $out[($k + 1) % $B]];
			sort($w);
			$med[] = $w[1];
		}
		$smooth = [];
		for ($k = 0; $k < $B; $k++) {
			$smooth[] = round(($med[($k + $B - 1) % $B] + $med[$k] + $med[($k + 1) % $B]) / 3, 1);
		}
		return $smooth;
	}

	/** The outline as metres on a flat plane with the distance along it at each point; null under 3 points. */
	private static function flatten(array $outline): ?array {
		if (count($outline) < 3) {
			return null;
		}
		$lat0 = (float) $outline[0][0];
		$lon0 = (float) $outline[0][1];
		$k = cos(deg2rad($lat0));
		$pts = array_map(fn ($p) => [((float) $p[1] - $lon0) * 111320 * $k, ((float) $p[0] - $lat0) * 111320], $outline);
		$pts[] = $pts[0];
		$cum = [0.0];
		for ($i = 1, $n = count($pts); $i < $n; $i++) {
			$cum[] = $cum[$i - 1] + hypot($pts[$i][0] - $pts[$i - 1][0], $pts[$i][1] - $pts[$i - 1][1]);
		}
		$length = end($cum);
		return $length > 0 ? ['pts' => $pts, 'cum' => $cum, 'length' => $length, 'lat0' => $lat0, 'lon0' => $lon0, 'k' => $k] : null;
	}

	/**
	 * A fix's fraction of the lap at its nearest point on the outline, and that segment. With the segment of
	 * the fix before, only the segments near it are searched (a car moves on along the lap).
	 *
	 * @return array{0: float, 1: int}
	 */
	private static function project(array $line, float $lat, float $lon, ?int $near): array {
		$x = ($lon - $line['lon0']) * 111320 * $line['k'];
		$y = ($lat - $line['lat0']) * 111320;
		$pts = $line['pts'];
		$n = count($pts) - 1;
		$range = $near === null ? range(0, $n - 1) : array_map(fn ($i) => (($i % $n) + $n) % $n, range($near - 5, $near + 25));
		$best = INF;
		$at = 0.0;
		$seg = 0;
		foreach ($range as $i) {
			[$ax, $ay] = $pts[$i];
			[$bx, $by] = $pts[$i + 1];
			$dx = $bx - $ax;
			$dy = $by - $ay;
			$len2 = $dx * $dx + $dy * $dy;
			$t = $len2 > 0 ? max(0.0, min(1.0, (($x - $ax) * $dx + ($y - $ay) * $dy) / $len2)) : 0.0;
			$d = hypot($ax + $t * $dx - $x, $ay + $t * $dy - $y);
			if ($d < $best) {
				$best = $d;
				$seg = $i;
				$at = $line['cum'][$i] + $t * ($line['cum'][$i + 1] - $line['cum'][$i]);
			}
		}
		return [$at / $line['length'], $seg];
	}

}
