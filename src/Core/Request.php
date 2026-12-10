<?php
declare(strict_types=1);

namespace RaceWorks\Core;

/**
 * The incoming HTTP request: method, path, form and query values.
 * Controllers receive one of these instead of reading $_GET / $_POST directly,
 * which keeps them testable and gives one place to clean input up.
 */
final class Request {
	private ?array $jsonBody = null;
	private ?string $rawBody = null;

	public function __construct(
		public readonly string $method,
		public readonly string $path,
		private array $query = [],
		private array $post = [],
		private array $server = [],
		private array $files = [],
	) {
	}

	public static function fromGlobals(string $basePath): self {
		$uriPath = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
		$path = rawurldecode($uriPath);
		if ($basePath !== '' && str_starts_with($path, $basePath)) {
			$path = substr($path, strlen($basePath));
		}
		$path = '/' . trim($path, '/');
		return new self(
			strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET'),
			$path,
			$_GET,
			$_POST,
			$_SERVER,
			$_FILES,
		);
	}

	public function isPost(): bool {
		return $this->method === 'POST';
	}

	/** A query-string value (?key=value). */
	public function query(string $key, mixed $default = null): mixed {
		return $this->query[$key] ?? $default;
	}

	/** A submitted form value. */
	public function post(string $key, mixed $default = null): mixed {
		return $this->post[$key] ?? $default;
	}

	/** A form value, falling back to the query string. */
	public function input(string $key, mixed $default = null): mixed {
		return $this->post[$key] ?? $this->query[$key] ?? $default;
	}

	/** A trimmed string from the form or query string ('' when missing). */
	public function str(string $key): string {
		$value = $this->input($key, '');
		return is_string($value) ? trim($value) : '';
	}

	/** A form or query value that must be one of $allowed: it, else $default (missing or anything else). */
	public function oneOf(string $key, array $allowed, string $default): string {
		$value = $this->str($key);
		return in_array($value, $allowed, true) ? $value : $default;
	}

	/** A yes/no switch from the form or query string: true only for '1'. */
	public function flag(string $key): bool {
		return $this->str($key) === '1';
	}

	public function allPost(): array {
		return $this->post;
	}

	public function allQuery(): array {
		return $this->query;
	}

	public function file(string $key): ?array {
		$file = $this->files[$key] ?? null;
		return is_array($file) && ($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_NO_FILE ? $file : null;
	}

	public function header(string $name): ?string {
		$key = 'HTTP_' . strtoupper(str_replace('-', '_', $name));
		$value = $this->server[$key] ?? null;
		return is_string($value) ? $value : null;
	}

	/** The raw request body, for endpoints that decode it themselves. */
	public function body(): string {
		return $this->rawBody ??= (string) file_get_contents('php://input');
	}

	/** Decoded JSON body for fetch() calls from the browser. */
	public function json(): array {
		if ($this->jsonBody === null) {
			$decoded = json_decode($this->body(), true);
			$this->jsonBody = is_array($decoded) ? $decoded : [];
		}
		return $this->jsonBody;
	}

	public function wantsJson(): bool {
		$accept = $this->header('Accept') ?? '';
		$type = $this->server['CONTENT_TYPE'] ?? '';
		return str_contains($accept, 'application/json') || str_contains((string) $type, 'application/json');
	}

	public function ip(): string {
		return (string) ($this->server['REMOTE_ADDR'] ?? '');
	}

	public function userAgent(): string {
		return substr((string) ($this->server['HTTP_USER_AGENT'] ?? ''), 0, 255);
	}

	public function isHttps(): bool {
		$https = $this->server['HTTPS'] ?? '';
		$forwarded = $this->server['HTTP_X_FORWARDED_PROTO'] ?? '';
		return ($https !== '' && $https !== 'off') || strtolower((string) $forwarded) === 'https';
	}
}
