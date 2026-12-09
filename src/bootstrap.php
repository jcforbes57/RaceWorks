<?php
/**
 * bootstrap.php — the first file every entry point loads.
 *
 * public/index.php (web requests), bin/*.php (command line) and tests/*.php all
 * start here. It sets up the class autoloader, helper functions and
 * configuration. It does not connect to the database; db() does that the
 * first time something asks for it.
 */

declare(strict_types=1);

define('RW_ROOT', dirname(__DIR__));
define('RW_VERSION', trim((string) @file_get_contents(RW_ROOT . '/VERSION')) ?: 'dev');

// Autoloader: the class RaceWorks\Core\Db lives in src/Core/Db.php, and
// RaceWorks\Controllers\EventsController in src/Controllers/EventsController.php.
// Namespaces mirror folders, so finding a class's file never needs a search.
spl_autoload_register(function (string $class): void {
	$prefix = 'RaceWorks\\';
	if (strncmp($class, $prefix, strlen($prefix)) !== 0) {
		return;
	}
	$file = __DIR__ . '/' . str_replace('\\', '/', substr($class, strlen($prefix))) . '.php';
	if (is_file($file)) {
		require $file;
	}
});

require __DIR__ . '/helpers.php';

// Inside PHP every timestamp is UTC. Converting to a team's or a track's local
// time happens only at the edges: when showing a time, or reading one from a
// form (see Core/Time.php).
date_default_timezone_set('UTC');

// RW_CONFIG names another config file (bin/demo runs the demo on its own); unset, config/config.php.
RaceWorks\Core\Config::load(getenv('RW_CONFIG') ?: RW_ROOT . '/config/config.php');
