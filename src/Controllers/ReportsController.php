<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Debrief;
use RaceWorks\LoggerImport;
use RaceWorks\Reports\Builder;
use RaceWorks\Reports\Layout;
use RaceWorks\Reports\Source;

/** Session data reports (docs/plan-session-reports.md): a session's report and its upload, and the layouts in Settings. */
final class ReportsController {
	/** One session's report, from its own upload (or the run sheet's Logger data). */
	public function session(Request $request, string $id): string {
		$plan = scope()->findOrFail('strategy_plans', $id);
		$event = scope()->findOrFail('events', $plan['event_id']);
		$src = new Source(scope());
		$car = $src->car($plan);
		$session = $src->session($plan);
		$data = [
			'title' => 'Data report · ' . $plan['name'],
			'nav' => 'strategy',
			'plan' => $plan,
			'event' => $event,
			'car' => $car,
			'session' => $session,
			'report' => null,
			'layout' => null,
			'layoutRow' => null,
		];
		if ($session !== null) {
			[$layout, $row] = $src->layout($car, $session['columns']);
			$data['layout'] = $layout;
			$data['layoutRow'] = $row;
			$data['report'] = Builder::build($layout, [$session]);
			$data['drivers'] = $src->drivers($plan);
			$data['classBest'] = (new Debrief(scope()))->classBest($plan);
		}
		return view('reports/session', $data);
	}

	/**
	 * POST /strategy/{id}/report — the report's own export: a file (csv) uploaded, or the session in it chosen
	 * (block). Kept apart from the run sheet: the lap table never reads it. return=event goes back to the event's
	 * Data tab.
	 */
	public function upload(Request $request, string $id): Response {
		$plan = scope()->findOrFail('strategy_plans', $id);
		$row = scope()->one('SELECT * FROM report_uploads WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $id]);
		$file = $request->file('csv');
		if ($file !== null) {
			$data = LoggerImport::fromUpload($file);
			if ($data === null) {
				flash(LoggerImport::NO_LAPS, 'error');
			} else {
				$blocks = $data['blocks'];
				unset($data['blocks']);
				if ($row) {
					scope()->update('report_uploads', $row['id'], $data);
				} else {
					scope()->insert('report_uploads', $data + ['plan_id' => $id]);
				}
				flash($blocks > 1 ? 'Uploaded. The file has ' . $blocks . ' sessions: the last is shown; choose another above the report.' : 'Uploaded.');
			}
		} elseif ($row && $request->post('block') !== null) {
			$meta = json_decode((string) $row['columns_json'], true) ?: [];
			$count = count((array) json_decode((string) $row['rows_json'], true));
			$meta['block'] = max(0, min($count - 1, (int) $request->post('block')));
			scope()->update('report_uploads', $row['id'], ['columns_json' => json_encode($meta, JSON_UNESCAPED_UNICODE)]);
		}
		return $this->back($request, $plan);
	}

	/** POST /strategy/{id}/report/delete — remove the report's upload (the run sheet's own Logger data stays). */
	public function deleteUpload(Request $request, string $id): Response {
		$plan = scope()->findOrFail('strategy_plans', $id);
		$row = scope()->one('SELECT id FROM report_uploads WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $id]);
		if ($row) {
			scope()->delete('report_uploads', $row['id']);
			flash('Upload removed.');
		}
		return $this->back($request, $plan);
	}

	private function back(Request $request, array $plan): Response {
		if ($request->post('return') === 'event') {
			$car = (new Source(scope()))->car($plan);
			return redirect('/events/' . $plan['event_id'] . '/report' . ($car ? '?car=' . $car['id'] : ''));
		}
		return redirect('/strategy/' . $plan['id'] . '/report');
	}

	// ── Layouts (Settings → Reports) ──────────────────────────────────────────

	public function layouts(Request $request): string {
		$cars = [];
		foreach (scope()->all("SELECT id, nickname, report_layout_id FROM assets WHERE team_id = :team_id AND kind = 'car' AND report_layout_id IS NOT NULL ORDER BY nickname") as $a) {
			$cars[$a['report_layout_id']][] = $a['nickname'];
		}
		return view('settings/reports', [
			'title' => 'Reports',
			'layouts' => array_map(fn ($r) => $r + ['channels' => count(Layout::fromRow($r)->channels)], scope()->all('SELECT * FROM report_layouts WHERE team_id = :team_id ORDER BY name')),
			'cars' => $cars,
		]);
	}

	/**
	 * The layout editor. ?sample= a run sheet with an import: its columns are
	 * offered as you type, and the ones the layout doesn't map yet are added
	 * as guessed rows (saved only if you save). A new layout from a report
	 * (?from=) starts as the guess for that import, for that car.
	 */
	public function layout(Request $request, string $id = 'new'): string {
		$row = $id === 'new' ? null : scope()->findOrFail('report_layouts', $id);
		$layout = $row ? Layout::fromRow($row) : new Layout('', [], null);
		$sampleId = (string) ($request->query('sample') ?: $request->query('from') ?: '');
		$sample = $sampleId !== '' ? scope()->find('strategy_plans', $sampleId) : null;
		$src = new Source(scope());
		$sampleSession = $sample ? $src->session($sample) : null;
		$added = [];
		if ($sampleSession) {
			$mapped = array_flip($layout->match($sampleSession['columns']));
			foreach ($sampleSession['columns'] as $col) {
				if (!isset($mapped[$col])) {
					$added[] = Layout::guessColumn($col);
				}
			}
			if ($row === null && $layout->channels === []) {
				$layout = Layout::guess($sampleSession['columns'], '');
				$added = [];
			}
		}
		$checked = $row ? scope()->column("SELECT id FROM assets WHERE team_id = :team_id AND report_layout_id = :id", ['id' => $row['id']]) : [];
		if ($row === null && $sample && ($car = $src->car($sample))) {
			$checked[] = $car['id'];
		}
		return view('settings/report_layout', [
			'title' => $row ? $row['name'] : 'New report layout',
			'row' => $row,
			'layout' => $layout,
			'rows' => array_merge($layout->channels, Layout::clean($added)),
			'addedFrom' => $added ? count($added) : 0,
			'sample' => $sample,
			'sampleColumns' => $sampleSession['columns'] ?? [],
			'samples' => scope()->all(
				// Sessions with data: the report's own upload or the run sheet's Logger data.
				'SELECT sp.id, sp.name, ev.name AS event_name, MAX(d.updated_at) AS at
				 FROM (SELECT plan_id, updated_at FROM report_uploads WHERE team_id = :team_id
				       UNION ALL SELECT plan_id, updated_at FROM strategy_logger WHERE team_id = :team_id) d
				 JOIN strategy_plans sp ON sp.id = d.plan_id AND sp.team_id = :team_id
				 JOIN events ev ON ev.id = sp.event_id AND ev.team_id = sp.team_id
				 GROUP BY sp.id, sp.name, ev.name ORDER BY at DESC LIMIT 40',
			),
			'cars' => scope()->all("SELECT id, nickname, report_layout_id FROM assets WHERE team_id = :team_id AND kind = 'car' AND is_active = 1 ORDER BY nickname"),
			'checked' => $checked,
		]);
	}

	public function saveLayout(Request $request, string $id = 'new'): Response {
		$row = $id === 'new' ? null : scope()->findOrFail('report_layouts', $id);
		$name = mb_substr(trim($request->str('name')), 0, 80);
		$channels = Layout::clean(array_values((array) $request->post('ch', [])));
		$lapTime = trim($request->str('lap_time_channel'));
		if ($name === '') {
			flash('Give the layout a name.', 'error');
			return redirect($row ? '/settings/reports/' . $row['id'] : '/settings/reports/new');
		}
		$data = [
			'name' => $name,
			'channels_json' => json_encode($channels, JSON_UNESCAPED_UNICODE),
			'lap_time_channel' => in_array($lapTime, array_column($channels, 'name'), true) ? $lapTime : null,
		];
		scope()->transaction(function () use (&$row, $data, $request): void {
			if ($row) {
				scope()->update('report_layouts', $row['id'], $data);
			} else {
				$row = ['id' => scope()->insert('report_layouts', $data)];
			}
			// The cars ticked use this layout; cars unticked stop using it.
			$want = array_map('strval', (array) $request->post('cars', []));
			foreach (scope()->all("SELECT id, report_layout_id FROM assets WHERE team_id = :team_id AND kind = 'car'") as $a) {
				$on = in_array($a['id'], $want, true);
				if ($on && $a['report_layout_id'] !== $row['id']) {
					scope()->update('assets', $a['id'], ['report_layout_id' => $row['id']]);
				} elseif (!$on && $a['report_layout_id'] === $row['id']) {
					scope()->update('assets', $a['id'], ['report_layout_id' => null]);
				}
			}
		});
		flash('Layout saved.');
		return redirect('/settings/reports/' . $row['id']);
	}

	public function deleteLayout(Request $request, string $id): Response {
		$row = scope()->findOrFail('report_layouts', $id);
		scope()->delete('report_layouts', $row['id']);
		flash('Layout deleted. Its cars get a guessed layout until they have another.');
		return redirect('/settings/reports');
	}
}
