<?php
declare(strict_types=1);

namespace RaceWorks;

/**
 * Corners predicted from a track's outline: where the line bends and keeps bending the same way.
 *
 * The outline is laid flat (TrackSectors::flatten) and resampled every STEP_M metres round the
 * closed loop. The heading at each sample is the direction of the chord WINDOW_M either side of
 * it, curvature is how fast that heading turns (degrees per metre), smoothed over SMOOTH_M. A
 * corner starts where curvature passes HI_DEG_M and lasts while it stays above LO_DEG_M on the
 * same side (hysteresis: a bend that wobbles around the threshold stays one corner). A long
 * sweeper is therefore one corner, and a chicane, whose curvature changes sign, is two. A corner
 * must turn the car by at least MIN_TURN_DEG. Its apex is the point where half of that turn has
 * happened. Corners are numbered from 1 in lap order from the start/finish line (the outline's
 * first point).
 *
 * Gentle kinks fall under the thresholds and are not found; a person adds them in the editor.
 */
final class TrackCorners {
	public const STEP_M = 5.0;
	public const WINDOW_M = 30.0;
	public const SMOOTH_M = 35.0;
	public const HI_DEG_M = 0.15;
	public const LO_DEG_M = 0.07;
	public const MIN_TURN_DEG = 25.0;

	/**
	 * @param list<array{0: float, 1: float}> $outline
	 * @return list<array{number: int, lat: float, lon: float, distance_m: float, frac: float, turn_deg: float}>
	 *   turn_deg: the heading change through the corner, + left, - right
	 */
	public static function detect(array $outline): array {
		$flat = TrackSectors::flatten($outline);
		if ($flat === null) {
			return [];
		}
		$len = $flat['length'];
		$n = (int) round($len / self::STEP_M);
		if ($n < 40) {
			return [];
		}
		$step = $len / $n;

		// The loop resampled evenly, including the closing segment back to the line.
		$pts = $flat['pts'];
		$cum = $flat['cum'];
		$m = count($pts);
		$xy = [];
		$seg = 0;
		for ($i = 0; $i < $n; $i++) {
			$s = $i * $step;
			while ($seg < $m - 1 && $cum[$seg + 1] <= $s) {
				$seg++;
			}
			$a = $pts[$seg];
			$b = $pts[($seg + 1) % $m];
			$segLen = ($seg + 1 < $m ? $cum[$seg + 1] : $len) - $cum[$seg];
			$t = $segLen > 0 ? ($s - $cum[$seg]) / $segLen : 0.0;
			$xy[$i] = [$a[0] + $t * ($b[0] - $a[0]), $a[1] + $t * ($b[1] - $a[1])];
		}

		$at = fn (int $i) => (($i % $n) + $n) % $n;
		$k = max(1, (int) round(self::WINDOW_M / $step));
		$head = [];
		for ($i = 0; $i < $n; $i++) {
			$p = $xy[$at($i - $k)];
			$q = $xy[$at($i + $k)];
			$head[$i] = atan2($q[1] - $p[1], $q[0] - $p[0]);
		}
		$diff = function (float $a, float $b): float {   // b - a, wrapped to (-pi, pi]
			$d = $b - $a;
			while ($d > M_PI) { $d -= 2 * M_PI; }
			while ($d <= -M_PI) { $d += 2 * M_PI; }
			return $d;
		};
		$raw = [];
		for ($i = 0; $i < $n; $i++) {
			$raw[$i] = rad2deg($diff($head[$at($i - 1)], $head[$at($i + 1)])) / (2 * $step);
		}
		$h = max(1, (int) round(self::SMOOTH_M / $step / 2));
		$curv = [];
		for ($i = 0; $i < $n; $i++) {
			$sum = 0.0;
			for ($j = -$h; $j <= $h; $j++) {
				$sum += $raw[$at($i + $j)];
			}
			$curv[$i] = $sum / (2 * $h + 1);
		}

		// Scan round the loop from its straightest sample, so no corner is cut by the wrap.
		$start = 0;
		for ($i = 1; $i < $n; $i++) {
			if (abs($curv[$i]) < abs($curv[$start])) {
				$start = $i;
			}
		}
		$runs = [];
		$cur = null;
		for ($j = 0; $j <= $n; $j++) {
			$i = $at($start + $j);
			$c = $curv[$i];
			$sign = $c > 0 ? 1 : -1;
			if ($cur !== null && ($sign !== $cur['sign'] || abs($c) <= self::LO_DEG_M)) {
				$runs[] = $cur;
				$cur = null;
			}
			if ($cur === null && abs($c) > self::LO_DEG_M && $j < $n) {
				$cur = ['sign' => $sign, 'from' => $j, 'to' => $j, 'peak' => abs($c)];
			} elseif ($cur !== null) {
				$cur['to'] = $j;
				$cur['peak'] = max($cur['peak'], abs($c));
			}
		}
		if ($cur !== null) {
			$runs[] = $cur;
		}

		$corners = [];
		foreach ($runs as $r) {
			if ($r['peak'] < self::HI_DEG_M) {
				continue;
			}
			$turn = 0.0;
			for ($j = $r['from']; $j <= $r['to']; $j++) {
				$turn += $curv[$at($start + $j)] * $step;
			}
			if (abs($turn) < self::MIN_TURN_DEG) {
				continue;
			}
			$acc = 0.0;
			$apex = $r['from'];
			for ($j = $r['from']; $j <= $r['to']; $j++) {
				$acc += $curv[$at($start + $j)] * $step;
				if (abs($acc) >= abs($turn) / 2) {
					$apex = $j;
					break;
				}
			}
			$idx = $at($start + $apex);
			$d = $idx * $step;
			$corners[] = [
				'lat' => round($flat['lat0'] + $xy[$idx][1] / 111320.0, 6),
				'lon' => round($flat['lon0'] + $xy[$idx][0] / (111320.0 * $flat['k']), 6),
				'distance_m' => round($d, 1),
				'frac' => round($d / $len, 6),
				'turn_deg' => round($turn, 1),
			];
		}
		usort($corners, fn ($a, $b) => $a['distance_m'] <=> $b['distance_m']);
		foreach ($corners as $i => &$c) {
			$c = ['number' => $i + 1] + $c;
		}
		return $corners;
	}
}
