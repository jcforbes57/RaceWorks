<?php
declare(strict_types=1);

namespace RaceWorks\Telemetry;

/** Telemetry's time and text conversions: epoch milliseconds, DATETIME(3) strings and trimmed text. */
final class Convert {
	private const MIN_UTC_MS = 946684800000;   // 2000-01-01
	private const MAX_UTC_MS = 4102444800000;  // 2100-01-01

	public static function utcMs(mixed $v): ?int {
		if (!is_int($v) && !is_float($v)) {
			return null;
		}
		$ms = (int) round($v);
		return $ms >= self::MIN_UTC_MS && $ms <= self::MAX_UTC_MS ? $ms : null;
	}

	/** Milliseconds since the epoch → 'Y-m-d H:i:s.v' in UTC. */
	public static function dt(int $ms): string {
		return gmdate('Y-m-d H:i:s', intdiv($ms, 1000)) . sprintf('.%03d', $ms % 1000);
	}

	/** Now as a DATETIME(3), from one clock read, so stamps taken in order sort in order. */
	public static function nowDt(): string {
		return self::dt((int) floor(microtime(true) * 1000));
	}

	public static function dtToMs(string $dt): int {
		[$whole, $frac] = array_pad(explode('.', $dt, 2), 2, '0');
		return (int) (new \DateTimeImmutable($whole, new \DateTimeZone('UTC')))->format('U') * 1000 + (int) str_pad(substr($frac, 0, 3), 3, '0');
	}

	public static function isoToDt(mixed $iso): ?string {
		if (!is_string($iso) || $iso === '') {
			return null;
		}
		try {
			$at = (new \DateTimeImmutable($iso))->setTimezone(new \DateTimeZone('UTC'));
			$ms = (int) $at->format('U') * 1000;
			return $ms >= self::MIN_UTC_MS && $ms <= self::MAX_UTC_MS ? $at->format('Y-m-d H:i:s') : null;
		} catch (\Exception) {
			return null;
		}
	}

	public static function str(mixed $v, int $max): ?string {
		if (!is_string($v) && !is_int($v)) {
			return null;
		}
		$v = trim((string) $v);
		return $v === '' ? null : mb_substr($v, 0, $max);
	}
}
