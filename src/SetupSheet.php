<?php
declare(strict_types=1);

namespace RaceWorks;

/**
 * Setup sheet templates and comparisons.
 *
 * A template is plain text, one field per line, so a crew chief can edit the
 * sheet without touching the database:
 *
 *     ## Alignment
 *     Camber | deg | corners
 *     Caster | deg | axle
 *     ## Aero
 *     Rear wing | deg
 *
 *   "## Name"                 starts a section
 *   "Label | unit | layout"   is a field; unit and layout are optional
 *   layout: corners  → FL FR RL RR
 *           axle     → Front / Rear
 *           front    → one value, drawn at the front of the car on the printed sheet
 *           rear     → one value, drawn at the rear
 *           single   → one value, listed with its section under the car (the default)
 *   Lines starting with # (one hash) are comments.
 *
 * Values are saved as text keyed by field ("alignment.camber" → {FL: "-3.2", ...}),
 * so a field can hold "3 clicks" or "-3.2" alike. Comparing two setups is
 * comparing those strings.
 */
final class SetupSheet {
	public const CORNERS = ['FL', 'FR', 'RL', 'RR'];
	public const AXLE = ['F' => 'Front', 'R' => 'Rear'];

	public const DEFAULT_TEMPLATE = <<<'TXT'
# Edit freely: "## Section", then one field per line as  Label | unit | corners/axle/front/rear/single
## Tires
Cold pressure | psi | corners
Hot pressure (target) | psi | corners
Compound / set |  |
## Alignment
Camber | deg | corners
Toe | mm | corners
Caster | deg | axle
## Ride & springs
Ride height | mm | corners
Corner weight | lb | corners
Spring rate | lb/in | corners
Bump stop gap | mm | corners
## Dampers
Low-speed bump | clicks | corners
High-speed bump | clicks | corners
Rebound | clicks | corners
## Bars & aero
Anti-roll bar | setting | axle
Rear wing | deg | rear
Front splitter / dive planes |  | front
## Brakes & driveline
Brake bias | % front
Brake pads |  | axle
Diff preload | Nm
## Other
Fuel at start | L
Ballast | kg
Electronics (TC / ABS map) |  |
TXT;

	/**
	 * Parse a template into sections and fields.
	 * @return array<int, array{title: string, fields: array<int, array{key: string, label: string, unit: string, layout: string, place: string}>}>
	 */
	public static function parse(string $definition): array {
		$sections = [];
		$current = null;
		$used = [];
		foreach (preg_split('/\R/', $definition) as $line) {
			$line = trim($line);
			if ($line === '' || (str_starts_with($line, '#') && !str_starts_with($line, '##'))) {
				continue;
			}
			if (str_starts_with($line, '##')) {
				$sections[] = ['title' => trim(substr($line, 2)), 'fields' => []];
				$current = count($sections) - 1;
				continue;
			}
			if ($current === null) {
				$sections[] = ['title' => 'Setup', 'fields' => []];
				$current = 0;
			}
			$parts = array_map('trim', explode('|', $line));
			$label = $parts[0];
			if ($label === '') {
				continue;
			}
			// Where a one-value field sits on the printed car: 'front', 'rear', or '' (with its section, under the car).
			$layout = strtolower($parts[2] ?? '');
			$place = in_array($layout, ['front', 'rear'], true) ? $layout : '';
			$layout = in_array($layout, ['corners', 'axle'], true) ? $layout : 'single';
			$key = self::slug($sections[$current]['title']) . '.' . self::slug($label);
			// Two fields with the same name in one section still need different keys.
			$base = $key;
			for ($i = 2; isset($used[$key]); $i++) {
				$key = $base . '-' . $i;
			}
			$used[$key] = true;
			$sections[$current]['fields'][] = ['key' => $key, 'label' => $label, 'unit' => $parts[1] ?? '', 'layout' => $layout, 'place' => $place];
		}
		return array_values(array_filter($sections, fn ($s) => $s['fields'] !== []));
	}

	/**
	 * The fields arranged on a drawing of the car, for the printed sheet: each corner's corner fields, the front's
	 * and rear's axle fields and placed single fields, and the other single fields by section. Each entry keeps its
	 * section's title, so a box can head a run of fields from a new section.
	 *
	 * @return array{corners: array<string, list<array{section: string, field: array, slot: string}>>,
	 *               front: list<array{section: string, field: array, slot: string}>,
	 *               rear: list<array{section: string, field: array, slot: string}>,
	 *               rest: list<array{title: string, fields: list<array>}>}
	 */
	public static function onCar(array $sections): array {
		$out = ['corners' => array_fill_keys(self::CORNERS, []), 'front' => [], 'rear' => [], 'rest' => []];
		foreach ($sections as $section) {
			$rest = [];
			foreach ($section['fields'] as $field) {
				$at = ['section' => $section['title'], 'field' => $field];
				if ($field['layout'] === 'corners') {
					foreach (self::CORNERS as $c) {
						$out['corners'][$c][] = $at + ['slot' => $c];
					}
				} elseif ($field['layout'] === 'axle') {
					$out['front'][] = $at + ['slot' => 'F'];
					$out['rear'][] = $at + ['slot' => 'R'];
				} elseif (($field['place'] ?? '') !== '') {
					$out[$field['place']][] = $at + ['slot' => ''];
				} else {
					$rest[] = $field;
				}
			}
			if ($rest) {
				$out['rest'][] = ['title' => $section['title'], 'fields' => $rest];
			}
		}
		return $out;
	}

	/**
	 * Several templates' sections as one sheet, for setups side by side: the first template's order, then any field
	 * only the others have, added to its section (or a new section at the end). A field is the same field when its
	 * key is, so setups from two templates line up wherever they share fields.
	 */
	public static function merge(array $sheets): array {
		$merged = [];
		$seen = [];
		foreach ($sheets as $sections) {
			foreach ($sections as $section) {
				$at = null;
				foreach ($merged as $i => $m) {
					if ($m['title'] === $section['title']) {
						$at = $i;
					}
				}
				foreach ($section['fields'] as $field) {
					if (isset($seen[$field['key']])) {
						continue;
					}
					$seen[$field['key']] = true;
					if ($at === null) {
						$merged[] = ['title' => $section['title'], 'fields' => []];
						$at = count($merged) - 1;
					}
					$merged[$at]['fields'][] = $field;
				}
			}
		}
		return $merged;
	}

	/**
	 * For setups in order, the cells that changed: a value that differs from the last value that cell had in an
	 * earlier setup (or baseline). A blank is never a change, and the first value a cell gets is not one either.
	 * A setdown is compared with the setup before it, but the next setup is compared with that setup, not with the
	 * setdown: a setdown measures what a session did, a setup is what the crew set. A tech check is a record for the
	 * scrutineers: it shows no changes and is never compared against.
	 *
	 * @param list<array> $valuesList each setup's values, oldest first
	 * @param list<string> $kinds each one's kind (setup, baseline, setdown, tech); missing means setup
	 * @return list<array<string, string>> per setup, "key|slot" => the value it changed from
	 */
	public static function changesAlong(array $sections, array $valuesList, array $kinds = []): array {
		$last = [];
		$out = [];
		foreach ($valuesList as $i => $values) {
			$kind = $kinds[$i] ?? 'setup';
			$changed = [];
			if ($kind === 'tech') {
				$out[] = $changed;
				continue;
			}
			foreach ($sections as $section) {
				foreach ($section['fields'] as $field) {
					foreach (self::slots($field) as $slot) {
						$v = self::value($values, $field, $slot);
						if ($v === '') {
							continue;
						}
						$cell = $field['key'] . '|' . $slot;
						if (isset($last[$cell]) && $last[$cell] !== $v) {
							$changed[$cell] = $last[$cell];
						}
						if ($kind !== 'setdown') {
							$last[$cell] = $v;
						}
					}
				}
			}
			$out[] = $changed;
		}
		return $out;
	}

	/** The sub-values a field has: ['FL','FR','RL','RR'], ['F','R'] or [''] for a single value. */
	public static function slots(array $field): array {
		return match ($field['layout']) {
			'corners' => self::CORNERS,
			'axle' => array_keys(self::AXLE),
			default => [''],
		};
	}

	/** Read submitted values for every field: values[key][slot] → array keyed the same way, blanks dropped. */
	public static function collect(array $sections, array $input): array {
		$values = [];
		foreach ($sections as $section) {
			foreach ($section['fields'] as $field) {
				$raw = $input[$field['key']] ?? null;
				foreach (self::slots($field) as $slot) {
					$value = is_array($raw) ? ($raw[$slot === '' ? '_' : $slot] ?? '') : ($slot === '' ? $raw : '');
					$value = mb_substr(trim((string) $value), 0, 60);
					if ($value === '') {
						continue;
					}
					if ($slot === '') {
						$values[$field['key']] = $value;
					} else {
						$values[$field['key']][$slot] = $value;
					}
				}
			}
		}
		return $values;
	}

	/** One value: a single field's text, or one corner/axle of a split field. */
	public static function value(array $values, array $field, string $slot): string {
		$v = $values[$field['key']] ?? null;
		if ($slot === '') {
			return is_string($v) ? $v : '';
		}
		return is_array($v) ? (string) ($v[$slot] ?? '') : '';
	}

	/**
	 * Every value that differs between two setups.
	 * @return array<int, array{section: string, label: string, slot: string, unit: string, from: string, to: string, delta: ?float}>
	 */
	public static function diff(array $sections, array $from, array $to): array {
		$changes = [];
		foreach ($sections as $section) {
			foreach ($section['fields'] as $field) {
				foreach (self::slots($field) as $slot) {
					$a = self::value($from, $field, $slot);
					$b = self::value($to, $field, $slot);
					if ($a === $b) {
						continue;
					}
					$delta = (is_numeric($a) && is_numeric($b)) ? (float) $b - (float) $a : null;
					$changes[] = [
						'section' => $section['title'],
						'label' => $field['label'],
						'slot' => $slot,
						'unit' => $field['unit'],
						'from' => $a,
						'to' => $b,
						'delta' => $delta,
					];
				}
			}
		}
		return $changes;
	}

	/** "+0.2" / "-1" / "" — how a change reads on the sheet. */
	public static function formatDelta(?float $delta): string {
		if ($delta === null || abs($delta) < 1e-9) {
			return '';
		}
		$text = rtrim(rtrim(number_format(abs($delta), 3, '.', ''), '0'), '.');
		return ($delta > 0 ? '+' : '−') . $text;
	}

	private static function slug(string $text): string {
		$slug = trim((string) preg_replace('/[^a-z0-9]+/', '-', strtolower($text)), '-');
		return $slug !== '' ? $slug : 'field';
	}
}
