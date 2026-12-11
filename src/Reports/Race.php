<?php
declare(strict_types=1);

namespace RaceWorks\Reports;

/**
 * A race from official timing, analysed for the event's Race report: each car's stints and stops, its pace, where
 * the class stood lap by lap, and where our car's gap to the winner came from. The input is the compact field
 * (RedMistField), and Red Mist's pit report when it has one; nothing here touches the database.
 *
 * Definitions, so the numbers can be checked by hand:
 * - A **stop** is a run of laps Red Mist marked as including the pit (in-lap and out-lap), plus up to two laps after
 *   them that were still far slower than the class then: out-laps Red Mist didn't mark.
 * - A **green lap** is a lap after lap 1, under green at the line, not part of a stop. Pace figures use only these.
 * - A stop's **cost** is its laps' time over what the class was lapping at that moment (the median lap of the
 *   class cars not pitting that crossed the line within REF_WINDOW_MS): what the stop took against racing on.
 *   Under a caution the class is slow too, so a stop under caution costs less, as it should; never below zero.
 * - **Pit lane** time is Red Mist's own pit report (entry to exit), where it has one.
 * - A **caution** is any stretch where cars cross the line under yellow, red, purple or debris flags.
 */
final class Race {
	public const GREEN = 1;
	public const RED = 3;
	/** Flag codes that slow the field (Red Mist: 2 yellow, 3 red, 7/8 purple, 11 debris, 12 waving yellow). */
	public const CAUTION = [2, 3, 7, 8, 11, 12];
	/** A car last seen this long before the end didn't finish. */
	public const OUT_MS = 600000;
	/** A lap under this share of the car's median green lap is a timing glitch, not a lap. */
	public const JUNK = 0.5;
	/** Cars drawn in colour on the field charts: ours and the top three; the rest are grey. */
	public const NAMED = 3;
	/** The class laps a stop's laps are measured against: those ending this close to them. */
	public const REF_WINDOW_MS = 60000;
	/** An unmarked lap right after a stop this much slower than the class then is the stop's out-lap. */
	public const OUTLAP_SLOW = 1.15;
	/** Lining stops up: a stop more than this many laps after the last one seen starts a new window (a new round of stops). */
	public const PIT_WINDOW_GAP = 3;
	/** The pit chart's scale stops at this many times the named cars' median pit lane time; a longer one (a red flag held in the lane) is drawn off the end. */
	public const PIT_CAP = 3;
	/** A pit lane time under this share of the class median (3 seconds, when the class takes 1:40) is a timing error, not a stop: no reading. */
	public const PIT_FLOOR = 0.2;
	/** A round's class median is shown against a car's stop only when this many of the class stopped in it. */
	public const PIT_ROUND_MIN = 3;

	/**
	 * @param list<array> $cars the compact field (RedMistField)
	 * @param ?array $pitReport Red Mist's Exports/GetPitStops answer, or null
	 * @param ?string $ours our car's number, if it ran
	 * @param ?string $class the class to report on; null: our car's class, else the biggest
	 */
	public static function analyse(array $cars, ?array $pitReport, ?string $ours, ?string $class = null): array {
		$all = [];
		foreach ($cars as $c) {
			if (!empty($c['laps'])) {
				$all[(string) $c['n']] = self::car($c);
			}
		}
		if (!$all) {
			return ['empty' => true];
		}
		$end = max(array_map(fn ($c) => $c['total'], $all));
		$cautions = self::cautions($all);
		$classes = array_count_values(array_map(fn ($c) => $c['cls'], $all));
		arsort($classes);
		$class ??= ($ours !== null && isset($all[$ours])) ? $all[$ours]['cls'] : (string) array_key_first($classes);
		$field = array_filter($all, fn ($c) => $c['cls'] === $class);

		// Order: most laps, then first to complete them.
		uasort($field, fn ($a, $b) => [$b['laps'], $a['total']] <=> [$a['laps'], $b['total']]);
		$winner = reset($field);
		$ref = self::reference($field);
		if (self::outLaps($field, $ref)) {   // their slow laps were in the reference and their pace: measure again
			$ref = self::reference($field);
		}
		$pos = 0;
		foreach ($field as $n => &$c) {
			$c['pos'] = ++$pos;
			$c['ours'] = (string) $n === (string) $ours;   // (string): PHP makes a key like '979' the integer 979
			$c['out'] = $c['total'] < $end - self::OUT_MS;
			$c['gap'] = $c['pos'] === 1 ? null : self::gapText($c, $winner);
			self::stops($c, $pitReport, $cautions, $ref);
		}
		unset($c);
		self::lapsLed($field);

		// Colours: ours, then the top three, in fixed slots; everyone else grey.
		$named = [];
		if ($ours !== null && isset($field[$ours])) {
			$named[$ours] = 0;
		}
		$slot = 1;
		foreach (array_slice(array_keys($field), 0, self::NAMED) as $n) {
			if (!isset($named[(string) $n])) {
				$named[(string) $n] = $slot;
			}
			$slot++;
		}

		return [
			'empty' => false,
			'class' => $class,
			'classes' => $classes,
			'end' => $end,
			'cautions' => $cautions,
			'facts' => self::facts($all, $field, $cautions, $end),
			'cars' => array_values($field),
			'named' => $named,
			'gaps' => self::gapSeries($field, $named),
			'pace' => self::paceSeries($field, $named),
			'pits' => self::pits($field, $named),
			'compare' => self::compare($field, $ours),
			'drivers' => self::drivers($field),
		];
	}

	/** One car, with its laps as named fields and its pace from its green laps. */
	private static function car(array $c): array {
		$laps = [];
		foreach ($c['laps'] as $l) {
			$laps[] = ['lap' => (int) $l[0], 'total' => (int) $l[1], 'ms' => (int) $l[2], 'pit' => (int) $l[3] === 1, 'flag' => (int) $l[4], 'driver' => (int) ($l[5] ?? 0)];
		}
		$last = end($laps);
		$names = array_values((array) ($c['drivers'] ?? []));
		return [
			'n' => (string) $c['n'],
			'cls' => (string) ($c['cls'] ?? ''),
			'driverNames' => $names,
			'lapList' => $laps,
			'laps' => $last['lap'],
			'total' => $last['total'],
		] + self::pace($laps);
	}

	/** A car's pace from its green laps: not lap 1, not a stop, under green, and not a timing glitch. */
	private static function pace(array $laps): array {
		$green = [];
		foreach ($laps as $l) {
			if ($l['lap'] > 1 && !$l['pit'] && $l['flag'] === self::GREEN && $l['ms'] > 0) {
				$green[] = $l['ms'];
			}
		}
		$median = self::median($green);
		$green = array_values(array_filter($green, fn ($ms) => $median === null || $ms >= $median * self::JUNK));
		sort($green);
		$median = self::median($green);
		return [
			'green' => $green,
			'greenLaps' => count($green),
			'best' => $green[0] ?? null,
			'bestLap' => $green ? self::lapOf($laps, $green[0]) : null,
			'median' => $median,
			'best10' => count($green) >= 10 ? (int) round(array_sum(array_slice($green, 0, 10)) / 10) : null,
			'best20' => $green ? (int) round(array_sum(array_slice($green, 0, max(1, (int) ceil(count($green) / 5)))) / max(1, (int) ceil(count($green) / 5))) : null,
		];
	}

	/**
	 * Out-laps Red Mist didn't mark: the lap after a stop's marked laps, when it was still OUTLAP_SLOW over what the
	 * class was lapping then (the car was still rejoining, or the stop ran over the line). Left unmarked, the stop's
	 * time lands on a "racing" lap, so the stop looks free and the car's pace looks slow. Up to two laps are added.
	 *
	 * @return int how many laps were marked
	 */
	private static function outLaps(array &$field, array $ref): int {
		$marked = 0;
		foreach ($field as &$c) {
			$laps = &$c['lapList'];
			$added = 0;
			for ($i = 1; $i < count($laps); $i++) {
				if ($laps[$i]['pit'] || !$laps[$i - 1]['pit']) {
					$added = $laps[$i]['pit'] ? 0 : $added;
					continue;
				}
				$class = self::around($ref, $laps[$i]['total'], $c['n']);
				// Not a lap followed by another stop: that's the lap between two stops, and they stay two.
				while ($i < count($laps) && !$laps[$i]['pit'] && !($laps[$i + 1]['pit'] ?? false) && $added < 2 && $class !== null && $laps[$i]['ms'] > $class * self::OUTLAP_SLOW) {
					$laps[$i]['pit'] = true;
					$laps[$i]['outLap'] = true;
					$added++;
					$marked++;
					$i++;
					$class = $i < count($laps) ? self::around($ref, $laps[$i]['total'], $c['n']) : null;
				}
				$added = 0;
			}
			unset($laps);
			$c = array_merge($c, self::pace($c['lapList']));
		}
		unset($c);
		return $marked;
	}

	/** Stops and stints, from the pit-marked laps; pit lane times from Red Mist's report. */
	private static function stops(array &$c, ?array $pitReport, array $cautions, array $ref): void {
		$laps = $c['lapList'];
		$lane = [];
		foreach ((array) ($pitReport['pitStops'] ?? []) as $p) {
			if ((string) ($p['carNumber'] ?? '') === $c['n'] && isset($p['startLap'], $p['pitDurationMs'])) {
				$lane[] = ['lap' => (int) $p['startLap'], 'ms' => (int) $p['pitDurationMs'], 'used' => false];
			}
		}
		$stops = [];
		$stints = [];
		$run = [];
		$prevTotal = 0;
		$i = 0;
		$count = count($laps);
		while ($i < $count) {
			if (!$laps[$i]['pit']) {
				$run[] = $laps[$i] + ['from' => $prevTotal];
				$prevTotal = $laps[$i]['total'];
				$i++;
				continue;
			}
			if ($run) {
				$stints[] = self::stint($run, $c);
				$run = [];
			}
			$first = $i;
			while ($i < $count && $laps[$i]['pit']) {
				$i++;
			}
			$group = array_slice($laps, $first, $i - $first);
			$cost = 0;
			foreach ($group as $l) {
				$cost += $l['ms'] - (self::around($ref, $l['total'], $c['n']) ?? (int) ($c['median'] ?? $l['ms']));
			}
			// Under a caution a stop can come out "ahead" (the car rejoined at the pack's tail, or the timing line
			// split its laps oddly): that's a free stop, not time gained.
			$cost = max(0, $cost);
			$from = $first > 0 ? $laps[$first - 1]['total'] : 0;
			$to = $group[count($group) - 1]['total'];
			// Under caution when the car came in under one: its in-lap crossed under a caution flag, or the middle of
			// its in-lap falls in a caution. (Any overlap with the stop's two laps would call most stops cautions.)
			$in = $group[0];
			$mid = intdiv($from + $in['total'], 2);
			$under = in_array($in['flag'], self::CAUTION, true);
			foreach ($cautions as $p) {
				$under = $under || ($mid >= $p['from'] && $mid <= $p['to']);
			}
			$laneMs = null;
			foreach ($lane as &$x) {
				if (!$x['used'] && $x['lap'] >= $group[0]['lap'] - 1 && $x['lap'] <= $group[count($group) - 1]['lap'] + 1) {
					$laneMs = ($laneMs ?? 0) + $x['ms'];
					$x['used'] = true;
				}
			}
			unset($x);
			$before = $first > 0 ? $laps[$first - 1]['driver'] : 0;
			$after = $laps[$i]['driver'] ?? $group[count($group) - 1]['driver'];
			$stops[] = [
				'lap' => $group[0]['lap'], 'laps' => count($group), 'from' => $from, 'to' => $to,
				'cost' => $cost, 'lane' => $laneMs, 'caution' => $under,
				'swap' => $before > 0 && $after > 0 && $before !== $after,
				'driverAfter' => $after > 0 ? ($c['driverNames'][$after - 1] ?? null) : null,
			];
			$prevTotal = $to;
		}
		if ($run) {
			$stints[] = self::stint($run, $c);
		}
		$c['stops'] = $stops;
		$c['stints'] = $stints;
		$c['stopCost'] = array_sum(array_column($stops, 'cost'));
		$lanes = array_filter(array_column($stops, 'lane'), fn ($v) => $v !== null);
		$c['laneMs'] = $lanes ? array_sum($lanes) : null;
		$c['cautionStops'] = count(array_filter($stops, fn ($s) => $s['caution']));
		$c['longestStint'] = $stints ? max(array_column($stints, 'laps')) : 0;
	}

	private static function stint(array $run, array $c): array {
		$drivers = array_count_values(array_filter(array_column($run, 'driver')));
		arsort($drivers);
		$d = (int) array_key_first($drivers);
		$green = array_values(array_filter(array_map(fn ($l) => $l['lap'] > 1 && $l['flag'] === self::GREEN ? $l['ms'] : null, $run), fn ($v) => $v !== null && ($c['median'] === null || $v >= $c['median'] * self::JUNK)));
		return [
			'from' => $run[0]['from'], 'to' => $run[count($run) - 1]['total'],
			'firstLap' => $run[0]['lap'], 'lastLap' => $run[count($run) - 1]['lap'], 'laps' => count($run),
			'driver' => $d > 0 ? ($c['driverNames'][$d - 1] ?? null) : null,
			'median' => self::median($green),
		];
	}

	/** Every class lap that wasn't a pit lap, as [end of lap, lap ms, car], by time: what the class was lapping. */
	private static function reference(array $field): array {
		$ref = [];
		foreach ($field as $c) {
			foreach ($c['lapList'] as $l) {
				if ($l['lap'] > 1 && !$l['pit'] && $l['ms'] > 0 && ($c['median'] === null || ($l['ms'] >= $c['median'] * self::JUNK && $l['ms'] < $c['median'] * 4))) {
					$ref[] = [$l['total'], $l['ms'], $c['n']];
				}
			}
		}
		usort($ref, fn ($a, $b) => $a[0] <=> $b[0]);
		return $ref;
	}

	/** The median of the other cars' laps ending within REF_WINDOW_MS of $at, or null when fewer than three did. */
	private static function around(array $ref, int $at, string $car): ?int {
		$lo = 0;
		$hi = count($ref);
		while ($lo < $hi) {   // the first lap ending at or after $at - window
			$mid = intdiv($lo + $hi, 2);
			if ($ref[$mid][0] < $at - self::REF_WINDOW_MS) {
				$lo = $mid + 1;
			} else {
				$hi = $mid;
			}
		}
		$ms = [];
		for ($i = $lo; $i < count($ref) && $ref[$i][0] <= $at + self::REF_WINDOW_MS; $i++) {
			if ($ref[$i][2] !== $car) {
				$ms[] = $ref[$i][1];
			}
		}
		return count($ms) >= 3 ? self::median($ms) : null;
	}

	/**
	 * Cautions: stretches where the cars crossing the line were under a caution flag, from the first such crossing
	 * to the next green one. With the whole field crossing, the edges are within a few seconds.
	 *
	 * @return list<array{from: int, to: int, red: bool}>
	 */
	public static function cautions(array $cars): array {
		$x = [];
		foreach ($cars as $c) {
			foreach ($c['lapList'] as $l) {
				$x[] = [$l['total'], $l['flag']];
			}
		}
		usort($x, fn ($a, $b) => $a[0] <=> $b[0]);
		$out = [];
		$open = null;
		foreach ($x as [$t, $f]) {
			$caution = in_array($f, self::CAUTION, true);
			if ($caution && $open === null) {
				$open = ['from' => $t, 'to' => $t, 'red' => $f === self::RED];
			} elseif ($caution) {
				$open['to'] = $t;
				$open['red'] = $open['red'] || $f === self::RED;
			} elseif ($f === self::GREEN && $open !== null) {
				$open['to'] = $t;
				$out[] = $open;
				$open = null;
			}
		}
		if ($open !== null) {
			$out[] = $open;
		}
		return $out;
	}

	/** Laps led in class, and how often the class lead changed hands. */
	private static function lapsLed(array &$field): void {
		$at = [];
		foreach ($field as $n => $c) {
			foreach ($c['lapList'] as $l) {
				$at[$l['lap']][(string) $n] = $l['total'];
			}
			$field[$n]['led'] = 0;
		}
		ksort($at);
		$prev = null;
		$changes = 0;
		foreach ($at as $lap => $times) {
			asort($times);
			$leader = (string) array_key_first($times);
			$field[$leader]['led']++;
			if ($prev !== null && $leader !== $prev) {
				$changes++;
			}
			$prev = $leader;
		}
		foreach ($field as &$c) {
			$c['leadChanges'] = $changes;
		}
		unset($c);
	}

	private static function facts(array $all, array $field, array $cautions, int $end): array {
		$cautionMs = array_sum(array_map(fn ($p) => $p['to'] - $p['from'], $cautions));
		$first = reset($field);
		return [
			'length' => $end,
			'cars' => count($all),
			'classCars' => count($field),
			'finished' => count(array_filter($field, fn ($c) => !$c['out'])),
			'winnerLaps' => $first['laps'],
			'cautions' => count($cautions),
			'reds' => count(array_filter($cautions, fn ($p) => $p['red'])),
			'cautionMs' => $cautionMs,
			'cautionShare' => $end > 0 ? $cautionMs / $end : 0,
			'leadChanges' => $first['leadChanges'] ?? 0,
			'stops' => array_sum(array_map(fn ($c) => count($c['stops']), $field)),
		];
	}

	/**
	 * Each car's gap to the class winner at each lap (seconds; below zero is ahead), grey for cars not named. Against
	 * the winner, not whoever led that lap: one car's odd crossing would move everyone's line.
	 */
	private static function gapSeries(array $field, array $named): array {
		$lead = [];
		foreach (reset($field)['lapList'] as $l) {
			$lead[$l['lap']] = $l['total'];
		}
		$series = [];
		$cap = 0.0;
		foreach ($field as $n => $c) {
			$v = [];
			foreach ($c['lapList'] as $l) {
				if (isset($lead[$l['lap']])) {
					$v[$l['lap']] = ($l['total'] - $lead[$l['lap']]) / 1000;
				}
			}
			$isNamed = isset($named[(string) $n]);
			if ($isNamed && $v) {
				$cap = max($cap, max($v));
			}
			$series[] = self::series($c, $named, $v);
		}
		// Named cars set the scale; a car far behind runs off the top rather than flattening everyone else.
		usort($series, fn ($a, $b) => (int) $b['muted'] <=> (int) $a['muted']);
		return ['xs' => array_keys($lead), 'series' => $series, 'cap' => $cap > 0 ? $cap * 1.08 : null];
	}

	/** The average of each car's N fastest green laps, for N = 1, 2, 3…: how quickly its pace falls away. */
	private static function paceSeries(array $field, array $named): array {
		$max = 0;
		$series = [];
		foreach ($field as $c) {
			$v = [];
			$sum = 0;
			foreach ($c['green'] as $i => $ms) {
				$sum += $ms;
				$v[$i + 1] = $sum / ($i + 1) / 1000;
			}
			$max = max($max, count($v));
			if ($v) {
				$s = self::series($c, $named, $v);
				$s['lap'] = true;
				$series[] = $s;
			}
		}
		usort($series, fn ($a, $b) => (int) $b['muted'] <=> (int) $a['muted']);
		$named = array_filter($series, fn ($s) => !$s['muted']);
		$cap = $named ? max(array_map(fn ($s) => max($s['values']), $named)) * 1.01 : null;
		return ['xs' => $max ? range(1, $max) : [], 'series' => $series, 'cap' => $cap];
	}

	private static function series(array $c, array $named, array $values): array {
		$slot = $named[$c['n']] ?? null;
		return ['name' => '#' . $c['n'], 'unit' => 's', 'corner' => '', 'dashed' => false, 'neutral' => $slot === null, 'muted' => $slot === null,
			'lap' => false, 'decimals' => 1, 'color' => $slot, 'values' => $values];
	}

	/**
	 * Our car against the class winner (or, when we won, the car behind): the gap at the last lap we both
	 * completed, split into green-flag pace, stops, and the rest. An estimate, said so on the page.
	 */
	private static function compare(array $field, ?string $ours): ?array {
		if ($ours === null || !isset($field[$ours]) || count($field) < 2) {
			return null;
		}
		$us = $field[$ours];
		$keys = array_keys($field);
		$them = $field[(string) ($us['pos'] === 1 ? $keys[1] : $keys[0])];
		$lap = min($us['laps'], $them['laps']);
		$at = fn ($c) => self::totalAt($c, $lap);
		if ($at($us) === null || $at($them) === null || $us['median'] === null || $them['median'] === null) {
			return null;
		}
		$gap = $at($us) - $at($them);
		$stopsTo = fn ($c) => array_values(array_filter($c['stops'], fn ($s) => $s['lap'] <= $lap));
		$greenTo = count(array_filter($us['lapList'], fn ($l) => $l['lap'] <= $lap && $l['lap'] > 1 && !$l['pit'] && $l['flag'] === self::GREEN));
		$pace = (int) round(($us['median'] - $them['median']) * $greenTo);
		$stops = array_sum(array_column($stopsTo($us), 'cost')) - array_sum(array_column($stopsTo($them), 'cost'));
		return [
			'them' => $them, 'us' => $us, 'lap' => $lap, 'gap' => $gap,
			'pace' => $pace, 'paceEach' => $us['median'] - $them['median'], 'greenLaps' => $greenTo,
			'stops' => $stops, 'ourStops' => count($stopsTo($us)), 'theirStops' => count($stopsTo($them)),
			'ourCaution' => count(array_filter($stopsTo($us), fn ($s) => $s['caution'])), 'theirCaution' => count(array_filter($stopsTo($them), fn ($s) => $s['caution'])),
			'rest' => $gap - $pace - $stops,
			'lapsDown' => $them['laps'] - $us['laps'],
		];
	}

	/** Every driver in the class: laps, time in the car, pace. Fastest median green lap first. */
	private static function drivers(array $field): array {
		$out = [];
		foreach ($field as $c) {
			$by = [];
			foreach ($c['lapList'] as $l) {
				if ($l['driver'] < 1) {
					continue;
				}
				$d = &$by[$l['driver']];
				$d['laps'] = ($d['laps'] ?? 0) + 1;
				$d['ms'] = ($d['ms'] ?? 0) + $l['ms'];
				if ($l['lap'] > 1 && !$l['pit'] && $l['flag'] === self::GREEN && $l['ms'] >= ($c['median'] ?? 0) * self::JUNK) {
					$d['green'][] = $l['ms'];
				}
				unset($d);
			}
			foreach ($by as $i => $d) {
				$g = $d['green'] ?? [];
				sort($g);
				$out[] = ['name' => $c['driverNames'][$i - 1] ?? '?', 'car' => $c['n'], 'ours' => $c['ours'], 'laps' => $d['laps'], 'ms' => $d['ms'],
					'best' => $g[0] ?? null, 'median' => self::median($g), 'greenLaps' => count($g)];
			}
		}
		usort($out, fn ($a, $b) => [$a['median'] === null, $a['median']] <=> [$b['median'] === null, $b['median']]);
		return $out;
	}

	private static function gapText(array $c, array $leader): string {
		if ($c['laps'] < $leader['laps']) {
			$n = $leader['laps'] - $c['laps'];
			return '+' . $n . ' lap' . ($n === 1 ? '' : 's');
		}
		return '+' . self::duration($c['total'] - $leader['total']);
	}

	private static function totalAt(array $c, int $lap): ?int {
		foreach ($c['lapList'] as $l) {
			if ($l['lap'] === $lap) {
				return $l['total'];
			}
		}
		return null;
	}

	private static function lapOf(array $laps, int $ms): ?int {
		foreach ($laps as $l) {
			if ($l['ms'] === $ms && !$l['pit']) {
				return $l['lap'];
			}
		}
		return null;
	}

	/** 1:02.345, 12:03.4, 1:02:03 as fits the size. */
	public static function duration(?int $ms, bool $signed = false): string {
		if ($ms === null) {
			return '–';
		}
		$sign = $ms < 0 ? '−' : ($signed ? '+' : '');
		$ms = abs($ms);
		if ($ms >= 3600000) {
			return $sign . intdiv($ms, 3600000) . ':' . sprintf('%02d:%02d', intdiv($ms % 3600000, 60000), intdiv($ms % 60000, 1000));
		}
		if ($ms >= 60000) {
			return $sign . intdiv($ms, 60000) . ':' . sprintf('%04.1f', ($ms % 60000) / 1000);
		}
		return $sign . number_format($ms / 1000, 1);
	}

	/** A lap time: 2:22.344. */
	public static function lap(?int $ms): string {
		return $ms === null ? '–' : intdiv($ms, 60000) . ':' . sprintf('%06.3f', ($ms % 60000) / 1000);
	}

	/**
	 * The named cars' stops lined up to compare (the pit chart and table): each car's stops in lap windows (a round
	 * of stops: PIT_WINDOW_GAP), with the class's median pit lane time in each window to measure against, and the
	 * chart's scale (PIT_CAP). Each stop gets 'pitLane': its pit lane time, or null when there is none or it is too short
	 * to be real (PIT_FLOOR: a timing error would look like the race's best stop).
	 *
	 * @return array{cars: list<array>, windows: list<array{from: int, to: int, median: ?int, stops: int}>, cap: int, classMedian: ?int}
	 */
	private static function pits(array $field, array $named): array {
		$raw = [];
		foreach ($field as $c) {
			foreach ($c['stops'] as $s) {
				if (($s['lane'] ?? 0) > 0) {
					$raw[] = (int) $s['lane'];
				}
			}
		}
		$floor = (int) round((self::median($raw) ?? 0) * self::PIT_FLOOR);
		$lane = fn (array $s): ?int => ($s['lane'] ?? 0) > 0 && $s['lane'] >= $floor ? (int) $s['lane'] : null;
		$cars = [];
		foreach ($field as $n => $c) {
			if (isset($named[(string) $n])) {
				$stops = array_map(fn ($s) => $s + ['pitLane' => $lane($s)], $c['stops']);
				$cars[] = ['n' => (string) $n, 'pos' => $c['pos'], 'ours' => $c['ours'], 'color' => $named[(string) $n], 'stops' => $stops];
			}
		}
		$laps = [];
		foreach ($cars as $c) {
			foreach ($c['stops'] as $s) {
				$laps[] = (int) $s['lap'];
			}
		}
		sort($laps);
		$windows = [];
		foreach ($laps as $l) {
			$last = count($windows) - 1;
			if ($last >= 0 && $l <= $windows[$last]['to'] + self::PIT_WINDOW_GAP) {
				$windows[$last]['to'] = $l;
			} else {
				$windows[] = ['from' => $l, 'to' => $l];
			}
		}
		$in = fn (array $s, array $w) => $s['lap'] >= $w['from'] && $s['lap'] <= $w['to'];
		foreach ($windows as &$w) {
			$v = [];
			foreach ($field as $c) {
				foreach ($c['stops'] as $s) {
					if ($in($s, $w) && $lane($s) !== null) {
						$v[] = $lane($s);
					}
				}
			}
			$w['median'] = self::median($v);
			$w['stops'] = count($v);
		}
		unset($w);
		$all = [];
		foreach ($cars as &$c) {
			$c['byWindow'] = [];
			foreach ($c['stops'] as $s) {
				foreach ($windows as $wi => $w) {
					if ($in($s, $w)) {
						$c['byWindow'][$wi][] = $s;
						break;
					}
				}
			}
			$v = array_values(array_filter(array_column($c['stops'], 'pitLane'), fn ($x) => $x !== null));
			$c['laneMedian'] = self::median($v);
			$c['laneTotal'] = $v ? array_sum($v) : null;
			$all = array_merge($all, $v);
		}
		unset($c);
		$classAll = [];
		foreach ($field as $c) {
			foreach ($c['stops'] as $s) {
				if ($lane($s) !== null) {
					$classAll[] = $lane($s);
				}
			}
		}
		// The scale: the longest stop that isn't far off the rest, up to the next 30 seconds.
		$mid = self::median($all) ?? 60000;
		$onScale = array_filter($all, fn ($x) => $x <= $mid * self::PIT_CAP);
		$cap = (int) (ceil(max(60000, $onScale ? max($onScale) : $mid) / 30000) * 30000);
		return ['cars' => $cars, 'windows' => $windows, 'cap' => $cap, 'classMedian' => self::median($classAll), 'floor' => $floor];
	}

	private static function median(array $v): ?int {
		if (!$v) {
			return null;
		}
		sort($v);
		$n = count($v);
		return (int) round($n % 2 ? $v[intdiv($n, 2)] : ($v[$n / 2 - 1] + $v[$n / 2]) / 2);
	}
}
