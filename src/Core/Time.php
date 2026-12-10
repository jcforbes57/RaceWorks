<?php
declare(strict_types=1);

namespace RaceWorks\Core;

use DateTimeImmutable;
use DateTimeZone;

/**
 * Time zones and durations.
 *
 * The rule: the database stores UTC. A race weekend crosses zones (shop in
 * North Carolina, track in Texas), and a tire installed at the shop on
 * Tuesday and run in a session on Saturday must still sort in the right
 * order. Times are converted to local only when shown, using the track's zone
 * for anything at an event and the team's zone for everything else.
 *
 * Durations (lap times, race length, stint length) are whole milliseconds in
 * an INT column: no rounding surprises, and adding them up is exact.
 */
final class Time {
	public static function nowUtc(): string {
		return gmdate('Y-m-d H:i:s');
	}

	/** Epoch ms → a DATETIME(3) value, UTC. */
	public static function dbDt(int $ms): string {
		return gmdate('Y-m-d H:i:s', intdiv($ms, 1000)) . sprintf('.%03d', $ms % 1000);
	}

	/** A DATETIME or DATETIME(3) value, UTC (or a date alone, its midnight) → epoch ms. */
	public static function dbMs(string $dt): int {
		[$whole, $frac] = array_pad(explode('.', $dt, 2), 2, '0');
		return (int) (new DateTimeImmutable($whole, new DateTimeZone('UTC')))->format('U') * 1000 + (int) str_pad(substr($frac, 0, 3), 3, '0');
	}

	/** UTC 'Y-m-d H:i:s' → formatted local time. */
	public static function local(?string $utc, string $tz, string $format = 'D M j, g:i A'): string {
		if ($utc === null || $utc === '') {
			return '';
		}
		$dt = new DateTimeImmutable($utc, new DateTimeZone('UTC'));
		return $dt->setTimezone(self::zone($tz))->format($format);
	}

	/** Value from <input type="datetime-local"> (e.g. 2026-12-03T06:30) in $tz → UTC. */
	public static function toUtc(?string $local, string $tz): ?string {
		$local = trim((string) $local);
		if ($local === '') {
			return null;
		}
		$dt = DateTimeImmutable::createFromFormat('Y-m-d\TH:i', $local, self::zone($tz))
			?: DateTimeImmutable::createFromFormat('Y-m-d\TH:i:s', $local, self::zone($tz))
			?: DateTimeImmutable::createFromFormat('Y-m-d H:i', $local, self::zone($tz));
		$errors = DateTimeImmutable::getLastErrors();
		if (!$dt || ($errors && ($errors['warning_count'] || $errors['error_count']))) {
			return null;
		}
		return $dt->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d H:i:s');
	}

	/** UTC → value for <input type="datetime-local"> in $tz. */
	public static function inputValue(?string $utc, string $tz): string {
		return self::local($utc, $tz, 'Y-m-d\TH:i');
	}

	/** Short zone label for display, e.g. "CST". */
	public static function abbreviation(string $tz, ?string $atUtc = null): string {
		$dt = new DateTimeImmutable($atUtc ?? 'now', new DateTimeZone('UTC'));
		return $dt->setTimezone(self::zone($tz))->format('T');
	}

	public static function zone(string $tz): DateTimeZone {
		try {
			return new DateTimeZone($tz);
		} catch (\Exception) {
			return new DateTimeZone('UTC');
		}
	}

	/** Time zones offered in forms: North American ones first, then the rest. */
	public static function zoneOptions(): array {
		$common = [
			'America/New_York' => 'Eastern (New York)',
			'America/Chicago' => 'Central (Chicago)',
			'America/Denver' => 'Mountain (Denver)',
			'America/Phoenix' => 'Arizona (Phoenix)',
			'America/Los_Angeles' => 'Pacific (Los Angeles)',
			'America/Toronto' => 'Eastern (Toronto)',
			'America/Mexico_City' => 'Mexico City',
			'Europe/London' => 'London',
			'Europe/Berlin' => 'Central Europe (Berlin)',
			'UTC' => 'UTC',
		];
		$all = [];
		foreach (DateTimeZone::listIdentifiers() as $id) {
			if (!isset($common[$id])) {
				$all[$id] = str_replace('_', ' ', $id);
			}
		}
		return $common + $all;
	}

	/**
	 * Milliseconds → "1:35.500" (or "0:01:35.500" with $withHours).
	 * Negative values get a leading minus sign. Browser twin: RWTime.lap in public/js/rw-time.js; tests/fixtures/durations.json
	 * holds the answers both give.
	 */
	public static function duration(?int $ms, bool $withHours = false, int $decimals = 3): string {
		if ($ms === null) {
			return '';
		}
		// Rounded to the precision shown first, so 119.96 s at one decimal is 2:00.0 and never 1:60.0.
		$step = $decimals >= 3 ? 1 : 10 ** (3 - $decimals);
		$abs = (int) (round(abs($ms) / $step) * $step);
		$sign = $ms < 0 && $abs > 0 ? '-' : '';
		$ms = $abs;
		$hours = intdiv($ms, 3_600_000);
		$minutes = intdiv($ms % 3_600_000, 60_000);
		$seconds = ($ms % 60_000) / 1000;
		$secText = $decimals > 0
			? str_pad(number_format($seconds, $decimals, '.', ''), 3 + $decimals, '0', STR_PAD_LEFT)
			: str_pad((string) (int) floor($seconds), 2, '0', STR_PAD_LEFT);
		if ($withHours || $hours > 0) {
			return sprintf('%s%d:%02d:%s', $sign, $hours, $minutes, $secText);
		}
		return sprintf('%s%d:%s', $sign, $minutes, $secText);
	}

	/**
	 * How long ago, in seconds → "35 s", "4 min", "2 h" ($short: "35s", "4m", "2h"); '' when unknown.
	 * Browser twin: RWTime.age; tests/fixtures/durations.json holds the answers both give.
	 */
	public static function age(int|float|null $seconds, bool $short = false): string {
		if ($seconds === null || !is_finite((float) $seconds)) {
			return '';
		}
		$s = max(0, $seconds);
		[$n, $unit] = $s < 90 ? [round($s), ['s', ' s']] : ($s < 5400 ? [round($s / 60), ['m', ' min']] : [round($s / 3600), ['h', ' h']]);
		return (int) $n . $unit[$short ? 0 : 1];
	}

	/**
	 * Parse a typed duration into milliseconds. Accepts the formats people
	 * actually type: "95.5", "1:35.5", "1:35.500", "2:00:00", "0:40:00.000".
	 */
	public static function parseDuration(?string $text): ?int {
		$text = trim((string) $text);
		if ($text === '') {
			return null;
		}
		// Phone number pads have no colon: dots and commas work too. With two or
		// more, all but the last are colons ("1.35.500" = 1:35.500); a single one
		// is the decimal point ("95,5" = 95.5 s). Browser twin: parseMs in
		// public/js/strategy-engine.js.
		$text = str_replace(',', '.', $text);
		$parts = explode('.', $text);
		if (!str_contains($text, ':') && count($parts) >= 3) {
			$text = implode(':', array_slice($parts, 0, -1)) . '.' . end($parts);
		}
		if (!preg_match('/^(-)?(?:(\d+):)?(?:(\d+):)?(\d+(?:\.\d+)?)$/', $text, $m)) {
			return null;
		}
		$negative = $m[1] === '-';
		// With two colons the first group is hours; with one it's minutes.
		if ($m[3] !== '') {
			$hours = (int) $m[2];
			$minutes = (int) $m[3];
		} else {
			$hours = 0;
			$minutes = (int) $m[2];
		}
		$ms = (int) round(($hours * 3600 + $minutes * 60 + (float) $m[4]) * 1000);
		return $negative ? -$ms : $ms;
	}
}
