<?php
declare(strict_types=1);

namespace RaceWorks\Core;

/**
 * Throw this to stop a request with an HTTP error page, e.g.
 * throw new HttpException(404, 'Event not found');
 * App::run() catches it and renders templates/errors/error.php.
 */
final class HttpException extends \RuntimeException {
	public function __construct(public readonly int $status, string $message = '') {
		parent::__construct($message !== '' ? $message : self::defaultMessage($status), $status);
	}

	private static function defaultMessage(int $status): string {
		return match ($status) {
			400 => 'That request did not make sense.',
			403 => 'You do not have permission to do that.',
			404 => 'Page not found.',
			419 => 'This form expired. Reload the page and try again (you may need to sign in again).',
			default => 'Something went wrong.',
		};
	}
}
