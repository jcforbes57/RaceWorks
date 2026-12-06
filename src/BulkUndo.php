<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

/**
 * Undo for a list's bulk actions (ResourceController::bulk). Before the
 * action runs, the columns it may change are read for every row it may
 * touch; after, each row whose columns changed is stored with its values
 * before and after (table bulk_undo). Undo puts the before values back, one
 * row at a time with no cascade: a job that was already done before its
 * heading was ticked stays done, a part put back in use gets its old retire
 * date back.
 *
 * Only rows still as the action left them go back. Rows are undone by
 * family (a spec's 'group' column: a heading and its sub-jobs), so if any
 * row of a family has changed since, the whole family stays as it is now,
 * and a heading never disagrees with its sub-jobs.
 */
final class BulkUndo {
	/** How long an Undo stays usable: it is for "oops", and its flash goes with the next action. */
	public const KEEP_SECONDS = 600;

	/** The columns of $ids in $table, by id. */
	public static function read(Scope $s, string $table, array $columns, array $ids): array {
		if (!$ids) {
			return [];
		}
		$in = [];
		$params = [];
		foreach (array_values($ids) as $i => $id) {
			$in[] = ':r' . $i;
			$params['r' . $i] = $id;
		}
		$cols = implode(', ', array_map(fn ($c) => '`' . str_replace('`', '', $c) . '`', $columns));
		$out = [];
		foreach ($s->all("SELECT id, $cols FROM `$table` WHERE team_id = :team_id AND id IN (" . implode(',', $in) . ')', $params) as $row) {
			$id = $row['id'];
			unset($row['id']);
			$out[$id] = $row;
		}
		return $out;
	}

	/**
	 * The rows whose values differ between $before and $after:
	 * {id: {before, after}}. A row gone after (deleted) is left out.
	 */
	public static function changed(array $before, array $after): array {
		$out = [];
		foreach ($before as $id => $old) {
			$now = $after[$id] ?? null;
			if ($now !== null && $old !== $now) {
				$out[$id] = ['before' => $old, 'after' => $now];
			}
		}
		return $out;
	}

	/**
	 * Keep $changes (changed()) for an Undo of $action; $group: the column
	 * whose value puts rows in one family, a row's own id when empty (null:
	 * each row alone). Returns the token.
	 */
	public static function save(Scope $s, string $table, string $resource, string $action, array $changes, ?string $group): string {
		db()->run('DELETE FROM bulk_undo WHERE created_at < :cutoff', ['cutoff' => gmdate('Y-m-d H:i:s', time() - self::KEEP_SECONDS)]);
		$keys = $group ? self::read($s, $table, [$group], array_keys($changes)) : [];
		$families = [];
		foreach (array_keys($changes) as $id) {
			$families[(string) (($keys[$id][$group] ?? null) ?: $id)][] = (string) $id;
		}
		return $s->insert('bulk_undo', ['resource' => $resource, 'rows_json' => (string) json_encode([
			'action' => $action,
			'rows' => $changes,
			'families' => array_values($families),
		])], false);
	}

	/**
	 * Put back what $token recorded, once. Returns [families put back,
	 * families left as they are because a row in them changed since], or
	 * null when there is nothing to undo (used, too old, another team's or
	 * another resource's). Then the spec's after_undo(Scope, ids put back)
	 * runs (jobs: a heading follows its sub-jobs again).
	 */
	public static function apply(Scope $s, string $resource, array $def, string $token): ?array {
		$saved = $token !== '' ? $s->find('bulk_undo', $token) : null;
		if ($saved === null || $saved['resource'] !== $resource || strtotime($saved['created_at'] . ' UTC') < time() - self::KEEP_SECONDS) {
			return null;
		}
		$s->delete('bulk_undo', $token);
		$data = json_decode($saved['rows_json'], true);
		// Only the columns the recorded action changes, whatever the record holds.
		$columns = $def['bulk'][$data['action'] ?? '']['columns'] ?? null;
		if (!is_array($columns) || !is_array($data['rows'] ?? null) || !is_array($data['families'] ?? null)) {
			return null;
		}
		$values = function (mixed $v) use ($columns): ?array {
			if (!is_array($v)) {
				return null;
			}
			$out = [];
			foreach ($columns as $c) {
				if (!array_key_exists($c, $v)) {
					return null;
				}
				$out[$c] = $v[$c];
			}
			return $out;
		};
		// Strict compares below are safe: PDO returns every column as a string
		// or null, and the JSON record keeps strings and nulls as they were.
		$now = self::read($s, $def['table'], $columns, array_keys($data['rows']));
		$restored = [];
		$back = 0;
		$left = 0;
		foreach ($data['families'] as $ids) {
			$ids = array_values(array_filter(is_array($ids) ? $ids : [], fn ($id) => is_string($id) && isset($data['rows'][$id])));
			$untouched = true;
			foreach ($ids as $id) {
				$after = $values($data['rows'][$id]['after'] ?? null);
				if ($after === null || $values($data['rows'][$id]['before'] ?? null) === null || !isset($now[$id]) || $values($now[$id]) !== $after) {
					$untouched = false;
					break;
				}
			}
			if (!$untouched) {
				$left++;
				continue;
			}
			foreach ($ids as $id) {
				$s->update($def['table'], $id, $values($data['rows'][$id]['before']));
				$restored[] = $id;
			}
			$back++;
		}
		$after = $def['bulk'][$data['action']]['after_undo'] ?? null;
		if ($after && $restored) {
			$after($s, $restored);
		}
		return [$back, $left];
	}
}
