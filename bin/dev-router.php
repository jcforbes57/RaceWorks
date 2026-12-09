<?php
/**
 * Router for PHP's built-in web server, for running RaceWorks on your own
 * computer without Apache:
 *
 *     php -S localhost:8000 bin/dev-router.php
 *
 * then open http://localhost:8000. Real files in public/ (CSS, JS, images)
 * are served directly; everything else goes to public/index.php, the same
 * job public/.htaccess does on the server.
 */

$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$file = realpath(__DIR__ . '/../public' . $path);
$public = realpath(__DIR__ . '/../public');

if ($file !== false && is_file($file) && str_starts_with($file, $public) && !str_ends_with($file, '.php')) {
	$types = ['css' => 'text/css', 'js' => 'application/javascript', 'svg' => 'image/svg+xml', 'png' => 'image/png', 'jpg' => 'image/jpeg', 'webp' => 'image/webp', 'html' => 'text/html'];
	$ext = strtolower(pathinfo($file, PATHINFO_EXTENSION));
	header('Content-Type: ' . ($types[$ext] ?? 'application/octet-stream'));
	readfile($file);
	return true;
}

$_SERVER['SCRIPT_NAME'] = '/index.php';
require __DIR__ . '/../public/index.php';
