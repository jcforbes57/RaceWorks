<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Auth;
use RaceWorks\Core\Scope;

/**
 * Notes typed on laps that have no row yet, kept in lap_notes_planned by plan
 * and seq. Every path that creates a strategy_laps row (the lap form, telemetry,
 * official timing, and the blank rows either leaves for missed laps) goes
 * through insertLap(), which folds the lap's planned note into the new row.
 *
 * A note belongs to the lap number. Deleting a lap, or a row appearing at a
 * seq before it, never moves a note to another number.
 */
final class PlannedNotes {
	public const MAX = 255;
	private const JOIN = ' · ';

	/** [seq => note] for a plan. */
	public static function forPlan(Scope $s, string $planId): array {
		$out = [];
		foreach ($s->all('SELECT seq, note FROM lap_notes_planned WHERE plan_id = :plan AND team_id = :team_id ORDER BY seq', ['plan' => $planId]) as $r) {
			$out[(int) $r['seq']] = $r['note'];
		}
		return $out;
	}

	/** Set the note for a seq, or clear it with null/blank. Returns false when a live lap row already holds that seq. */
	public static function set(Scope $s, string $planId, int $seq, ?string $note): bool {
		$note = $note === null ? '' : trim($note);
		$note = mb_substr($note, 0, self::MAX);
		return $s->transaction(function () use ($s, $planId, $seq, $note) {
			if ($s->value('SELECT COUNT(*) FROM strategy_laps WHERE plan_id = :plan AND team_id = :team_id AND seq = :seq AND deleted_at IS NULL', ['plan' => $planId, 'seq' => $seq]) > 0) {
				return false;
			}
			$row = $s->one('SELECT id FROM lap_notes_planned WHERE plan_id = :plan AND seq = :seq AND team_id = :team_id FOR UPDATE', ['plan' => $planId, 'seq' => $seq]);
			if ($note === '') {
				if ($row !== null) {
					$s->delete('lap_notes_planned', $row['id']);
				}
			} elseif ($row !== null) {
				$s->update('lap_notes_planned', $row['id'], ['note' => $note, 'updated_by' => Auth::userId()]);
			} else {
				$s->insert('lap_notes_planned', ['plan_id' => $planId, 'seq' => $seq, 'note' => $note, 'updated_by' => Auth::userId()]);
			}
			return true;
		});
	}

	/** Existing notes, then the planned one, joined and cut to the column's length. */
	public static function merge(?string $existing, string $planned): string {
		$existing = trim((string) $existing);
		return mb_substr($existing === '' ? $planned : $existing . self::JOIN . $planned, 0, self::MAX);
	}

	/**
	 * Insert a strategy_laps row ($row has plan_id and seq), appending the
	 * seq's planned note to its notes and deleting that note, in one transaction.
	 */
	public static function insertLap(Scope $s, array $row): string {
		return $s->transaction(function () use ($s, $row) {
			$planned = $s->one('SELECT id, note FROM lap_notes_planned WHERE plan_id = :plan AND seq = :seq AND team_id = :team_id FOR UPDATE', ['plan' => $row['plan_id'], 'seq' => (int) $row['seq']]);
			if ($planned !== null) {
				$row['notes'] = self::merge($row['notes'] ?? null, $planned['note']);
				$s->execute('DELETE FROM lap_notes_planned WHERE id = :id AND team_id = :team_id', ['id' => $planned['id']]);
			}
			return $s->insert('strategy_laps', $row, false);
		});
	}
}
