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

	/**
	 * A JSON error reply. message: a sentence for the person (public/js/rw.js shows it as it is). extra: more keys,
	 * such as 'code' for a script that acts on the refusal ('conflict', 'not_writer', 'signed_out') and its details.
	 */
	public static function error(string $message, int $status, array $extra = []): self {
		return self::json(['error' => $message] + $extra, $status);
	}

	public static function download(string $body, string $filename, string $type = 'text/csv'): self {
		$safe = preg_replace('/[^A-Za-z0-9._-]+/', '_', $filename);
		return new self($body, 200, [
			'Content-Type' => $type . '; charset=utf-8',
			'Content-Disposition' => 'attachment; filename="' . $safe . '"',
		]);
	}

	/**
	 * The reply for a form that public/js/rw.js sent with fetch (header
	 * X-RW-Nav: 1). A redirect becomes 204 with the target in X-RW-Location,
	 * so the script, not the browser, decides where to go: the page it is on
	 * reloads in place (no new history entry), anywhere else is a normal
	 * navigation. Everything that isn't a redirect is unchanged.
	 */
	public function forScript(): self {
		$location = $this->headers['Location'] ?? null;
		if ($this->status < 300 || $this->status > 399 || $location === null) {
			return $this;
		}
		$headers = $this->headers;
		unset($headers['Location']);
		return new self('', 204, $headers + ['X-RW-Location' => $location, 'Cache-Control' => 'no-store']);
	}

	public function send(): void {
		$reply = ($_SERVER['HTTP_X_RW_NAV'] ?? '') === '1' ? $this->forScript() : $this;
		if (!headers_sent()) {
			http_response_code($reply->status);
			$headers = $reply->headers + [
				'Content-Type' => 'text/html; charset=utf-8',
				'X-Content-Type-Options' => 'nosniff',
				'Referrer-Policy' => 'same-origin',
				'X-Frame-Options' => 'SAMEORIGIN',
				'Vary' => 'X-RW-Nav',
			];
			foreach ($headers as $name => $value) {
				header($name . ': ' . $value);
			}
		}
		echo $reply->body;
	}
}
