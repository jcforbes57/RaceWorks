<?php
declare(strict_types=1);

namespace RaceWorks\Controllers\Strategy;

use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Telemetry\Status;

/** A run sheet's logger data: the imported data logger file and the live columns the sheet shows. */
final class LoggerController {
	use PlanAccess;

	/** The import page: upload, pick the session block, pick the columns to show. */
	public function logger(Request $request, string $id): Response|string {
		$plan = $this->plan($id);
		$row = scope()->one('SELECT * FROM strategy_logger WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $id]);
		$error = null;
		if ($request->isPost()) {
			require_can('strategy.edit');
			$file = $request->file('csv');
			if ($file !== null) {
				$text = ($file['error'] ?? 1) === UPLOAD_ERR_OK && $file['size'] <= 4_000_000 ? (string) file_get_contents($file['tmp_name']) : '';
				if (!mb_check_encoding($text, 'UTF-8')) {
					$text = mb_convert_encoding($text, 'UTF-8', 'Windows-1252');
				}
				$parsed = \RaceWorks\LoggerImport::parse($text);
				if (!$parsed['columns'] || !$parsed['blocks']) {
					$error = 'No laps found. Export lap statistics as CSV: one row per lap, a lap number column, one column per channel.';
				} else {
					$data = [
						'source_name' => mb_substr((string) ($file['name'] ?? 'logger.csv'), 0, 160),
						'columns_json' => json_encode(['columns' => $parsed['columns'], 'block' => count($parsed['blocks']) - 1, 'lap_column' => $parsed['lapColumn']], JSON_UNESCAPED_UNICODE),
						'rows_json' => json_encode($parsed['blocks'], JSON_UNESCAPED_UNICODE),
					];
					if ($row) {
						scope()->update('strategy_logger', $row['id'], $data);
					} else {
						scope()->insert('strategy_logger', $data + ['plan_id' => $id]);
					}
					$this->bumpPlan($id);
					flash(count($parsed['blocks']) > 1 ? 'Imported. The file has ' . count($parsed['blocks']) . ' sessions: check the right one is chosen.' : 'Imported.');
					return redirect('/strategy/' . $id . ($request->post('return') === 'report' ? '/report' : '/logger'));
				}
			} elseif (!$row) {
				// Live from telemetry: pick from the session's channels.
				$show = array_values(array_intersect((array) $request->post('show', []), Status::liveColumns(scope(), $plan)));
				scope()->update('strategy_plans', $id, ['data_columns' => json_encode(array_slice($show, 0, 12), JSON_UNESCAPED_UNICODE)]);
				$this->bumpPlan($id);
				flash('Saved.');
				return redirect('/strategy/' . $id);
			} else {
				[$meta, $blocks] = self::loggerImport($row);
				$meta['block'] = max(0, min(count($blocks) - 1, (int) $request->post('block', $meta['block'])));
				$show = array_values(array_intersect((array) $request->post('show', []), $meta['columns']));
				scope()->update('strategy_logger', $row['id'], ['columns_json' => json_encode($meta, JSON_UNESCAPED_UNICODE)]);
				scope()->update('strategy_plans', $id, ['data_columns' => json_encode(array_slice($show, 0, 12), JSON_UNESCAPED_UNICODE)]);
				$this->bumpPlan($id);
				flash('Saved.');
				return redirect('/strategy/' . $id);
			}
		}
		$liveColumns = $row ? [] : Status::liveColumns(scope(), $plan);
		[$meta, $blocks] = $row ? self::loggerImport($row) : [$liveColumns ? ['columns' => $liveColumns, 'block' => 0] : null, []];
		return view('strategy/logger', [
			'title' => 'Logger data · ' . $plan['name'],
			'nav' => 'strategy',
			'plan' => $plan,
			'event' => scope()->findOrFail('events', $plan['event_id']),
			'row' => $row,
			'meta' => $meta,
			'blocks' => $blocks,
			'shown' => json_decode((string) $plan['data_columns'], true) ?: [],
			'live' => (bool) $liveColumns,
			'error' => $error,
		]);
	}

	/** Remove a CSV import, so the sheet shows live telemetry channels instead. */
	public function deleteLogger(Request $request, string $id): Response {
		$this->plan($id);
		$row = scope()->one('SELECT id FROM strategy_logger WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $id]);
		if ($row) {
			scope()->delete('strategy_logger', $row['id']);
			scope()->update('strategy_plans', $id, ['data_columns' => null]);
			$this->bumpPlan($id);
			flash('Import deleted.');
		}
		return redirect('/strategy/' . $id . '/logger');
	}
}
