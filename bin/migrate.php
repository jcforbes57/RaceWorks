<?php
/**
 * Apply database migrations from the command line (cPanel → Terminal, or SSH):
 *
 *     php bin/migrate.php            apply everything pending
 *     php bin/migrate.php --status   list applied and pending migrations
 *
 * The same thing can be done in the browser: an owner or admin who signs in
 * after a deploy is offered an "Apply updates" button (/setup/migrate).
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
	http_response_code(404);
	exit;
}

require __DIR__ . '/../src/bootstrap.php';

use RaceWorks\Core\Config;
use RaceWorks\Core\Migrator;

if (!Config::loaded()) {
	fwrite(STDERR, "No config/config.php yet. Copy config/config.example.php and fill it in.\n");
	exit(1);
}

$migrator = new Migrator(db(), RW_ROOT . '/migrations');

if (in_array('--status', $argv, true)) {
	$applied = $migrator->applied();
	foreach ($migrator->available() as $version) {
		echo (in_array($version, $applied, true) ? '  applied  ' : '  PENDING  ') . $version . PHP_EOL;
	}
	exit(0);
}

$pending = $migrator->pending();
if (!$pending) {
	echo "Database is up to date.\n";
	exit(0);
}
echo "Applying " . count($pending) . " migration(s)...\n";
foreach ($migrator->migrate() as $version) {
	echo "  done  {$version}\n";
}
