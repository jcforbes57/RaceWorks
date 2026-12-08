<?php
/**
 * RaceWorks configuration — copy this file to config/config.php and fill it in.
 *
 * 1. cPanel → MySQL Databases: create a database and a user, add the user to
 *    the database with ALL PRIVILEGES, and put the names below. cPanel prefixes
 *    both with your account name (e.g. jcforbes_raceworks).
 * 2. app_key: paste the 64-character key the setup screen shows you.
 * 3. config.php is git-ignored, so it never leaves the server and a deploy
 *    never overwrites it.
 */
return [
	'db' => [
		'host' => 'localhost',
		'port' => 3306,
		'name' => 'jcforbes_raceworks',
		'user' => 'jcforbes_rw',
		'pass' => '',
	],

	// Signs form tokens and encrypts private person data (travel ID and loyalty
	// numbers). Keep a copy with your database backups: if the key is lost,
	// those encrypted fields cannot be read again.
	'app_key' => '',

	// Where the app lives on the domain:
	//   ''           → https://raceworks.blackforestracing.com
	//   '/raceworks' → https://blackforestracing.com/raceworks
	// null = work it out from the request (fine for both setups above).
	'base_path' => null,

	// true only on a development machine: shows full error details in the browser.
	'debug' => false,

	// Red Mist developer credentials (redmist.racing → Developers). With them,
	// run sheets read Red Mist live timing with a token the server mints
	// (the secret stays here); blank reads it anonymously.
	'redmist' => [
		'client_id' => '',
		'client_secret' => '',
		// Where Red Mist's API lives. Leave it; only the demo (bin/demo) points it
		// at its local replay. Credentials are used only with the real one.
		'base_url' => 'https://api.redmist.racing/status',
	],

	// The demo (bin/demo): a replay of recorded races with a DEMO bar on every
	// page. Never true on a real server.
	'demo' => [
		'enabled' => false,
	],
];
