<?php
declare(strict_types=1);

namespace RaceWorks\Core;

/**
 * Holds the array returned by config/config.php.
 * Read values with the helper: config('db.host').
 */
final class Config {
	private static ?array $values = null;

	public static function load(string $file): void {
		self::$values = is_file($file) ? (array) require $file : null;
	}

	public static function loaded(): bool {
		return self::$values !== null;
	}

	/** Dot-notation lookup: get('db.host') reads $values['db']['host']. */
	public static function get(string $key, mixed $default = null): mixed {
		$value = self::$values ?? [];
		foreach (explode('.', $key) as $part) {
			if (!is_array($value) || !array_key_exists($part, $value)) {
				return $default;
			}
			$value = $value[$part];
		}
		return $value;
	}

	/** Used by tests and command-line tools that build config in code. */
	public static function set(array $values): void {
		self::$values = $values;
	}
}
