<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Auth;
use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;

/**
 * Jobs and sub-jobs (one level). A job with sub-jobs is a heading for them:
 *   - it is done exactly when all its sub-jobs are (setDone keeps that true)
 *   - ticking it ticks them all; unticking it unticks them all
 *   - progress counts work items: jobs without sub-jobs, plus sub-jobs
 */
final class Jobs {
	/** SQL for "work items in list l" (use in a subquery with alias l). */
	public const LEAF = 'NOT EXISTS (SELECT 1 FROM jobs c WHERE c.parent_id = j.id)';

	/** done / total work items for a list, as SQL columns (alias l for the list). */
	public static function countsSql(): string {
		return '(SELECT COUNT(*) FROM jobs j WHERE j.list_id = l.id AND ' . self::LEAF . ') AS total,
			(SELECT COUNT(*) FROM jobs j WHERE j.list_id = l.id AND ' . self::LEAF . " AND j.status = 'done') AS done";
	}

	/** Tick or untick a job; a heading takes its sub-jobs with it, and a sub-job updates its heading. */
	public static function setDone(Scope $s, array $job, bool $done): void {
		$children = $s->all('SELECT id, status FROM jobs WHERE team_id = :team_id AND parent_id = :id', ['id' => $job['id']]);
		foreach ($children as $c) {
			if (($c['status'] === 'done') !== $done) {
				$s->update('jobs', $c['id'], self::statusFields($done));
			}
		}
		$s->update('jobs', $job['id'], self::statusFields($done));
		if ($job['parent_id']) {
			self::syncParent($s, $job['parent_id']);
		}
	}

	/** A heading is done exactly when every sub-job is. */
	public static function syncParent(Scope $s, string $parentId): void {
		$parent = $s->find('jobs', $parentId);
		if (!$parent) {
			return;
		}
		$open = (int) $s->value("SELECT COUNT(*) FROM jobs WHERE team_id = :team_id AND parent_id = :id AND status <> 'done'", ['id' => $parentId]);
		$any = (int) $s->value('SELECT COUNT(*) FROM jobs WHERE team_id = :team_id AND parent_id = :id', ['id' => $parentId]);
		if (!$any) {
			return;
		}
		$done = $open === 0;
		if (($parent['status'] === 'done') !== $done) {
			$s->update('jobs', $parentId, self::statusFields($done));
		}
	}

	private static function statusFields(bool $done): array {
		return [
			'status' => $done ? 'done' : 'todo',
			'done_at' => $done ? Time::nowUtc() : null,
			'done_by' => $done ? Auth::userId() : null,
		];
	}

	/**
	 * Lists typed the old way, sub-items as "-" lines under a heading line:
	 * each "-" job becomes a sub-job of the nearest heading above it (the
	 * dash is dropped). Returns how many moved.
	 */
	public static function nestDashes(Scope $s, string $listId): int {
		$jobs = $s->all('SELECT id, title, parent_id FROM jobs WHERE team_id = :team_id AND list_id = :list AND parent_id IS NULL ORDER BY sort_order, created_at', ['list' => $listId]);
		$heading = null;
		$moved = 0;
		$order = [];
		foreach ($jobs as $j) {
			if (preg_match('/^\s*[-–•*]\s*(.+)$/u', $j['title'], $m) && $heading !== null) {
				$order[$heading] = ($order[$heading] ?? 0) + 10;
				$s->update('jobs', $j['id'], ['parent_id' => $heading, 'title' => mb_substr(trim($m[1]), 0, 200), 'sort_order' => $order[$heading]]);
				$moved++;
			} else {
				$heading = $j['id'];
			}
		}
		foreach (array_keys($order) as $parentId) {
			self::syncParent($s, $parentId);
		}
		return $moved;
	}

	/** Does this list have "-" lines that could become sub-jobs? */
	public static function hasDashes(array $jobs): bool {
		foreach ($jobs as $j) {
			if ($j['parent_id'] === null && preg_match('/^\s*[-–•*]\s*\S/u', $j['title'])) {
				return true;
			}
		}
		return false;
	}
}
