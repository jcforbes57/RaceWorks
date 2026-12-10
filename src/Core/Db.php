<?php
declare(strict_types=1);

namespace RaceWorks\Core;

use PDO;
use PDOStatement;

/**
 * A thin wrapper around PDO.
 *
 * ShopWorks uses mysqli with mysqli_real_escape_string(). RaceWorks uses PDO
 * prepared statements instead: the SQL and the values travel to MySQL
 * separately, so there is nothing to escape and no way to forget to. Write a
 * placeholder like :name in the SQL and pass ['name' => $value].
 *
 *     $rows = db()->all('SELECT * FROM users WHERE email = :email', ['email' => $email]);
 *
 * Most code should not call this class directly for team data. Use scope()
 * (Core/Scope.php), which adds the team filter for you.
 */
final class Db {
	private PDO $pdo;

	public function __construct(string $host, int $port, string $name, string $user, string $pass) {
		$dsn = "mysql:host={$host};port={$port};dbname={$name};charset=utf8mb4";
		$this->pdo = new PDO($dsn, $user, $pass, [
			// A failed query throws an exception instead of quietly returning false.
			PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
			// Rows come back as ['column' => value] arrays.
			PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
			// Emulated prepares let one placeholder (e.g. :team_id) appear more
			// than once in a query. Values are still escaped by the driver.
			PDO::ATTR_EMULATE_PREPARES => true,
		]);
		// Store and compare every DATETIME in UTC. PHP and MySQL on a shared
		// host can disagree about the time zone (ShopWorks #434); with the
		// connection pinned to UTC the database clock never matters.
		$this->pdo->exec("SET time_zone = '+00:00'");
		// Pin SQL behaviour so the app acts the same on any MySQL/MariaDB the
		// host runs. Strict mode turns "value too long" into an error instead
		// of silently cutting text off.
		$this->pdo->exec("SET SESSION sql_mode = 'STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'");
	}

	public static function fromConfig(): self {
		return new self(
			(string) Config::get('db.host', 'localhost'),
			(int) Config::get('db.port', 3306),
			(string) Config::get('db.name', ''),
			(string) Config::get('db.user', ''),
			(string) Config::get('db.pass', ''),
		);
	}

	public function pdo(): PDO {
		return $this->pdo;
	}

	/**
	 * Placeholders and params for "col IN (...)": [':in0, :in1', ['in0' => a, 'in1' => b]]. Repeats are dropped; an
	 * empty list gives 'NULL', which matches nothing. prefix: the param names, distinct per list in one query.
	 */
	public static function inList(array $values, string $prefix = 'in'): array {
		$params = [];
		foreach (array_values(array_unique($values)) as $i => $v) {
			$params[$prefix . $i] = $v;
		}
		return [$params ? ':' . implode(', :', array_keys($params)) : 'NULL', $params];
	}

	/** Prepare, bind and execute. Every other method goes through here. */
	public function run(string $sql, array $params = []): PDOStatement {
		$stmt = $this->pdo->prepare($sql);
		foreach ($params as $key => $value) {
			$name = is_int($key) ? $key + 1 : ':' . ltrim((string) $key, ':');
			if (is_bool($value)) {
				$value = (int) $value;
			}
			$type = match (true) {
				is_int($value) => PDO::PARAM_INT,
				$value === null => PDO::PARAM_NULL,
				default => PDO::PARAM_STR,
			};
			$stmt->bindValue($name, is_float($value) ? (string) $value : $value, $type);
		}
		$stmt->execute();
		return $stmt;
	}

	/** All rows. */
	public function all(string $sql, array $params = []): array {
		return $this->run($sql, $params)->fetchAll();
	}

	/** First row, or null. */
	public function one(string $sql, array $params = []): ?array {
		$row = $this->run($sql, $params)->fetch();
		return $row === false ? null : $row;
	}

	/** First column of the first row, or null. */
	public function value(string $sql, array $params = []): mixed {
		$value = $this->run($sql, $params)->fetchColumn();
		return $value === false ? null : $value;
	}

	/** First column of every row, as a flat list. */
	public function column(string $sql, array $params = []): array {
		return $this->run($sql, $params)->fetchAll(PDO::FETCH_COLUMN);
	}

	public function insert(string $table, array $data): void {
		self::assertIdentifier($table);
		$columns = array_keys($data);
		array_walk($columns, [self::class, 'assertIdentifier']);
		$sql = 'INSERT INTO `' . $table . '` (`' . implode('`, `', $columns) . '`) VALUES (:' . implode(', :', $columns) . ')';
		$this->run($sql, $data);
	}

	/** UPDATE ... SET $data WHERE $where (all conditions joined with AND). Returns rows changed. */
	public function update(string $table, array $data, array $where): int {
		self::assertIdentifier($table);
		$set = [];
		$params = [];
		foreach ($data as $column => $value) {
			self::assertIdentifier($column);
			$set[] = "`{$column}` = :set_{$column}";
			$params["set_{$column}"] = $value;
		}
		$conditions = [];
		foreach ($where as $column => $value) {
			self::assertIdentifier($column);
			$conditions[] = "`{$column}` = :where_{$column}";
			$params["where_{$column}"] = $value;
		}
		$sql = 'UPDATE `' . $table . '` SET ' . implode(', ', $set) . ' WHERE ' . implode(' AND ', $conditions);
		return $this->run($sql, $params)->rowCount();
	}

	public function delete(string $table, array $where): int {
		self::assertIdentifier($table);
		$conditions = [];
		$params = [];
		foreach ($where as $column => $value) {
			self::assertIdentifier($column);
			$conditions[] = "`{$column}` = :{$column}";
			$params[$column] = $value;
		}
		return $this->run('DELETE FROM `' . $table . '` WHERE ' . implode(' AND ', $conditions), $params)->rowCount();
	}

	/**
	 * Run $fn inside a transaction: either everything in it is saved, or (if it
	 * throws) nothing is. Nested calls join the outer transaction.
	 */
	public function transaction(callable $fn): mixed {
		if ($this->pdo->inTransaction()) {
			return $fn($this);
		}
		$this->pdo->beginTransaction();
		try {
			$result = $fn($this);
			$this->pdo->commit();
			return $result;
		} catch (\Throwable $e) {
			if ($this->pdo->inTransaction()) {
				$this->pdo->rollBack();
			}
			throw $e;
		}
	}

	/**
	 * Table and column names can't be bound like values, so they're checked
	 * instead. They always come from our own code, never from a form, but the
	 * check makes that a rule rather than a habit.
	 */
	public static function assertIdentifier(string $name): void {
		if (!preg_match('/^[a-z_][a-z0-9_]*$/', $name)) {
			throw new \InvalidArgumentException("Unsafe SQL identifier: {$name}");
		}
	}
}
