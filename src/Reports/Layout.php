<?php
declare(strict_types=1);

namespace RaceWorks\Reports;

/**
 * A report layout: the logger export's columns as named channels, grouped
 * into report sections. See docs/plan-session-reports.md.
 *
 * A channel is ['name', 'columns' (the export headers it may have, first
 * found wins), 'unit', 'group', 'show', 'corner', 'decimals', 'valid_min',
 * 'valid_max'] (a reading outside the valid range is a sensor's "no reading":
 * see range()).
 */
final class Layout {
	public const SHOW = [
		'line' => 'Line',
		'dashed' => 'Dashed line',
		'steps' => 'Steps, own chart',
		'max' => 'Tile: highest',
		'min' => 'Tile: lowest',
		'last' => 'Tile: last, with change',
		'table' => 'Lap table only',
		'hide' => 'Not shown',
	];
	public const CORNERS = ['FL', 'FR', 'RL', 'RR'];
	public const MAX_CHANNELS = 120;

	/**
	 * A tire sensor (TPMS) that isn't reading sends a value no tire runs at
	 * (6+ bar, a hot temperature), which would be the session's peak. With
	 * no range of its own, a corner's tire pressure or temperature is valid
	 * up to these, by unit: well over any real reading, under the no-reading one.
	 */
	public const TIRE_MAX = ['psi' => 75.0, 'bar' => 5.2, 'kpa' => 520.0, '°c' => 150.0, 'c' => 150.0, '°f' => 300.0, 'f' => 300.0];

	/** Likewise a speed (any channel in kph or mph): a spike no car reaches (650 kph on an out lap) is no reading. */
	public const SPEED_MAX = ['kph' => 400.0, 'km/h' => 400.0, 'kmh' => 400.0, 'mph' => 250.0];

	/** Sections a guessed layout puts first, in this order; anything else follows. */
	private const GROUP_ORDER = ['Performance', 'Tires', 'Engine & gearbox', 'Fuel', 'Brakes', 'Driver settings', 'Life', 'Electrical', 'Other'];

	/**
	 * @param array<int, array> $channels
	 */
	public function __construct(public readonly string $name, public readonly array $channels, public readonly ?string $lapTime) {
	}

	public static function fromRow(array $row): self {
		$channels = json_decode((string) ($row['channels_json'] ?? ''), true);
		return new self((string) $row['name'], self::clean(is_array($channels) ? $channels : []), $row['lap_time_channel'] ?? null);
	}

	/**
	 * Channel rows as a form or the database gives them, made safe: names
	 * unique, columns split, unknown choices dropped. Rows with no name are
	 * left out; rows keep their order, but a group's rows are kept together
	 * (where its first row is), since that is how the report reads.
	 *
	 * @param array<int, mixed> $rows
	 * @return list<array>
	 */
	public static function clean(array $rows): array {
		$out = [];
		$names = [];
		foreach ($rows as $r) {
			if (!is_array($r)) {
				continue;
			}
			$name = mb_substr(trim((string) ($r['name'] ?? '')), 0, 60);
			if ($name === '' || isset($names[mb_strtolower($name)]) || count($out) >= self::MAX_CHANNELS) {
				continue;
			}
			$names[mb_strtolower($name)] = true;
			$columns = is_array($r['columns'] ?? null) ? $r['columns'] : explode(',', (string) ($r['columns'] ?? ''));
			$columns = array_values(array_unique(array_filter(array_map(fn ($c) => mb_substr(trim((string) $c), 0, 80), $columns), fn ($c) => $c !== '')));
			$show = (string) ($r['show'] ?? 'line');
			$corner = strtoupper(trim((string) ($r['corner'] ?? '')));
			$decimals = $r['decimals'] ?? null;
			$bound = fn ($v) => is_numeric($v) && is_finite((float) $v) ? (float) $v : null;
			[$lo, $hi] = [$bound($r['valid_min'] ?? null), $bound($r['valid_max'] ?? null)];
			if ($lo !== null && $hi !== null && $lo > $hi) {
				[$lo, $hi] = [$hi, $lo];
			}
			$out[] = [
				'name' => $name,
				'columns' => $columns ?: [$name],
				'unit' => mb_substr(trim((string) ($r['unit'] ?? '')), 0, 16),
				'group' => mb_substr(trim((string) ($r['group'] ?? '')), 0, 40) ?: 'Other',
				'show' => isset(self::SHOW[$show]) ? $show : 'line',
				'corner' => in_array($corner, self::CORNERS, true) ? $corner : '',
				'decimals' => $decimals === null || $decimals === '' ? null : max(0, min(4, (int) $decimals)),
				'valid_min' => $lo,
				'valid_max' => $hi,
			];
		}
		// Keep each group together, where its first channel is.
		$first = [];
		foreach ($out as $i => $c) {
			$first[$c['group']] ??= $i;
		}
		$order = array_keys($out);
		usort($order, fn ($a, $b) => [$first[$out[$a]['group']], $a] <=> [$first[$out[$b]['group']], $b]);
		return array_map(fn ($i) => $out[$i], $order);
	}

	/**
	 * The range a channel's readings are valid in, [min, max] (null: no
	 * limit): its own if it has one, else a tire or speed channel's
	 * default (defaultMax); a reading outside is no reading.
	 *
	 * @return array{0: ?float, 1: ?float}
	 */
	public static function range(array $c): array {
		$lo = $c['valid_min'] ?? null;
		$hi = $c['valid_max'] ?? null;
		if ($lo !== null || $hi !== null) {
			return [$lo, $hi];
		}
		return [null, self::defaultMax($c)];
	}

	/** A channel's default ceiling, by its unit: a corner tire channel's (TIRE_MAX) or a speed's (SPEED_MAX); null for any other. */
	public static function defaultMax(array $c): ?float {
		$unit = mb_strtolower(trim((string) ($c['unit'] ?? '')));
		if (($c['group'] ?? '') === 'Tires' && ($c['corner'] ?? '') !== '') {
			return self::TIRE_MAX[$unit] ?? null;
		}
		return self::SPEED_MAX[$unit] ?? null;
	}

	/** A lap time channel (in seconds, named for a lap time): the report sets its glitch laps aside, as it does the main one's. */
	public static function isLapTime(array $c): bool {
		return ($c['unit'] ?? '') === 's' && (bool) preg_grep('/lap\s*_?time|laptime/i', array_merge([(string) ($c['name'] ?? '')], (array) ($c['columns'] ?? [])));
	}

	/** The section names, in report order. @return list<string> */
	public function groups(): array {
		return array_values(array_unique(array_column($this->channels, 'group')));
	}

	/**
	 * channel name => the import column it reads (the first of its columns
	 * the import has, case and spacing ignored). Channels the import doesn't
	 * have are left out.
	 *
	 * @param list<string> $importColumns
	 * @return array<string, string>
	 */
	public function match(array $importColumns): array {
		$have = [];
		foreach ($importColumns as $c) {
			$have[self::key($c)] ??= $c;
		}
		$out = [];
		foreach ($this->channels as $ch) {
			foreach ($ch['columns'] as $c) {
				if (isset($have[self::key($c)])) {
					$out[$ch['name']] = $have[self::key($c)];
					break;
				}
			}
		}
		return $out;
	}

	/**
	 * A layout guessed from an import's column names: lap time and speed
	 * under Performance, corner pressures and temperatures under Tires,
	 * water, oil and gearbox under Engine & gearbox, and so on. Columns it
	 * can't place go under Other, in the lap table only.
	 *
	 * @param list<string> $columns
	 */
	public static function guess(array $columns, string $name = 'Guessed from the export'): self {
		$rows = [];
		$lapTime = null;
		foreach ($columns as $col) {
			$row = self::guessColumn($col);
			if ($row['show'] === 'line' && $row['group'] === 'Performance' && $lapTime === null && preg_match('/lap\s*_?time|laptime/i', $col)) {
				$lapTime = $row['name'];
			}
			$rows[] = $row;
		}
		// Sections in the usual order, channels in the export's order within each.
		$rank = array_flip(self::GROUP_ORDER);
		$keys = array_keys($rows);
		usort($keys, fn ($a, $b) => [$rank[$rows[$a]['group']] ?? 99, $a] <=> [$rank[$rows[$b]['group']] ?? 99, $b]);
		return new self($name, self::clean(array_map(fn ($k) => $rows[$k], $keys)), $lapTime);
	}

	/** One column's guessed channel row. */
	public static function guessColumn(string $col): array {
		$k = ' ' . trim((string) preg_replace('/[^a-z0-9]+/', ' ', strtolower($col))) . ' ';
		$corner = '';
		foreach (['FL' => '/ (fl|lf|front left) /', 'FR' => '/ (fr|rf|front right) /', 'RL' => '/ (rl|lr|rear left) /', 'RR' => '/ (rr|rear right) /'] as $c => $re) {
			if (preg_match($re, str_replace('_', ' ', $k))) {
				$corner = $c;
				break;
			}
		}
		$unit = self::unitIn($col);
		[$group, $show] = match (true) {
			(bool) preg_match('/best ?lap|bestlap/', $k) => ['Performance', 'hide'],   // the report draws its own running best
			(bool) preg_match('/lap ?time|laptime/', $k) => ['Performance', 'line'],
			(bool) preg_match('/speed|vmax| kph | mph /', $k) => ['Performance', 'line'],
			(bool) preg_match('/odo|odometer|distance| life /', $k) => ['Life', 'last'],
			(bool) preg_match('/brake|disc|pad|brk/', $k) => ['Brakes', 'line'],
			$corner !== '' && (bool) preg_match('/press|psi|bar|tpms|tire|tyre|temp| ws /', $k) => ['Tires', 'line'],
			(bool) preg_match('/fuel/', $k) => ['Fuel', 'line'],
			(bool) preg_match('/water|coolant|oil|gbx|gear|clutch|tmot|toil|intake|intk|iat|engine|eng /', $k) => ['Engine & gearbox', 'line'],
			(bool) preg_match('/ (abs|tc\d?|tc ?(man)?\d?|traction|map|setting|switch|pos) /', $k) => ['Driver settings', 'steps'],
			(bool) preg_match('/volt|batt/', $k) => ['Electrical', 'line'],
			default => ['Other', 'table'],
		};
		if ($unit === '' && $group === 'Tires') {
			$unit = preg_match('/psi/', $k) ? 'psi' : (preg_match('/ bar /', $k) ? 'bar' : (preg_match('/temp/', $k) ? '°C' : ''));
		}
		if ($group === 'Performance' && preg_match('/lap ?time|laptime/', $k)) {
			$unit = 's';
		}
		return ['name' => mb_substr($col, 0, 60), 'columns' => [$col], 'unit' => $unit, 'group' => $group, 'show' => $show, 'corner' => $corner, 'decimals' => null, 'valid_min' => null, 'valid_max' => null];
	}

	/**
	 * The unit written in a header: "Oil (°C)" → °C, "Speed [kph]" → kph, "ecu_tmot (°C)mean" → °C.
	 * Only what reads as a unit: "TC1 (Man1)" has none.
	 */
	public static function unitIn(string $col): string {
		return preg_match('/[(\[]\s*(°?[CF]|kph|km\/h|mph|psi|bar|kpa|%|m?s|V|A|l|ltr|litres?|liters?|gal|km|mi|m|mm|rpm|deg|°|°\/s|G|g|Nm|kW|hp|l\/lap|gal\/lap)\s*[)\]]/iu', $col, $m) ? trim($m[1]) : '';
	}

	private static function key(string $s): string {
		return mb_strtolower((string) preg_replace('/\s+/', ' ', trim($s)));
	}
}
