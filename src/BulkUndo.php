<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

/**
 * Undo for a list's bulk actions (ResourceController::bulk). Before the
 * action runs, the columns it may change are read for every row it may
 * touch; after, the rows whose columns changed are stored with their old
 * values (table bulk_undo). Undo writes exactly those values back, one row
 * at a time with no cascade: a job that was already done before a heading
 * was ticked stays done, and a part retired last month gets last month's
 * date back.
 */
final class BulkUndo {
	/** How long an Undo stays usable. */
	private const KEEP_HOURS = 24;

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

	/** The rows of $before that changed in $after, with their old values. */
	public static function changed(array $before, array $after): array {
		$out = [];
		foreach ($before as $id => $old) {
			$now = $after[$id] ?? null;
			if ($now === null) {
				continue;   // deleted: not something Undo can bring back
			}
			if ($old !== $now) {
				$out[$id] = $old;
			}
		}
		return $out;
	}

	/** Keep $rows for an Undo; returns its token. */
	public static function save(Scope $s, string $resource, array $rows): string {
		db()->run('DELETE FROM bulk_undo WHERE created_at < :cutoff', ['cutoff' => gmdate('Y-m-d H:i:s', time() - self::KEEP_HOURS * 3600)]);
		return $s->insert('bulk_undo', ['resource' => $resource, 'rows_json' => (string) json_encode($rows)], false);
	}

	/**
	 * Put back what $token recorded, once. Returns how many rows went back,
	 * or null when there is nothing to undo (used, too old, another team's,
	 * another resource's).
	 */
	public static function apply(Scope $s, string $resource, string $table, string $token): ?int {
		$saved = $token !== '' ? $s->find('bulk_undo', $token) : null;
		if ($saved === null || $saved['resource'] !== $resource || strtotime($saved['created_at'] . ' UTC') < time() - self::KEEP_HOURS * 3600) {
			return null;
		}
		$rows = json_decode($saved['rows_json'], true);
		$n = 0;
		foreach (is_array($rows) ? $rows : [] as $id => $old) {
			if (is_array($old) && $s->find($table, (string) $id) !== null) {
				$s->update($table, (string) $id, $old);
				$n++;
			}
		}
		$s->delete('bulk_undo', $token);
		return $n;
	}
}
