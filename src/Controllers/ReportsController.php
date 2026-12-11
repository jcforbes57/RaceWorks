<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Debrief;
use RaceWorks\Reports\Builder;
use RaceWorks\Reports\Layout;
use RaceWorks\Reports\Source;

/** Session data reports (docs/plan-session-reports.md): a run sheet's report, and the layouts in Settings. */
final class ReportsController {
	/** One session's report, from its run sheet's logger import. */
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
				'SELECT sp.id, sp.name, ev.name AS event_name FROM strategy_logger lg JOIN strategy_plans sp ON sp.id = lg.plan_id AND sp.team_id = lg.team_id
				 JOIN events ev ON ev.id = sp.event_id AND ev.team_id = sp.team_id WHERE lg.team_id = :team_id ORDER BY lg.updated_at DESC LIMIT 40',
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
