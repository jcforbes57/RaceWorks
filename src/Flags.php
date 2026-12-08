<?php
declare(strict_types=1);

namespace RaceWorks;

/**
 * Flag names and what they mean, read from config/flags.json: the one table. The browser reads the same
 * table through public/js/rw-flags.js, and tests/fixtures/flag-vectors.json holds the answers both must give.
 * Callers decide from a kind ('green', 'yellow', 'code35', 'code60', 'red', 'black', 'white', 'checkered')
 * and never match a flag name themselves.
 */
final class Flags {
	/** @var array<string, mixed>|null */
	private static ?array $table = null;

	/** @return array{order: list<string>, kinds: array<string, array<string, mixed>>} */
	public static function table(): array {
		return self::$table ??= json_decode((string) file_get_contents(RW_ROOT . '/config/flags.json'), true, 512, JSON_THROW_ON_ERROR);
	}

	/** The table as the JSON a page inlines for rw-flags.js. */
	public static function json(): string {
		return json_encode(self::table(), JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_SLASHES);
	}

	/** A flag name's kind, or null when it names none. */
	public static function kind(?string $name): ?string {
		$raw = strtolower((string) $name);
		$t = self::table();
		foreach ($t['order'] as $kind) {
			foreach ($t['kinds'][$kind]['words'] as $w) {
				if ($w[0] === '/' ? preg_match($w, $raw) === 1 : str_contains($raw, $w)) {
					return $kind;
				}
			}
		}
		return null;
	}

	/**
	 * The flag name as it concerns this car: a car-specific flag (a meatball) is kept only when its text names the car's
	 * number, else null; every other name passes through.
	 */
	public static function forCar(?string $name, ?string $carNo): ?string {
		$kind = self::kind($name);
		if ($kind === null || self::prop($kind, 'carSpecific') !== true) {
			return $name;
		}
		return $carNo !== null && $carNo !== '' && preg_match('/(?<![0-9A-Za-z])' . preg_quote($carNo, '/') . '(?![0-9A-Za-z])/i', (string) $name) === 1 ? $name : null;
	}

	/** One property of a kind (null for a null or unknown kind). */
	public static function prop(?string $kind, string $key): mixed {
		return $kind === null ? null : (self::table()['kinds'][$kind][$key] ?? null);
	}

	/** Whether a flag name is a yellow-family caution (Yellow, FCY, Code 35, Code 60): a stop under it is cheap. Red is not: the pits are closed. */
	public static function isCaution(?string $name): bool {
		return self::prop(self::kind($name), 'caution') === true;
	}

	/** Whether a kind means the field is not racing at speed: a caution, or red. */
	public static function isNeutral(?string $kind): bool {
		return self::prop($kind, 'neutral') === true;
	}

	/** The flag period level (the FT200's vocabulary, migration 021) a flag name stands for; null for a name we don't know. */
	public static function level(?string $name): ?string {
		return self::prop(self::kind($name), 'level');
	}

	/** The distinct period levels of the kinds that have a property set: lapCaution, lapGreen. */
	public static function levels(string $flag): array {
		$out = [];
		foreach (self::table()['kinds'] as $k) {
			if (($k[$flag] ?? false) === true && !in_array($k['level'], $out, true)) {
				$out[] = $k['level'];
			}
		}
		return $out;
	}

	/**
	 * The letter ('R', 'B') a lap under a period of this level is, whatever else it saw, and the kind's place in 'order'
	 * (the lower wins: red outranks black); null for a level that does not stop a lap.
	 *
	 * @return array{letter: string, rank: int}|null
	 */
	public static function lapStop(?string $level): ?array {
		$t = self::table();
		foreach ($t['order'] as $rank => $kind) {
			$k = $t['kinds'][$kind];
			if (isset($k['lapStop']) && $k['level'] === $level) {
				return ['letter' => $k['lapStop'], 'rank' => $rank];
			}
		}
		return null;
	}

	/** The distinct period levels of the kinds that give way to $other (a kind) when they are the official flag. */
	public static function levelsYieldingTo(string $other): array {
		$out = [];
		foreach (self::table()['kinds'] as $k) {
			if ($k['level'] !== null && in_array($other, $k['yieldsTo'] ?? [], true) && !in_array($k['level'], $out, true)) {
				$out[] = $k['level'];
			}
		}
		return $out;
	}

	/**
	 * The one precedence: the official flag when there is one and it is fresh, else the FT200's. An official flag
	 * gives way to what its 'yieldsTo' names: Code 35, which the FT200 sees and Race Monitor does not, over green,
	 * white and yellow (it is the more specific caution); red over black; a full-course flag over a local one (debris). $ft200 is the FT200's track (full-course) flag; $carNo is our car's number, which a car-specific official flag (a meatball) must name to count.
	 *
	 * @return array{kind: ?string, source: ?string} source: 'official', 'ft200' or 'code35'
	 */
	public static function decide(?string $official, ?string $ft200, bool $code35 = false, bool $officialFresh = true, ?string $carNo = null): array {
		$off = $officialFresh ? self::kind(self::forCar($official, $carNo)) : null;
		$ft = self::kind($ft200);
		if ($off !== null) {
			$gives = self::table()['kinds'][$off]['yieldsTo'] ?? [];
			if ($code35 && in_array('code35', $gives, true)) {
				return ['kind' => 'code35', 'source' => 'code35'];
			}
			if ($ft !== null && in_array($ft, $gives, true)) {
				return ['kind' => $ft, 'source' => 'ft200'];
			}
			return ['kind' => $off, 'source' => 'official'];
		}
		if ($code35) {
			return ['kind' => 'code35', 'source' => 'code35'];
		}
		return ['kind' => $ft, 'source' => $ft === null ? null : 'ft200'];
	}
}
