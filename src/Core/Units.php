<?php
declare(strict_types=1);

namespace RaceWorks\Core;

/**
 * Unit conversion. The database always holds one unit per kind of quantity:
 *
 *   distance → kilometres   tread / thickness → millimetres   fuel → litres
 *
 * Each team picks how they want to see them (Settings → Team). Forms convert
 * typed values to the stored unit on save, and pages convert back for
 * display. A team in miles and a team in km can share the same code and even
 * the same track lengths.
 */
final class Units {
	public const KM_PER_MILE = 1.609344;
	public const MM_PER_32ND = 0.79375;
	public const MM_PER_INCH = 25.4;
	public const LITRES_PER_GALLON = 3.785411784;
	// Two fuel figures closer than this (L) are the same reading: stored decimals and float sums differ by less.
	public const SAME_LITRES = 0.005;

	public const DISTANCE = ['mi' => 'Miles', 'km' => 'Kilometres'];
	public const TREAD = ['mm' => 'Millimetres', '32nds' => '32nds of an inch', 'in' => 'Inches'];
	public const FUEL = ['L' => 'Litres', 'gal' => 'US gallons'];
	public const WEIGHT = ['lb' => 'Pounds', 'kg' => 'Kilograms'];
	public const KG_PER_LB = 0.45359237;
	public const PRESSURE = ['psi' => 'psi', 'kPa' => 'kPa', 'bar' => 'bar'];
	public const TEMPERATURE = ['F' => 'Fahrenheit', 'C' => 'Celsius'];
	/** kPa per unit; tire pressures are stored in kPa. */
	public const KPA_PER = ['psi' => 6.894757293, 'kPa' => 1.0, 'bar' => 100.0];

	public static function kpaTo(?float $kpa, string $unit): ?float {
		return $kpa === null ? null : $kpa / (self::KPA_PER[$unit] ?? 1.0);
	}

	public static function toKpa(?float $value, string $unit): ?float {
		return $value === null ? null : $value * (self::KPA_PER[$unit] ?? 1.0);
	}

	public static function cTo(?float $c, string $unit): ?float {
		return $c === null ? null : ($unit === 'F' ? $c * 9 / 5 + 32 : $c);
	}

	public static function toC(?float $value, string $unit): ?float {
		return $value === null ? null : ($unit === 'F' ? ($value - 32) * 5 / 9 : $value);
	}

	// ── Distance ────────────────────────────────────────────────────────────

	public static function kmTo(?float $km, string $unit): ?float {
		if ($km === null) {
			return null;
		}
		return $unit === 'mi' ? $km / self::KM_PER_MILE : $km;
	}

	public static function toKm(?float $value, string $unit): ?float {
		if ($value === null) {
			return null;
		}
		return $unit === 'mi' ? $value * self::KM_PER_MILE : $value;
	}

	/** "1,234.5 mi" */
	public static function distance(mixed $km, string $unit, int $decimals = 1): string {
		if ($km === null || $km === '') {
			return '';
		}
		return number_format((float) self::kmTo((float) $km, $unit), $decimals) . ' ' . $unit;
	}

	// ── Tread depth / thickness ─────────────────────────────────────────────

	public static function mmTo(?float $mm, string $unit): ?float {
		if ($mm === null) {
			return null;
		}
		return match ($unit) {
			'32nds' => $mm / self::MM_PER_32ND,
			'in' => $mm / self::MM_PER_INCH,
			default => $mm,
		};
	}

	public static function toMm(?float $value, string $unit): ?float {
		if ($value === null) {
			return null;
		}
		return match ($unit) {
			'32nds' => $value * self::MM_PER_32ND,
			'in' => $value * self::MM_PER_INCH,
			default => $value,
		};
	}

	public static function treadDecimals(string $unit): int {
		return match ($unit) {
			'in' => 3,
			'32nds' => 1,
			default => 1,
		};
	}

	/** Number only, in the team's unit (for tables where the header names the unit). */
	public static function tread(mixed $mm, string $unit): string {
		if ($mm === null || $mm === '') {
			return '';
		}
		return number_format((float) self::mmTo((float) $mm, $unit), self::treadDecimals($unit));
	}

	public static function treadLabel(string $unit): string {
		return $unit === '32nds' ? '/32"' : $unit;
	}

	// ── Fuel ─────────────────────────────────────────────────────────────────

	public static function litresTo(?float $litres, string $unit): ?float {
		if ($litres === null) {
			return null;
		}
		return $unit === 'gal' ? $litres / self::LITRES_PER_GALLON : $litres;
	}

	public static function toLitres(?float $value, string $unit): ?float {
		if ($value === null) {
			return null;
		}
		return $unit === 'gal' ? $value * self::LITRES_PER_GALLON : $value;
	}

	// ── Weight and fuel density (fuel jugs) ──────────────────────────────────
	//
	// Jugs are weighed, so fuel used = weight lost ÷ density. Teams weighing in
	// pounds think of density in lb/gal and jug sizes in gallons; teams in kg
	// use kg/L and litres. So the weight unit also picks those two.

	public static function kgTo(?float $kg, string $unit): ?float {
		if ($kg === null) {
			return null;
		}
		return $unit === 'lb' ? $kg / self::KG_PER_LB : $kg;
	}

	public static function toKg(?float $value, string $unit): ?float {
		if ($value === null) {
			return null;
		}
		return $unit === 'lb' ? $value * self::KG_PER_LB : $value;
	}

	/** kg/L → lb/gal (weight unit lb) or kg/L (weight unit kg). */
	public static function densityTo(?float $kgPerLitre, string $weightUnit): ?float {
		if ($kgPerLitre === null) {
			return null;
		}
		return $weightUnit === 'lb' ? $kgPerLitre / self::KG_PER_LB * self::LITRES_PER_GALLON : $kgPerLitre;
	}

	public static function toDensity(?float $value, string $weightUnit): ?float {
		if ($value === null) {
			return null;
		}
		return $weightUnit === 'lb' ? $value * self::KG_PER_LB / self::LITRES_PER_GALLON : $value;
	}

	public static function densityLabel(string $weightUnit): string {
		return $weightUnit === 'lb' ? 'lb/gal' : 'kg/L';
	}

	/** Jug sizes follow the weight unit: gallons with pounds, litres with kilograms. */
	public static function jugVolumeUnit(string $weightUnit): string {
		return $weightUnit === 'lb' ? 'gal' : 'L';
	}
}
