<?php
declare(strict_types=1);

namespace RaceWorks\Reports;

/**
 * A session data report, as data: the laps, the fast lap, the pit laps and
 * each layout group's tiles, charts, corner grids and lap table. Templates
 * draw it (Chart for the charts); nothing here touches the database.
 */
final class Builder {
	/** A lap under this share of the session's median lap time is a timing glitch, not a lap. */
	public const JUNK = 0.5;
	/** At most this many lines on one chart; more start another chart, rather than reusing a colour. */
	public const MAX_SERIES = 8;
	public const BEST_SO_FAR = 'Best so far';

	/** A row with no lap number that is still a lap: an out, in or pit lap the logger didn't number. */
	public const NAMED_LAP = '/\b(out|in)\s*-?\s*lap\b|\bpit\b|\bbox\b/i';
	private const NOT_TIMED = '/\b(out|in)\s*-?\s*lap\b|\bpit\b|\bbox\b/i';
	private const IN_LAP = '/\bin\s*-?\s*lap\b|\bpit\b|\bbox\b/i';

	/**
	 * @param list<array{name: string, columns: list<string>, rows: list<array{lap: ?int, label: string, values: array<string, float>}>}> $sessions
	 *   in order; one for a session report, the car's sessions for an event report
	 * @param bool $event lap numbers run on through the sessions (an event report)
	 */
	public static function build(Layout $layout, array $sessions, bool $event = false): array {
		$points = [];
		$bands = [];
		$breaks = [];   // where a line starts again: each session, and each stint within one (an event report)
		$matched = [];
		$importColumns = [];
		$ranges = [];
		foreach ($layout->channels as $c) {
			$ranges[$c['name']] = Layout::range($c);
		}
		$noReading = [];   // channel => readings left out, outside its valid range
		$x = 0;
		foreach ($sessions as $si => $s) {
			$map = $layout->match($s['columns']);
			$matched += array_flip(array_keys($map));
			$importColumns = array_merge($importColumns, $s['columns']);
			$from = null;
			$stintStarts = [];
			$n = 0;
			foreach (count($s['stints'] ?? []) > 1 ? $s['stints'] : [] as $st) {
				$stintStarts[$n] = true;
				$n += count($st['rows']);
			}
			foreach ($s['rows'] as $i => $r) {
				// A lap's own number, but never back past the last: a row with no number (or a stint the
				// logger didn't number on) comes next, so the laps read left to right.
				$x = !$event && $r['lap'] !== null && $r['lap'] > $x ? (int) $r['lap'] : $x + 1;
				$values = [];
				foreach ($map as $channel => $col) {
					if (isset($r['values'][$col])) {
						$v = (float) $r['values'][$col];
						[$lo, $hi] = $ranges[$channel];
						if (($lo !== null && $v < $lo) || ($hi !== null && $v > $hi)) {
							$noReading[$channel] = ($noReading[$channel] ?? 0) + 1;   // a sensor not reading: as if blank
							continue;
						}
						$values[$channel] = $v;
					}
				}
				$points[] = ['x' => $x, 'lap' => $r['lap'], 'label' => self::lapLabel($r, $event ? $s['name'] : null), 'session' => $si, 'values' => $values,
					'timed' => !preg_match(self::NOT_TIMED, (string) $r['label']) && $r['lap'] !== 0, 'in' => (bool) preg_match(self::IN_LAP, (string) $r['label'])];
				$from ??= $x;
				if ($from === $x || isset($stintStarts[$i])) {
					$breaks[] = $x;
				}
			}
			if ($from !== null) {
				$bands[] = ['from' => $from, 'to' => $x, 'name' => $s['name'], 'id' => $s['plan_id'] ?? null];
			}
		}

		$lapTime = $layout->lapTime !== null && isset($matched[$layout->lapTime]) ? $layout->lapTime : null;
		[$fastBySession, $best, $junk] = $lapTime === null ? [[], [], []] : self::fastLaps($points, $lapTime);
		// A glitch lap (0:02 for a 1:45 track) would squash the lap time chart: set it aside, and say so.
		$setAside = [];
		foreach ($points as &$p) {
			if (isset($junk[$p['x']])) {
				$setAside[] = ['label' => $p['label'], 'seconds' => $p['values'][$lapTime], 'name' => $lapTime];
				unset($p['values'][$lapTime]);
			}
		}
		unset($p);
		// Any other lap time channel (the logger's own, in seconds) gets the same: a 0:00 lap is a glitch there too.
		foreach ($layout->channels as $c) {
			if ($c['name'] === $lapTime || !isset($matched[$c['name']]) || !Layout::isLapTime($c)) {
				continue;
			}
			$otherJunk = self::fastLaps($points, $c['name'])[2];
			foreach ($points as &$p) {
				if (isset($otherJunk[$p['x']], $p['values'][$c['name']])) {
					$setAside[] = ['label' => $p['label'], 'seconds' => $p['values'][$c['name']], 'name' => $c['name']];
					unset($p['values'][$c['name']]);
				}
			}
			unset($p);
		}
		$fast = null;
		foreach ($fastBySession as $f) {
			if ($fast === null || $f['seconds'] < $fast['seconds']) {
				$fast = $f;
			}
		}
		foreach ($bands as $si => &$band) {
			$band['fast'] = $fastBySession[$si] ?? null;
			$band['laps'] = count(array_filter($points, fn ($p) => $p['session'] === $si));
		}
		unset($band);

		$groups = [];
		foreach ($layout->groups() as $g) {
			$channels = array_values(array_filter($layout->channels, fn ($c) => $c['group'] === $g && $c['show'] !== 'hide' && isset($matched[$c['name']])));
			$group = self::group($g, $channels, $points, $fast, $lapTime, $best);
			if ($group !== null) {
				$groups[] = $group;
			}
		}

		$used = [];
		foreach ($sessions as $s) {
			foreach ($layout->match($s['columns']) as $col) {
				$used[$col] = true;
			}
		}
		return [
			'xs' => array_column($points, 'x'),
			'labels' => array_column($points, 'label', 'x'),
			'bands' => $bands,
			'breaks' => $breaks,
			'event' => $event,
			'fast' => $fast,
			'box' => array_values(array_map(fn ($p) => $p['x'], array_filter($points, fn ($p) => $p['in']))),
			'lap_time' => $lapTime,
			'set_aside' => $setAside,
			'no_reading' => array_map(fn ($name, $n) => ['name' => $name, 'count' => $n, 'min' => $ranges[$name][0], 'max' => $ranges[$name][1],
				'unit' => (string) (array_column($layout->channels, 'unit', 'name')[$name] ?? '')], array_keys($noReading), $noReading),
			'groups' => $groups,
			'unmatched' => array_values(array_diff(array_unique($importColumns), array_keys($used))),
			'missing' => array_values(array_map(fn ($c) => $c['name'], array_filter($layout->channels, fn ($c) => !isset($matched[$c['name']]) && $c['show'] !== 'hide'))),
		];
	}

	/**
	 * Each session's fast lap, and the running best ("best so far") at each
	 * point. A lap counts if it isn't an out, in or pit lap and isn't under
	 * half the session's median: a lap no car could run is a glitch.
	 *
	 * The third part is the glitch laps, by x.
	 *
	 * @return array{0: array<int, array{x: int, lap: ?int, label: string, seconds: float, session: int}>, 1: array<int, float>, 2: array<int, true>}
	 */
	public static function fastLaps(array $points, string $lapTime): array {
		$bySession = [];
		foreach ($points as $p) {
			if ($p['timed'] && isset($p['values'][$lapTime]) && $p['values'][$lapTime] > 0) {
				$bySession[$p['session']][] = $p['values'][$lapTime];
			}
		}
		$floor = [];
		foreach ($bySession as $si => $times) {
			sort($times);
			$n = count($times);
			$median = $n % 2 ? $times[intdiv($n, 2)] : ($times[$n / 2 - 1] + $times[$n / 2]) / 2;
			$floor[$si] = $median * self::JUNK;
		}
		$fast = [];
		$best = [];
		$running = [];
		$junk = [];
		foreach ($points as $p) {
			$si = $p['session'];
			$t = $p['values'][$lapTime] ?? null;
			if ($t !== null && $t < ($floor[$si] ?? 0)) {
				$junk[$p['x']] = true;
			}
			if ($p['timed'] && $t !== null && $t > 0 && $t >= ($floor[$si] ?? 0)) {
				if (!isset($fast[$si]) || $t < $fast[$si]['seconds']) {
					$fast[$si] = ['x' => $p['x'], 'lap' => $p['lap'], 'label' => $p['label'], 'seconds' => $t, 'session' => $si];
				}
				$running[$si] = min($running[$si] ?? INF, $t);
			}
			if (isset($running[$si])) {
				$best[$p['x']] = $running[$si];
			}
		}
		return [$fast, $best, $junk];
	}

	/** One section of the report, or null if none of its channels are in the export. */
	private static function group(string $title, array $channels, array $points, ?array $fast, ?string $lapTime, array $best): ?array {
		if (!$channels) {
			return null;
		}
		$fastPoint = null;
		foreach ($points as $p) {
			if ($fast !== null && $p['x'] === $fast['x']) {
				$fastPoint = $p;
			}
		}
		$tiles = [];
		$byUnit = [];
		$steps = [];
		$table = [];
		foreach ($channels as $c) {
			$series = self::series($c, $points, $lapTime);
			if (in_array($c['show'], ['max', 'min', 'last'], true)) {
				$tiles[] = self::tile($c, $series['values'], $points, $lapTime);
				continue;
			}
			$table[] = $series;
			if ($c['show'] === 'steps') {
				$steps[] = ['title' => $c['name'], 'unit' => $c['unit'], 'steps' => true, 'series' => [$series + ['color' => 0]]];
			} elseif ($c['show'] === 'line' || $c['show'] === 'dashed') {
				$byUnit[$c['unit']][] = $series;
			}
		}

		$charts = [];
		foreach ($byUnit as $unit => $list) {
			foreach (array_chunk($list, self::MAX_SERIES) as $chunk) {
				if ($lapTime !== null && in_array($lapTime, array_column($chunk, 'name'), true) && $best && count($chunk) < self::MAX_SERIES) {
					$chunk[] = ['name' => self::BEST_SO_FAR, 'unit' => (string) $unit, 'corner' => '', 'dashed' => true, 'neutral' => true, 'lap' => true, 'decimals' => null, 'values' => $best];
				}
				$charts[] = ['title' => '', 'unit' => (string) $unit, 'steps' => false, 'series' => self::colour($chunk)];
			}
		}

		// Corner grids: a unit with two or more corners, on the fast lap and at its peak.
		$corners = [];
		foreach ($byUnit + array_fill_keys(array_unique(array_column(array_filter($table, fn ($s) => $s['corner'] !== ''), 'unit')), []) as $unit => $_) {
			$cells = [];
			foreach ($table as $s) {
				if ($s['corner'] === '' || $s['unit'] !== (string) $unit || isset($cells[$s['corner']])) {
					continue;
				}
				$peakX = null;
				foreach ($s['values'] as $x => $v) {
					if ($peakX === null || $v > $s['values'][$peakX]) {
						$peakX = $x;
					}
				}
				$cells[$s['corner']] = [
					'name' => $s['name'],
					'fast' => $fastPoint !== null && isset($s['values'][$fastPoint['x']]) ? $s['values'][$fastPoint['x']] : null,
					'peak' => $peakX === null ? null : $s['values'][$peakX],
					'peak_at' => $peakX === null ? null : self::labelAt($points, $peakX),
					'decimals' => $s['decimals'],
				];
			}
			if (count($cells) >= 2) {
				$corners[] = ['unit' => (string) $unit, 'cells' => $cells];
			}
		}

		if (!$tiles && !$charts && !$steps && !$table) {
			return null;
		}
		return ['title' => $title, 'tiles' => $tiles, 'charts' => $charts, 'steps' => $steps, 'corners' => $corners, 'table' => $table];
	}

	/** A channel's values, keyed by x. */
	private static function series(array $c, array $points, ?string $lapTime): array {
		$values = [];
		foreach ($points as $p) {
			if (isset($p['values'][$c['name']])) {
				$values[$p['x']] = $p['values'][$c['name']];
			}
		}
		return ['name' => $c['name'], 'unit' => $c['unit'], 'corner' => $c['corner'], 'dashed' => $c['show'] === 'dashed', 'neutral' => false,
			'lap' => $c['name'] === $lapTime, 'decimals' => $c['decimals'], 'values' => $values];
	}

	/** A big number: the highest, lowest, or last value (with how much it changed over the report). */
	private static function tile(array $c, array $values, array $points, ?string $lapTime): array {
		$tile = ['name' => $c['name'], 'unit' => $c['unit'], 'show' => $c['show'], 'decimals' => $c['decimals'], 'lap' => $c['name'] === $lapTime, 'value' => null, 'at' => null, 'change' => null];
		if (!$values) {
			return $tile;
		}
		if ($c['show'] === 'last') {
			$tile['value'] = end($values);
			$tile['change'] = $tile['value'] - reset($values);
			return $tile;
		}
		$x = $c['show'] === 'max' ? array_search(max($values), $values, true) : array_search(min($values), $values, true);
		$tile['value'] = $values[$x];
		$tile['at'] = self::labelAt($points, (int) $x);
		return $tile;
	}

	/**
	 * Colour slots: a corner always has its own (FL 0, FR 1, RL 2, RR 3), so
	 * it looks the same on every chart; the rest take the free slots in order.
	 */
	private static function colour(array $series): array {
		$taken = [];
		foreach ($series as $s) {
			if ($s['corner'] !== '') {
				$taken[array_search($s['corner'], Layout::CORNERS, true)] = true;
			}
		}
		$next = 0;
		foreach ($series as &$s) {
			if ($s['neutral']) {
				$s['color'] = null;
			} elseif ($s['corner'] !== '' && !isset($s['color'])) {
				$s['color'] = array_search($s['corner'], Layout::CORNERS, true);
			} else {
				while (isset($taken[$next])) {
					$next++;
				}
				$s['color'] = $next % self::MAX_SERIES;
				$taken[$next] = true;
			}
		}
		unset($s);
		// Two series on one corner: the second can't share its colour.
		$seen = [];
		foreach ($series as &$s) {
			if ($s['color'] !== null && isset($seen[$s['color']])) {
				for ($k = 0; isset($taken[$k]); $k++);
				$s['color'] = $k % self::MAX_SERIES;
				$taken[$k] = true;
			}
			if ($s['color'] !== null) {
				$seen[$s['color']] = true;
			}
		}
		unset($s);
		return $series;
	}

	private static function labelAt(array $points, int $x): ?string {
		foreach ($points as $p) {
			if ($p['x'] === $x) {
				return $p['label'];
			}
		}
		return null;
	}

	/** "Lap 7", "Lap 1 (Out Lap)"; in an event report the session leads: "Race 1 · Lap 7". */
	private static function lapLabel(array $r, ?string $session): string {
		$label = trim((string) $r['label']);
		$text = $label === '' ? 'Row' : 'Lap ' . $label;
		return $session === null ? $text : $session . ' · ' . $text;
	}

	/** A value as the report shows it: lap times as 1:45.091, else a sensible number of decimals. */
	public static function format(?float $v, ?int $decimals = null, bool $lap = false): string {
		if ($v === null) {
			return '–';
		}
		if ($lap) {
			$ms = (int) round($v * 1000);
			$neg = $ms < 0 ? '−' : '';
			$ms = abs($ms);
			return $neg . intdiv($ms, 60000) . ':' . sprintf('%06.3f', ($ms % 60000) / 1000);
		}
		$d = $decimals ?? (abs($v) >= 10 ? 1 : 2);
		return str_replace('-', '−', number_format($v, $d, '.', ''));
	}
}
