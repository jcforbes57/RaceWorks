<?php
declare(strict_types=1);

namespace RaceWorks\Core;

/**
 * Team-scoped data access — the multi-tenancy safety net.
 *
 * RaceWorks is built so many teams can share one database. Every team-owned
 * table has a team_id column, and every query against those tables must filter
 * on it. Rather than trusting every page to remember, team data goes through
 * scope(), which:
 *
 *   1. refuses to run SQL that doesn't mention :team_id (a missing filter
 *      becomes a loud error during development instead of a quiet data leak)
 *   2. always fills :team_id with the signed-in user's current team, so the
 *      value can't come from a form
 *   3. records every insert/update/delete in audit_log, which gives the whole
 *      app a change history for free
 *
 *     scope()->all('SELECT * FROM tracks WHERE team_id = :team_id ORDER BY name');
 *     $id = scope()->insert('tracks', ['name' => 'VIR']);
 *     scope()->update('tracks', $id, ['city' => 'Alton']);
 */
final class Scope {
	/** Tables whose audit entries record that something changed but not the values. */
	private const REDACTED_TABLES = ['person_private', 'person_loyalty'];

	/** Columns never written into audit diffs. */
	private const QUIET_COLUMNS = ['updated_at', 'created_at'];

	public function __construct(
		private Db $db,
		private string $teamId,
		private ?string $userId,
	) {
	}

	public function teamId(): string {
		return $this->teamId;
	}

	public function db(): Db {
		return $this->db;
	}

	public function all(string $sql, array $params = []): array {
		return $this->db->all($this->guard($sql), $this->params($params));
	}

	public function one(string $sql, array $params = []): ?array {
		return $this->db->one($this->guard($sql), $this->params($params));
	}

	public function value(string $sql, array $params = []): mixed {
		return $this->db->value($this->guard($sql), $this->params($params));
	}

	public function column(string $sql, array $params = []): array {
		return $this->db->column($this->guard($sql), $this->params($params));
	}

	/** Run a write statement (UPDATE/DELETE with custom conditions). Not audited. */
	public function execute(string $sql, array $params = []): int {
		return $this->db->run($this->guard($sql), $this->params($params))->rowCount();
	}

	public function find(string $table, ?string $id): ?array {
		Db::assertIdentifier($table);
		if (!Uuid::valid($id)) {
			return null;
		}
		return $this->one("SELECT * FROM `{$table}` WHERE id = :id AND team_id = :team_id", ['id' => $id]);
	}

	/** Like find(), but a missing row becomes a 404 page. */
	public function findOrFail(string $table, ?string $id): array {
		$row = $this->find($table, $id);
		if ($row === null) {
			throw new HttpException(404);
		}
		return $row;
	}

	/**
	 * Insert a row for this team. Returns its id (generated unless $data['id']
	 * is a valid UUID). Pass $audit = false for rows the app creates on its
	 * own in bulk (an event's day headings), so the change log only shows
	 * what people did.
	 */
	public function insert(string $table, array $data, bool $audit = true): string {
		$id = Uuid::valid($data['id'] ?? null) ? $data['id'] : Uuid::v7();
		$now = gmdate('Y-m-d H:i:s');
		$row = array_merge(['created_at' => $now, 'updated_at' => $now], $data, ['id' => $id, 'team_id' => $this->teamId]);
		$this->db->insert($table, $row);
		if ($audit) {
			$this->audit($table, $id, 'create', $this->redact($table, $data));
		}
		return $id;
	}

	/** Update one of this team's rows. Only columns whose value changed are logged ($audit = false skips the log). */
	public function update(string $table, string $id, array $data, bool $audit = true): void {
		$before = $this->findOrFail($table, $id);
		unset($data['id'], $data['team_id']);
		$changes = [];
		foreach ($data as $column => $value) {
			if (!array_key_exists($column, $before) || self::same($before[$column], $value)) {
				continue;
			}
			if (!in_array($column, self::QUIET_COLUMNS, true)) {
				$changes[$column] = [$before[$column], $value];
			}
		}
		if (!$changes) {
			return;
		}
		$data['updated_at'] = gmdate('Y-m-d H:i:s');
		$this->db->update($table, $data, ['id' => $id, 'team_id' => $this->teamId]);
		if ($audit) {
			$this->audit($table, $id, 'update', $this->redact($table, $changes));
		}
	}

	public function delete(string $table, string $id): void {
		$before = $this->findOrFail($table, $id);
		$this->db->delete($table, ['id' => $id, 'team_id' => $this->teamId]);
		$this->audit($table, $id, 'delete', $this->redact($table, $before));
	}

	public function transaction(callable $fn): mixed {
		return $this->db->transaction(fn () => $fn($this));
	}

	private function guard(string $sql): string {
		if (!str_contains($sql, ':team_id')) {
			throw new \LogicException('Team-scoped query has no :team_id filter: ' . $sql);
		}
		return $sql;
	}

	private function params(array $params): array {
		$params['team_id'] = $this->teamId;
		return $params;
	}

	/** Write an audit_log row. Called automatically by insert/update/delete; public for the few places that write outside scope (team settings, members). */
	public function audit(string $table, string $id, string $action, array $changes): void {
		foreach (self::QUIET_COLUMNS as $column) {
			unset($changes[$column]);
		}
		$this->db->insert('audit_log', [
			'id' => Uuid::v7(),
			'team_id' => $this->teamId,
			'user_id' => $this->userId,
			'entity_type' => $table,
			'entity_id' => $id,
			'action' => $action,
			'changes' => $changes ? json_encode($changes, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : null,
			'created_at' => gmdate('Y-m-d H:i:s'),
		]);
	}

	private function redact(string $table, array $data): array {
		if (in_array($table, self::REDACTED_TABLES, true)) {
			return array_fill_keys(array_keys($data), '[private]');
		}
		foreach ($data as $column => $value) {
			if (str_ends_with((string) $column, '_enc')) {
				$data[$column] = '[encrypted]';
			}
		}
		return $data;
	}

	/** Compare a database value with a new one ("12.500" from MySQL equals 12.5). */
	private static function same(mixed $old, mixed $new): bool {
		if ($old === null || $new === null) {
			return $old === $new;
		}
		if (is_numeric($old) && is_numeric($new)) {
			return (float) $old === (float) $new;
		}
		return (string) $old === (string) $new;
	}
}
