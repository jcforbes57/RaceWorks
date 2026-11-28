<?php
declare(strict_types=1);

namespace RaceWorks\Core;

/**
 * What a controller hands back: a body, a status code and headers.
 * Controllers may also return a plain string, which becomes a 200 HTML page.
 */
final class Response {
	public function __construct(
		public string $body = '',
		public int $status = 200,
		public array $headers = [],
	) {
	}

	/**
	 * Send the browser somewhere else. 303 tells it to follow with a GET, which
	 * is what you want after a form POST: reloading the next page won't
	 * resubmit the form.
	 */
	public static function redirect(string $to, int $status = 303): self {
		$location = preg_match('#^https?://#', $to) ? $to : url($to);
		return new self('', $status, ['Location' => $location]);
	}

	public static function json(mixed $data, int $status = 200): self {
		return new self(
			(string) json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
			$status,
			['Content-Type' => 'application/json; charset=utf-8', 'Cache-Control' => 'no-store'],
		);
	}

	public static function download(string $body, string $filename, string $type = 'text/csv'): self {
		$safe = preg_replace('/[^A-Za-z0-9._-]+/', '_', $filename);
		return new self($body, 200, [
			'Content-Type' => $type . '; charset=utf-8',
			'Content-Disposition' => 'attachment; filename="' . $safe . '"',
		]);
	}

	public function send(): void {
		if (!headers_sent()) {
			http_response_code($this->status);
			$headers = $this->headers + [
				'Content-Type' => 'text/html; charset=utf-8',
				'X-Content-Type-Options' => 'nosniff',
				'Referrer-Policy' => 'same-origin',
				'X-Frame-Options' => 'SAMEORIGIN',
			];
			foreach ($headers as $name => $value) {
				header($name . ': ' . $value);
			}
		}
		echo $this->body;
	}
}
