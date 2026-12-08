<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;
use RaceWorks\Core\Uuid;

/**
 * Who has a run sheet open, and which window they are typing in. Advisory:
 * it never blocks a save. Each browser tab reports with its poll (/state):
 * its client id, and while a field has focus and was typed in within a
 * minute, the window (and record) it is in. One row per tab.
 */
final class SheetPresence {
	/** A tab not heard from for this long has left the sheet. */
	public const SEEN_S = 15;
	/** "Editing" lapses after this long without typing, or with no poll saying so. */
	public const EDITING_S = 60;
	/** A tab whose row says the same thing is re-stamped no more often than this. */
	private const RESTAMP_S = 6;
	/** Rows older than this are deleted. */
	private const KEEP_S = 3600;

	/** The window (data-window id) and record a poll says its tab is typing in: "fuel-plan" or "laps:<uuid>". */
	public static function parseEditing(mixed $raw): ?array {
		if (!is_string($raw) || $raw === '') {
			return null;
		}
		[$window, $record] = array_pad(explode(':', $raw, 2), 2, null);
		if (!preg_match('/^[a-z0-9-]{1,40}$/', $window)) {
			return null;
		}
		return ['window' => $window, 'record' => Uuid::valid($record) ? $record : null];
	}

	/** Record a poll from a tab. $editing: parseEditing()'s answer, or null when not typing. */
	public static function seen(Scope $s, string $planId, string $clientId, string $userId, ?array $editing): void {
		$row = $s->one(
			'SELECT user_id, window_id, record_id, editing_at, seen_at >= UTC_TIMESTAMP(3) - INTERVAL ' . self::RESTAMP_S . ' SECOND AS fresh
			 FROM sheet_presence WHERE plan_id = :plan AND client_id = :client AND team_id = :team_id',
			['plan' => $planId, 'client' => $clientId],
		);
		$same = $row !== null && (int) $row['fresh'] === 1 && $row['user_id'] === $userId && $editing === null && $row['editing_at'] === null;
		if ($same) {
			return;
		}
		$s->execute(
			'INSERT INTO sheet_presence (plan_id, client_id, team_id, user_id, window_id, record_id, seen_at, editing_at)
			 VALUES (:plan, :client, :team_id, :user, :window, :record, UTC_TIMESTAMP(3), ' . ($editing ? 'UTC_TIMESTAMP(3)' : 'NULL') . ')
			 ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), window_id = VALUES(window_id), record_id = VALUES(record_id),
				seen_at = VALUES(seen_at), editing_at = VALUES(editing_at)',
			['plan' => $planId, 'client' => $clientId, 'user' => $userId, 'window' => $editing['window'] ?? null, 'record' => $editing['record'] ?? null],
		);
		if ($row === null) {
			$s->execute('DELETE FROM sheet_presence WHERE team_id = :team_id AND plan_id = :plan AND seen_at < UTC_TIMESTAMP(3) - INTERVAL ' . self::KEEP_S . ' SECOND', ['plan' => $planId]);
		}
	}

	/** A save from this tab: it is no longer typing. */
	public static function saved(Scope $s, string $planId, ?string $clientId): void {
		if ($clientId === null) {
			return;
		}
		$s->execute(
			'UPDATE sheet_presence SET editing_at = NULL, window_id = NULL, record_id = NULL WHERE team_id = :team_id AND plan_id = :plan AND client_id = :client',
			['plan' => $planId, 'client' => $clientId],
		);
	}

	/**
	 * The people on the sheet now, one entry per person (their tabs folded together): name, whether it is the
	 * asker, and where they are typing, if anywhere.
	 *
	 * @return list<array{user_id: string, name: string, me: bool, editing: list<array{window: string, record: ?string}>}>
	 */
	public static function forPlan(Scope $s, string $planId, ?string $meUserId): array {
		$rows = $s->all(
			'SELECT p.user_id, u.name, p.window_id, p.record_id, p.editing_at >= UTC_TIMESTAMP(3) - INTERVAL ' . self::EDITING_S . ' SECOND AS editing
			 FROM sheet_presence p JOIN users u ON u.id = p.user_id
			 WHERE p.team_id = :team_id AND p.plan_id = :plan AND p.seen_at >= UTC_TIMESTAMP(3) - INTERVAL ' . self::SEEN_S . ' SECOND
			 ORDER BY u.name, p.user_id',
			['plan' => $planId],
		);
		$out = [];
		foreach ($rows as $r) {
			$p = &$out[$r['user_id']];
			$p ??= ['user_id' => $r['user_id'], 'name' => (string) $r['name'], 'me' => $r['user_id'] === $meUserId, 'editing' => []];
			if ((int) $r['editing'] === 1 && $r['window_id'] !== null) {
				$p['editing'][] = ['window' => $r['window_id'], 'record' => $r['record_id']];
			}
			unset($p);
		}
		return array_values($out);
	}
}
