<?php
declare(strict_types=1);

namespace RaceWorks\Core;

use RaceWorks\Controllers\SetupController;

/**
 * Handles one web request from start to finish. public/index.php calls run().
 *
 * The order of checks, top to bottom:
 *   1. Is there a config file and app key?        no → setup instructions
 *   2. Can we reach the database?                  no → connection help
 *   3. Does anyone have an account yet?            no → first-run setup
 *   4. Which route matches the URL?                none → 404
 *   5. Is the user signed in (unless public)?      no → sign-in page
 *   6. Does a POST carry a valid form token?       no → 419 "form expired"
 *   7. Are database updates waiting?               yes → maintenance page
 *   8. Does the user's role allow this page?       no → 403
 *   9. Run the controller and send its response.
 */
final class App {
	public static function run(): void {
		$request = Request::fromGlobals(base_path());
		try {
			$response = self::handle($request);
		} catch (HttpException $e) {
			$response = self::error($request, $e->status, $e->getMessage());
		} catch (\Throwable $e) {
			self::log($e, $request);
			$message = config('debug')
				? get_class($e) . ': ' . $e->getMessage() . "\n\n" . $e->getTraceAsString()
				: 'Something went wrong on our side. The details were written to the error log.';
			$response = self::error($request, 500, $message);
		}
		$response->send();
	}

	public static function handle(Request $request): Response {
		if (!Config::loaded() || strlen(app_key()) < 32) {
			return SetupController::noConfig($request);
		}
		try {
			db();
		} catch (\PDOException $e) {
			return SetupController::dbError($request, $e);
		}

		$migrator = new Migrator(db(), RW_ROOT . '/migrations');
		$pending = $migrator->pending();
		if (in_array('001_core', $pending, true) || (int) db()->value('SELECT COUNT(*) FROM users') === 0) {
			return (new SetupController())->install($request, $migrator);
		}

		$router = new Router();
		(require RW_ROOT . '/src/routes.php')($router);
		$match = $router->match($request);
		if ($match === null) {
			throw new HttpException(404);
		}
		$options = $match['options'];
		$signedIn = Auth::check($request);

		if ($request->isPost() && ($options['csrf'] ?? true)) {
			$token = $request->post('_csrf') ?? $request->header('X-CSRF-Token');
			if (!Csrf::verify($token)) {
				throw new HttpException(419);
			}
		}

		if (empty($options['public'])) {
			if (!$signedIn) {
				if ($request->wantsJson()) {
					return Response::error('You\'re signed out.', 401, ['code' => 'signed_out']);
				}
				$next = $request->path . ($request->allQuery() ? '?' . http_build_query($request->allQuery()) : '');
				return Response::redirect('/login?' . http_build_query(['next' => $next]));
			}
			$stop = self::sessionGate($request, $pending, $options['perm'] ?? 'view');
			if ($stop !== null) {
				return $stop;
			}
		}

		return Router::call($match['handler'], $request, $match['params']);
	}

	/**
	 * What a signed-in user must be sent to instead of the page: the maintenance
	 * page while migrations are pending, the password change, "no team", or a 403
	 * (thrown) without the permission. Null when they may go on. $pending: the
	 * migrations not yet run, when the caller has them already.
	 */
	public static function sessionGate(Request $request, ?array $pending, string $perm = 'view'): ?Response {
		$pending ??= (new Migrator(db(), RW_ROOT . '/migrations'))->pending();
		if ($pending && !str_starts_with($request->path, '/setup/migrate') && $request->path !== '/logout') {
			return (new SetupController())->maintenance($request, $pending);
		}
		$user = Auth::user();
		if ($user['force_password_change'] && !in_array($request->path, ['/account', '/logout'], true)) {
			flash('Choose a new password to continue.', 'warn');
			return Response::redirect('/account');
		}
		// The admin pages sit above the teams: the account's flag lets them in, with or without a team.
		if ($perm === 'site.admin') {
			if (!Auth::isSiteAdmin()) {
				throw new HttpException(403);
			}
			return null;
		}
		if (Auth::team() === null && !in_array($request->path, ['/account', '/logout'], true)) {
			return new Response(View::render('errors/no_team', ['title' => 'No team']), 403);
		}
		if (!Auth::can($perm)) {
			throw new HttpException(403);
		}
		return null;
	}

	private static function error(Request $request, int $status, string $message): Response {
		if ($request->wantsJson()) {
			return Response::error($message, $status);
		}
		try {
			$html = View::render('errors/error', [
				'title' => $status === 404 ? 'Not found' : 'Error',
				'status' => $status,
				'message' => $message,
			], Auth::user() !== null && Auth::team() !== null ? 'layout' : 'layout_bare');
		} catch (\Throwable) {
			$html = '<!doctype html><title>Error</title><pre>' . htmlspecialchars($message) . '</pre>';
		}
		return new Response($html, $status);
	}

	/** Errors go to storage/logs/app.log (and PHP's own log if that folder isn't writable). */
	public static function log(\Throwable $e, ?Request $request = null): void {
		$line = sprintf(
			"[%s] %s %s: %s in %s:%d\n%s\n\n",
			gmdate('Y-m-d H:i:s'),
			$request ? $request->method . ' ' . $request->path : 'cli',
			get_class($e),
			$e->getMessage(),
			$e->getFile(),
			$e->getLine(),
			$e->getTraceAsString(),
		);
		$file = RW_ROOT . '/storage/logs/app.log';
		if (!@error_log($line, 3, $file)) {
			error_log($line);
		}
	}
}
