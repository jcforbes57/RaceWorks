<?php
declare(strict_types=1);

namespace RaceWorks\Core;

/**
 * Applies migrations/*.sql files in filename order and remembers which have
 * run in the schema_migrations table.
 *
 * To change the database: add a new numbered file (e.g. 005_add_fuel_type.sql),
 * never edit one that has already been applied somewhere. Every copy of the
 * database then catches up by running whatever it hasn't seen yet — from the
 * Setup page in the browser or `php bin/migrate.php` in cPanel's Terminal.
 *
 * MySQL can't roll back CREATE/ALTER TABLE, so a file that fails halfway
 * leaves the statements before the failure applied. The CREATE TABLE IF NOT
 * EXISTS style in our files means fixing the problem and re-running is safe.
 */
final class Migrator {
	public function __construct(private Db $db, private string $dir) {
	}

	public function ensureTable(): void {
		$this->db->run(
			'CREATE TABLE IF NOT EXISTS schema_migrations (
				version VARCHAR(100) NOT NULL,
				applied_at DATETIME NOT NULL,
				PRIMARY KEY (version)
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
		);
	}

	/** @return string[] versions (file names without .sql) in order */
	public function available(): array {
		$files = glob($this->dir . '/*.sql') ?: [];
		sort($files, SORT_STRING);
		return array_map(fn ($f) => basename($f, '.sql'), $files);
	}

	public function applied(): array {
		$this->ensureTable();
		return $this->db->column('SELECT version FROM schema_migrations ORDER BY version');
	}

	public function pending(): array {
		return array_values(array_diff($this->available(), $this->applied()));
	}

	/** Run everything pending. Returns the versions applied. */
	public function migrate(): array {
		$done = [];
		foreach ($this->pending() as $version) {
			$sql = (string) file_get_contents($this->dir . '/' . $version . '.sql');
			foreach (self::split($sql) as $statement) {
				$this->db->run($statement);
			}
			$this->db->insert('schema_migrations', ['version' => $version, 'applied_at' => gmdate('Y-m-d H:i:s')]);
			$done[] = $version;
		}
		return $done;
	}

	/**
	 * Split a .sql file into statements: drop "-- comment" lines, then cut at
	 * every semicolon that ends a line. Keep semicolons out of string values
	 * in migrations and this stays correct.
	 */
	public static function split(string $sql): array {
		$lines = array_filter(
			preg_split('/\R/', $sql) ?: [],
			fn ($line) => !str_starts_with(ltrim($line), '--'),
		);
		$statements = preg_split('/;\s*(?:\R|$)/', implode("\n", $lines)) ?: [];
		return array_values(array_filter(array_map('trim', $statements), fn ($s) => $s !== ''));
	}
}
