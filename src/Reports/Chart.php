<?php
declare(strict_types=1);

namespace RaceWorks\Reports;

/**
 * A report chart as SVG: values by lap, one y-axis (a second unit gets its
 * own chart), the fast lap and pit laps marked, an event's sessions as
 * bands. Colours are CSS variables (--rpt-0 … --rpt-7, --rpt-neutral), so the
 * page and print can each pick their steps. report-chart.js adds the hover
 * readout from the data-chart attribute.
 */
final class Chart {
	public const W = 800;
	private const L = 58;
	private const R = 12;
	private const T = 22;
	private const B = 24;
	/** Clip path ids, one per chart on the page. */
	private static int $clips = 0;

	/**
	 * @param array $chart one of a Builder group's charts or steps
	 * @param array $report the Builder report (xs, labels, bands, fast, box)
	 */
	public static function svg(array $chart, array $report, int $height = 220, int $width = self::W): string {
		$xs = $report['xs'];
		$all = [];
		foreach ($chart['series'] as $s) {
			$all = array_merge($all, array_values($s['values']));
		}
		if (!$xs || !$all) {
			return '';
		}
		$plotW = $width - self::L - self::R;
		$plotB = $height - self::B;
		$xmin = min($xs);
		$xmax = max($xs);
		$sx = fn (float $x): float => self::L + ($x - $xmin + 0.5) / ($xmax - $xmin + 1) * $plotW;
		$lap = (bool) array_filter($chart['series'], fn ($s) => $s['lap'] && !$s['neutral']);
		// A cap (the field charts): the named cars set the scale, and a car far off the pace runs off the top, clipped.
		$cap = $chart['cap'] ?? null;
		[$lo, $hi, $step] = self::niceRange(min($all), $cap !== null ? min(max($all), $cap) : max($all), $chart['steps'] ? 3 : 4);
		$sy = fn (float $y): float => $plotB - ($y - $lo) / ($hi - $lo) * ($plotB - self::T);

		$o = [];
		// Sessions as bands, every other one shaded, named inside the top edge (a name that would run into
		// the last one, a stint a lap or two long, is left off rather than drawn over it).
		$nameEnd = -INF;
		foreach ($report['bands'] as $i => $b) {
			if (count($report['bands']) < 2) {
				break;
			}
			$x1 = $sx($b['from'] - 0.5);
			$x2 = $sx($b['to'] + 0.5);
			if ($i % 2 === 1) {
				$o[] = '<rect class="rpt-band" x="' . self::n($x1) . '" y="' . self::T . '" width="' . self::n($x2 - $x1) . '" height="' . self::n($plotB - self::T) . '"/>';
			}
			$name = mb_strimwidth($b['name'], 0, (int) (($x2 - $x1 - 4) / 6.5), '…');
			if (!$chart['steps'] && $x1 + 4 >= $nameEnd && mb_strlen($name) >= 3) {
				$o[] = '<text class="rpt-band-name" x="' . self::n($x1 + 4) . '" y="' . (self::T + 11) . '">' . e($name) . '</text>';
				$nameEnd = $x1 + 4 + mb_strlen($name) * 6.5 + 6;
			}
		}
		// Grid and y labels.
		for ($y = $lo, $k = 0; $y <= $hi + $step / 2 && $k < 12; $y += $step, $k++) {
			$py = self::n($sy($y));
			$o[] = '<line class="rpt-grid" x1="' . self::L . '" x2="' . ($width - self::R) . '" y1="' . $py . '" y2="' . $py . '"/>';
			$o[] = '<text class="rpt-tick" x="' . (self::L - 6) . '" y="' . $py . '" dy="0.32em" text-anchor="end">' . e(self::tick($y, $step, $lap)) . '</text>';
		}
		// Lap ticks along the bottom.
		$xStep = (int) max(1, self::niceStep(($xmax - $xmin) / ($width < 600 ? 5 : 10)));
		for ($x = (int) (ceil($xmin / $xStep) * $xStep); $x <= $xmax; $x += $xStep) {
			$o[] = '<text class="rpt-tick" x="' . self::n($sx($x)) . '" y="' . ($plotB + 16) . '" text-anchor="middle">' . $x . '</text>';
		}
		$o[] = '<line class="rpt-axis" x1="' . self::L . '" x2="' . ($width - self::R) . '" y1="' . self::n($plotB) . '" y2="' . self::n($plotB) . '"/>';
		// Markers: pit laps, then fast laps (one per session in an event report).
		foreach ($report['box'] as $x) {
			$px = self::n($sx($x));
			$o[] = '<line class="rpt-box" x1="' . $px . '" x2="' . $px . '" y1="' . self::T . '" y2="' . self::n($plotB) . '"/>';
			if (!$chart['steps']) {
				$o[] = '<text class="rpt-mark" x="' . $px . '" y="' . (self::T - 6) . '" text-anchor="middle">Box</text>';
			}
		}
		foreach (self::fastMarks($report) as $x) {
			$px = self::n($sx($x));
			$o[] = '<line class="rpt-fast" x1="' . $px . '" x2="' . $px . '" y1="' . self::T . '" y2="' . self::n($plotB) . '"/>';
			if (!$chart['steps']) {
				$o[] = '<text class="rpt-mark rpt-mark-fast" x="' . $px . '" y="' . (self::T - 6) . '" text-anchor="middle">Fast</text>';
			}
		}
		// The lines. A gap in the data, a new session or a new stint (the engine off) starts a new line.
		$starts = array_flip($report['breaks'] ?? array_column($report['bands'], 'from'));
		$clip = 'rpt-clip' . (++self::$clips);
		$o[] = '<clipPath id="' . $clip . '"><rect x="' . self::L . '" y="' . (self::T - 2) . '" width="' . $plotW . '" height="' . self::n($plotB - self::T + 4) . '"/></clipPath><g clip-path="url(#' . $clip . ')">';
		foreach ($chart['series'] as $s) {
			$runs = [];
			$run = [];
			foreach ($xs as $x) {
				if (isset($starts[$x]) && $run) {
					$runs[] = $run;
					$run = [];
				}
				if (!isset($s['values'][$x])) {
					if ($run) {
						$runs[] = $run;
					}
					$run = [];
					continue;
				}
				$run[] = [$sx($x), $sy($s['values'][$x])];
			}
			if ($run) {
				$runs[] = $run;
			}
			$colour = $s['color'] === null ? 'var(--rpt-neutral)' : 'var(--rpt-' . $s['color'] . ')';
			$class = 'rpt-line' . ($s['dashed'] ? ' rpt-dashed' : '') . (!empty($s['muted']) ? ' rpt-muted' : '');
			foreach ($runs as $run) {
				if (count($run) === 1) {
					$o[] = '<circle class="rpt-dot" cx="' . self::n($run[0][0]) . '" cy="' . self::n($run[0][1]) . '" r="3" style="fill:' . $colour . '"/>';
					continue;
				}
				$o[] = '<path class="' . $class . '" style="stroke:' . $colour . '" d="' . ($chart['steps'] ? self::stepPath($run) : self::linePath($run)) . '"/>';
			}
		}
		$o[] = '</g>';
		$o[] = '<line class="rpt-cross" x1="0" x2="0" y1="' . self::T . '" y2="' . self::n($plotB) . '" visibility="hidden"/>';

		$label = ($chart['title'] ?: implode(', ', array_column($chart['series'], 'name'))) . ($chart['unit'] !== '' ? ' (' . $chart['unit'] . ')' : '') . ' by lap';
		$data = [
			'w' => $width, 'left' => self::L, 'plot' => $plotW, 'xmin' => $xmin, 'xmax' => $xmax,
			'xs' => $xs, 'labels' => array_map(fn ($x) => $report['labels'][$x] ?? (string) $x, $xs),
			'series' => array_map(fn ($s) => [
				'name' => $s['name'], 'color' => $s['color'], 'lap' => $s['lap'], 'decimals' => $s['decimals'], 'unit' => $chart['unit'],
				'values' => array_map(fn ($x) => $s['values'][$x] ?? null, $xs),
			], array_values(array_filter($chart['series'], fn ($s) => empty($s['muted'])))),   // the readout names the named cars only
		];
		return '<svg class="rpt-svg" viewBox="0 0 ' . $width . ' ' . $height . '" role="img" aria-label="' . e($label) . '" data-chart="' . json_attr($data) . '">'
			. implode('', $o) . '</svg>';
	}

	/** The fast lap of a session report; each session's in an event report. @return list<int> */
	public static function fastMarks(array $report): array {
		if ($report['event']) {
			return array_values(array_filter(array_map(fn ($b) => $b['fast']['x'] ?? null, $report['bands']), fn ($x) => $x !== null));
		}
		return $report['fast'] !== null ? [$report['fast']['x']] : [];
	}

	/**
	 * Axis limits on round numbers: [lo, hi, step], about $ticks steps apart.
	 *
	 * @return array{0: float, 1: float, 2: float}
	 */
	public static function niceRange(float $min, float $max, int $ticks = 4): array {
		if ($max - $min < 1e-9) {
			$pad = abs($min) > 0 ? abs($min) * 0.05 : 1;
			$min -= $pad;
			$max += $pad;
		}
		$step = self::niceStep(($max - $min) / $ticks);
		$lo = floor($min / $step) * $step;
		$hi = ceil($max / $step) * $step;
		return [$lo, $hi, $step];
	}

	/** The round step (1, 2, 2.5, 5 × a power of ten) nearest above $raw. */
	public static function niceStep(float $raw): float {
		if ($raw <= 0) {
			return 1;
		}
		$p = 10 ** floor(log10($raw));
		foreach ([1, 2, 2.5, 5, 10] as $m) {
			if ($raw <= $m * $p + 1e-12) {
				return $m * $p;
			}
		}
		return 10 * $p;
	}

	private static function tick(float $v, float $step, bool $lap): string {
		if ($lap) {
			$s = round($v, 1);
			return intdiv((int) floor($s), 60) . ':' . sprintf($step < 1 ? '%04.1f' : '%02d', $step < 1 ? fmod($s, 60) : (int) fmod($s, 60));
		}
		$d = $step >= 1 ? 0 : (int) min(3, ceil(-log10($step) - 1e-9));
		return str_replace('-', '−', number_format($v, $d, '.', ''));
	}

	private static function linePath(array $run): string {
		return 'M' . implode('L', array_map(fn ($p) => self::n($p[0]) . ' ' . self::n($p[1]), $run));
	}

	/** Steps: a setting holds its value until the lap it changes. */
	private static function stepPath(array $run): string {
		$d = 'M' . self::n($run[0][0]) . ' ' . self::n($run[0][1]);
		for ($i = 1; $i < count($run); $i++) {
			$d .= 'H' . self::n($run[$i][0]) . 'V' . self::n($run[$i][1]);
		}
		return $d;
	}

	private static function n(float $v): string {
		return rtrim(rtrim(number_format($v, 1, '.', ''), '0'), '.');
	}
}
