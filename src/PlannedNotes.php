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

	/**
	 * Set the note for a seq, or clear it with null/blank. Returns 'planned' when
	 * it is kept as a planned note, 'row' when the lap's row appeared first and
	 * the text was appended to that row's notes instead. $replaces: planned
	 * text already folded into the row that this note takes the place of (a
	 * note still being typed when its lap's row arrived); it is taken out of
	 * the row's notes first, whatever else they hold now.
	 *
	 * The plan row is locked first, as storeLaps and the fills do, so a note
	 * saved as a row is created lands on the row or is folded into it, never
	 * orphaned under a seq that already has one.
	 */
	public static function set(Scope $s, string $planId, int $seq, ?string $note, ?string $replaces = null): string {
		$note = mb_substr(trim((string) $note), 0, self::MAX);
		$replaces = trim((string) $replaces);
		return $s->transaction(function () use ($s, $planId, $seq, $note, $replaces) {
			$s->one('SELECT id FROM strategy_plans WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $planId]);
			$lap = $s->one('SELECT id, notes FROM strategy_laps WHERE plan_id = :plan AND team_id = :team_id AND seq = :seq AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1', ['plan' => $planId, 'seq' => $seq]);
			if ($lap !== null) {
				$notes = $replaces !== '' ? self::withoutPlanned($lap['notes'], $replaces) : $lap['notes'];
				if ($note !== '') {
					$notes = self::merge($notes, $note);
				}
				if ($notes !== $lap['notes']) {
					$s->update('strategy_laps', $lap['id'], ['notes' => $notes === '' ? null : $notes]);
				}
				return 'row';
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
			return 'planned';
		});
	}

	/**
	 * Existing notes, then the planned one, joined. Over the column's length
	 * the existing notes give way, never the planned note: it is always whole
	 * at the end, so withoutPlanned can take it back out exactly.
	 */
	public static function merge(?string $existing, string $planned): string {
		$existing = trim((string) $existing);
		$planned = mb_substr(trim($planned), 0, self::MAX);
		// Text the notes already are, or end with, is not added again.
		if ($existing === $planned || str_ends_with($existing, self::JOIN . $planned)) {
			return $existing;
		}
		if ($existing === '') {
			return $planned;
		}
		$room = self::MAX - mb_strlen(self::JOIN) - mb_strlen($planned);
		if ($room <= 0) {
			return $planned;
		}
		$kept = rtrim(mb_substr($existing, 0, $room));
		return $kept === '' ? $planned : $kept . self::JOIN . $planned;
	}

	/**
	 * $notes with a planned note merged into it ("notes · planned") taken
	 * back out; '' when nothing is left. Only an exact last segment is taken:
	 * anything else is the row's own text. The JS twin is
	 * RWInlineEdit.withoutPlanned (public/js/inline-edit.js); both run the
	 * cases in tests/fixtures/without-planned.json.
	 */
	public static function withoutPlanned(?string $notes, string $planned): string {
		$notes = trim((string) $notes);
		$planned = trim($planned);
		if ($planned === '') {
			return $notes;
		}
		if ($notes === $planned) {
			return '';
		}
		if (str_ends_with($notes, self::JOIN . $planned)) {
			return substr($notes, 0, strlen($notes) - strlen(self::JOIN . $planned));
		}
		return $notes;
	}

	/** $notes with the segment $auto taken out of a joined note; null when nothing is left. A note without it comes back as it was. */
	public static function without(?string $notes, string $auto): ?string {
		if ($notes === null) {
			return null;
		}
		$kept = array_values(array_filter(explode(self::JOIN, $notes), fn ($part) => $part !== $auto));
		return count($kept) === count(explode(self::JOIN, $notes)) ? $notes : ($kept ? implode(self::JOIN, $kept) : null);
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
