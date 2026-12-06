<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

/**
 * Suggested names for new parts and sets: the next in the series the team
 * already uses. "979-T24" is followed by "979-T25"; the corners of that set
 * are named the way the newest set's corners are ("979-T24-FL" gives
 * "979-T25-FL", "979-T24FL" gives "979-T25FL").
 *
 * The number that counts up is the last run of digits in the name, and its
 * zero padding is kept ("S09" → "S10", "S099" → "S100"). A series is every
 * name that differs only in that number, so the next one is one past the
 * highest, not past the newest: T20, T24, T25 gives T26.
 *
 * The pure functions (next, joiner, cornerSerials) take names and return
 * names; suggestions() reads the team's sets and parts for the Add parts page.
 */
final class PartNaming {
	/**
	 * The next name in $latest's series, one past the highest number among
	 * $names in the same series and not already in $names. Null when $latest
	 * has no number to count up.
	 *
	 * @param list<string> $names every name in use (any series)
	 */
	public static function next(string $latest, array $names): ?string {
		$split = self::split($latest);
		if ($split === null) {
			return null;
		}
		[$before, $digits, $after] = $split;
		$high = (int) $digits;
		$width = strlen($digits);
		$taken = [];
		foreach ($names as $name) {
			$taken[mb_strtolower($name)] = true;
			$s = self::split($name);
			if ($s !== null && $s[0] === $before && $s[2] === $after) {
				$high = max($high, (int) $s[1]);
			}
		}
		for ($n = $high + 1; ; $n++) {
			$candidate = $before . str_pad((string) $n, $width, '0', STR_PAD_LEFT) . $after;
			if (!isset($taken[mb_strtolower($candidate)])) {
				return $candidate;
			}
		}
	}

	/**
	 * What goes between a set's name and a corner label in its parts'
	 * serials, read from a set's members: "979-T24" with "979-T24-FL" gives
	 * "-". Null when no member is named that way, or members disagree.
	 *
	 * @param array<string, string> $serialsBySlot slot (FL…) => serial
	 */
	public static function joiner(string $setName, array $serialsBySlot): ?string {
		$found = null;
		foreach ($serialsBySlot as $slot => $serial) {
			$slot = (string) $slot;
			if ($slot === '' || mb_strlen($serial) < mb_strlen($setName) + mb_strlen($slot)
				|| mb_strtolower(mb_substr($serial, 0, mb_strlen($setName))) !== mb_strtolower($setName)
				|| mb_strtolower(mb_substr($serial, -mb_strlen($slot))) !== mb_strtolower($slot)) {
				continue;
			}
			$middle = mb_substr($serial, mb_strlen($setName), mb_strlen($serial) - mb_strlen($setName) - mb_strlen($slot));
			if ($found !== null && $found !== $middle) {
				return null;
			}
			$found = $middle;
		}
		return $found;
	}

	/**
	 * A set's part serials: its name, the joiner and each position.
	 *
	 * @param list<string> $positions
	 * @return list<string>
	 */
	public static function cornerSerials(string $setName, string $joiner, array $positions): array {
		return array_map(fn ($p) => $setName . $joiner . $p, $positions);
	}

	/**
	 * For each part type with sets: the next set name per axle ('' = a whole
	 * set, 'front'/'rear' for pads and discs) and how that type's newest set
	 * names its corners.
	 *
	 * @return array<string, array{sets: array<string, string>, joiner: string}>
	 */
	public static function suggestions(Scope $s): array {
		$out = [];
		$sets = $s->all('SELECT id, part_type_id, axle, name FROM part_sets WHERE team_id = :team_id ORDER BY created_at DESC, id DESC');
		$byType = [];
		foreach ($sets as $set) {
			$byType[$set['part_type_id']][] = $set;
		}
		foreach ($byType as $typeId => $typeSets) {
			$names = array_column($typeSets, 'name');
			$next = [];
			foreach ($typeSets as $set) {
				$axle = (string) ($set['axle'] ?? '');
				if (!isset($next[$axle])) {
					$name = self::next((string) $set['name'], $names);
					if ($name !== null) {
						$next[$axle] = $name;
					}
				}
			}
			$out[$typeId] = ['sets' => $next, 'joiner' => self::typeJoiner($s, $typeSets)];
		}
		return $out;
	}

	/**
	 * The next serial for a single part of a type, or null: counted from the
	 * type's parts that aren't in a set (a set's corners are named after the
	 * set, so the next of those comes with the next set, not one at a time).
	 */
	public static function nextSerial(Scope $s, string $typeId): ?string {
		$list = $s->column(
			'SELECT p.serial FROM parts p WHERE p.team_id = :team_id AND p.part_type_id = :type
			 AND NOT EXISTS (SELECT 1 FROM part_set_members m WHERE m.team_id = p.team_id AND m.part_id = p.id)
			 ORDER BY p.created_at DESC, p.id DESC',
			['type' => $typeId],
		);
		return $list ? self::next((string) $list[0], array_map('strval', $list)) : null;
	}

	/**
	 * The joiner the type's newest set with members named after it uses; with
	 * none, '' (the set name followed straight by the corner: "979-T25FL").
	 *
	 * @param list<array> $typeSets newest first
	 */
	private static function typeJoiner(Scope $s, array $typeSets): string {
		foreach (array_slice($typeSets, 0, 10) as $set) {
			$members = $s->all(
				'SELECT m.slot, p.serial FROM part_set_members m JOIN parts p ON p.id = m.part_id AND p.team_id = m.team_id
				 WHERE m.team_id = :team_id AND m.set_id = :set AND m.slot IS NOT NULL',
				['set' => $set['id']],
			);
			$joiner = self::joiner((string) $set['name'], array_column($members, 'serial', 'slot'));
			if ($joiner !== null) {
				return $joiner;
			}
		}
		return '';
	}

	/** [before, digits, after] around the last run of digits, or null. */
	private static function split(string $name): ?array {
		if (!preg_match('/^(.*?)(\d+)(\D*)$/su', $name, $m)) {
			return null;
		}
		return [$m[1], $m[2], $m[3]];
	}
}
