<?php
declare(strict_types=1);

namespace RaceWorks\Core;

/**
 * Maps URLs to controller methods. The whole route table is in src/routes.php,
 * so "what code runs for /events/abc" is answered by reading one file.
 *
 * Patterns use {name} for a segment: '/events/{id}' matches '/events/0193...'
 * and passes the id to the controller method as an argument.
 */
final class Router {
	/** @var array<int, array{method:string, regex:string, handler:array|callable, options:array}> */
	private array $routes = [];

	public function get(string $pattern, array|callable $handler, array $options = []): void {
		$this->add('GET', $pattern, $handler, $options);
	}

	public function post(string $pattern, array|callable $handler, array $options = []): void {
		$this->add('POST', $pattern, $handler, $options);
	}

	/**
	 * Options:
	 *   'public' => true   page works without signing in (login, shared docs)
	 *   'perm'   => 'x'    permission the signed-in user must hold (see Core/Perm.php);
	 *                      'site.admin' is the account's RaceWorks admin flag instead, and needs no team
	 *   'csrf'   => false  skip the form-token check (only for token-protected public endpoints)
	 */
	public function add(string $method, string $pattern, array|callable $handler, array $options = []): void {
		// {id}, {stopId}... become named groups. (An earlier [a-z_]+ here
		// silently skipped camelCase names, leaving routes that never matched.)
		$regex = preg_replace('#\{([A-Za-z_][A-Za-z0-9_]*)\}#', '(?P<$1>[^/]+)', $pattern);
		$this->routes[] = [
			'method' => $method,
			'regex' => '#^' . $regex . '$#',
			'handler' => $handler,
			'options' => $options,
		];
	}

	/**
	 * Find the route for this request.
	 * @return array{handler:array|callable, params:array, options:array}|null
	 */
	public function match(Request $request): ?array {
		$pathMatched = false;
		foreach ($this->routes as $route) {
			if (!preg_match($route['regex'], $request->path, $m)) {
				continue;
			}
			$pathMatched = true;
			if ($route['method'] !== $request->method) {
				continue;
			}
			$params = array_filter($m, 'is_string', ARRAY_FILTER_USE_KEY);
			return ['handler' => $route['handler'], 'params' => $params, 'options' => $route['options']];
		}
		if ($pathMatched) {
			throw new HttpException(405, 'That page does not accept this kind of request.');
		}
		return null;
	}

	/** Call the handler. [Class, 'method'] handlers get a fresh controller instance. */
	public static function call(array|callable $handler, Request $request, array $params): Response {
		if (is_array($handler) && is_string($handler[0])) {
			$handler = [new $handler[0](), $handler[1]];
		}
		$result = $handler($request, ...array_values($params));
		if ($result instanceof Response) {
			return $result;
		}
		return new Response((string) $result);
	}
}
