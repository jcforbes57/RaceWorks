<?php
declare(strict_types=1);

namespace RaceWorks;

/**
 * Where Red Mist's API is: config 'redmist.base_url', or the real one when unset.
 * Every server-side Red Mist request and the pages' readers (public/js/redmist.js,
 * through <meta name="rw-redmist-api">) use it, so the demo's replay hub can stand in.
 */
final class RedMistApi {
	public const OFFICIAL = 'https://api.redmist.racing/status';

	public static function base(): string {
		$b = rtrim(trim((string) config('redmist.base_url', '')), '/');
		return $b === '' ? self::OFFICIAL : $b;
	}

	/** True when the base is Red Mist itself: only then are the team's credentials sent. */
	public static function official(): bool {
		return self::base() === self::OFFICIAL;
	}
}
