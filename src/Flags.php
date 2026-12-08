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

	/** One property of a kind (null for a null or unknown kind). */
	public static function prop(?string $kind, string $key): mixed {
		return $kind === null ? null : (self::table()['kinds'][$kind][$key] ?? null);
	}

	/** Whether a flag name is a full-course caution: Yellow, Code 35 or 60, Red. */
	public static function isCaution(?string $name): bool {
		return self::prop(self::kind($name), 'caution') === true;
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

	/** Whether a period level is one of the table's. */
	public static function isLevel(?string $level): bool {
		foreach (self::table()['kinds'] as $k) {
			if ($k['level'] === $level) {
				return true;
			}
		}
		return false;
	}

	/**
	 * The one precedence: the official flag when there is one and it is fresh, else the FT200's. The exception is
	 * Code 35, which the FT200 sees and Race Monitor does not: it overrides an official flag that says all clear
	 * (green or white).
	 *
	 * @return array{kind: ?string, source: ?string} source: 'official', 'ft200' or 'code35'
	 */
	public static function decide(?string $official, ?string $ft200, bool $code35 = false, bool $officialFresh = true): array {
		$off = $officialFresh ? self::kind($official) : null;
		if ($code35 && ($off === null || self::prop($off, 'yields') === true)) {
			return ['kind' => 'code35', 'source' => 'code35'];
		}
		if ($off !== null) {
			return ['kind' => $off, 'source' => 'official'];
		}
		$ft = self::kind($ft200);
		return ['kind' => $ft, 'source' => $ft === null ? null : 'ft200'];
	}
}
