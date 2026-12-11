<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Auth;
use RaceWorks\Core\HttpException;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\View;
use RaceWorks\Lookup;
use RaceWorks\SetupSheet;

/**
 * Setup sheets with full history.
 *
 * Saving never edits a setup: it creates a new version linked to the one it
 * came from (based_on_id). That gives "Changes" for free: the list of
 * differences between a setup and its parent, and between any two setups
 * of a car.
 */
final class SetupsController {
	public function index(Request $request): string {
		$cars = scope()->all("SELECT id, nickname, year, make, model FROM assets WHERE team_id = :team_id AND kind = 'car' AND is_active = 1 ORDER BY nickname");
		$latest = [];
		foreach (scope()->all(
			'SELECT s.* FROM setups s
			 JOIN (SELECT asset_id, MAX(created_at) AS latest FROM setups WHERE team_id = :team_id GROUP BY asset_id) m
				ON m.asset_id = s.asset_id AND m.latest = s.created_at
			 WHERE s.team_id = :team_id'
		) as $s) {
			$latest[$s['asset_id']] = $s;
		}
		$counts = [];
		foreach (scope()->all('SELECT asset_id, COUNT(*) AS n FROM setups WHERE team_id = :team_id GROUP BY asset_id') as $c) {
			$counts[$c['asset_id']] = (int) $c['n'];
		}
		$recent = scope()->all(
			'SELECT s.*, a.nickname, u.name AS author, e.name AS event_name FROM setups s
			 JOIN assets a ON a.id = s.asset_id
			 LEFT JOIN users u ON u.id = s.created_by
			 LEFT JOIN events e ON e.id = s.event_id
			 WHERE s.team_id = :team_id ORDER BY s.created_at DESC LIMIT 25'
		);
		return view('setups/index', [
			'title' => 'Setups',
			'nav' => 'setups',
			'cars' => $cars,
			'latest' => $latest,
			'counts' => $counts,
			'recent' => $recent,
			'templates' => scope()->all('SELECT id, name, updated_at FROM setup_templates WHERE team_id = :team_id ORDER BY name'),
		]);
	}

	/** GET/POST /setups/new — a new setup, or a change to an existing one (?based_on=). */
	public function create(Request $request): Response|string {
		require_can('setups.edit');
		$basedOn = $request->str('based_on') !== '' ? scope()->findOrFail('setups', $request->str('based_on')) : null;
		$assetId = $basedOn['asset_id'] ?? $request->str('asset_id');
		$asset = $assetId !== '' ? scope()->find('assets', $assetId) : null;
		if ($asset === null) {
			return view('setups/pick_car', ['title' => 'New setup', 'nav' => 'setups', 'cars' => Lookup::assets(['car'])]);
		}
		$templateId = $basedOn['template_id'] ?? ($request->str('template_id') ?: $this->templateFor($asset['id']));
		$template = scope()->findOrFail('setup_templates', $templateId);
		$sections = SetupSheet::parse($template['definition']);
		$base = $basedOn ? self::values($basedOn) : [];

		$errors = [];
		$name = $basedOn ? $basedOn['name'] : 'Baseline';
		$notes = '';
		// What this snapshot is (a setup, a tech check, a setdown after a
		// session, a baseline) and the conditions it was measured in.
		$kind = in_array($request->str('kind'), self::KINDS, true) ? $request->str('kind') : 'setup';
		$conditions = $basedOn['conditions'] ?? $template['conditions'] ?? '';
		$eventId = $basedOn['event_id'] ?? $request->str('event_id');
		$values = $base;
		if ($request->isPost()) {
			$name = mb_substr($request->str('name'), 0, 120);
			$notes = mb_substr($request->str('notes'), 0, 5000);
			$kind = in_array($request->str('kind'), self::KINDS, true) ? $request->str('kind') : 'setup';
			$conditions = mb_substr($request->str('conditions'), 0, 255);
			$eventId = $request->str('event_id');
			$values = SetupSheet::collect($sections, (array) $request->post('v', []));
			if ($name === '') {
				$errors['name'] = 'Give this setup a name.';
			}
			if ($eventId !== '' && scope()->find('events', $eventId) === null) {
				$eventId = '';
			}
			$changes = $basedOn ? SetupSheet::diff($sections, $base, $values) : [];
			if ($basedOn && !$changes && $name === $basedOn['name'] && $notes === '' && $kind === $basedOn['kind']) {
				$errors['_form'] = 'Nothing changed. Edit a value (or the name or notes) to save a new version.';
			}
			if (!$errors) {
				$id = scope()->insert('setups', [
					'asset_id' => $asset['id'],
					'template_id' => $template['id'],
					'event_id' => $eventId !== '' ? $eventId : null,
					'name' => $name,
					'kind' => $kind,
					'conditions' => $conditions !== '' ? $conditions : null,
					'values_json' => json_encode((object) $values, JSON_UNESCAPED_UNICODE),
					'notes' => $notes !== '' ? $notes : null,
					'based_on_id' => $basedOn['id'] ?? null,
					'created_by' => Auth::userId(),
				]);
				flash($basedOn ? 'Saved as a new version: ' . plural(count($changes), 'change') . '.' : 'Setup saved.');
				return redirect('/setups/' . $id);
			}
		}

		return view('setups/form', [
			'title' => $basedOn ? 'Change setup' : 'New setup',
			'nav' => 'setups',
			'asset' => $asset,
			'template' => $template,
			'templates' => Lookup::setupTemplates(),
			'sections' => $sections,
			'values' => $values,
			'base' => $base,
			'basedOn' => $basedOn,
			'name' => $name,
			'notes' => $notes,
			'kind' => $kind,
			'conditions' => $conditions,
			'eventId' => $eventId,
			'events' => Lookup::upcomingEvents(),
			'errors' => $errors,
		]);
	}

	public const KINDS = ['setup', 'tech', 'setdown', 'baseline'];
	public const KIND_LABELS = ['setup' => 'Setup', 'tech' => 'Tech check', 'setdown' => 'Setdown', 'baseline' => 'Baseline'];

	/**
	 * Values outside the series rules of the setup's event: camber more
	 * negative than allowed, ride height under the minimum. Fields are found
	 * by name ("camber", "ride height" / "RH"), front and rear by slot.
	 *
	 * @return list<string>
	 */
	public static function ruleIssues(array $setup, array $sections, array $values): array {
		if (!$setup['event_id']) {
			return [];
		}
		$rules = scope()->one(
			'SELECT sr.* FROM events e JOIN series sr ON sr.id = e.series_id WHERE e.team_id = :team_id AND e.id = :id',
			['id' => $setup['event_id']],
		);
		if (!$rules) {
			return [];
		}
		$checks = [
			['/camber/i', 'camber_front_min', 'camber_rear_min', 'below', '°'],
			['/ride\s*height|\bRH\b/i', 'rh_front_min_mm', 'rh_rear_min_mm', 'below', ' mm'],
		];
		$issues = [];
		foreach ($sections as $section) {
			foreach ($section['fields'] as $field) {
				foreach ($checks as [$pattern, $frontKey, $rearKey, , $unit]) {
					if (!preg_match($pattern, $field['label'])) {
						continue;
					}
					foreach (SetupSheet::slots($field) as $slot) {
						$v = SetupSheet::value($values, $field, $slot);
						if (!is_numeric($v)) {
							continue;
						}
						$front = $slot === '' || $slot[0] === 'F';
						$limit = $rules[$front ? $frontKey : $rearKey];
						if ($limit !== null && (float) $v < (float) $limit - 1e-9) {
							$issues[] = $field['label'] . ($slot !== '' ? ' ' . $slot : '') . ' ' . $v . $unit . ' is under the ' . $rules['short_name'] . ' limit of ' . rtrim(rtrim((string) $limit, '0'), '.') . $unit;
						}
					}
				}
			}
		}
		return $issues;
	}

	public function show(Request $request, string $id): string {
		$setup = $this->load($id);
		$sections = SetupSheet::parse($setup['definition']);
		$values = self::values($setup);
		$parent = $setup['based_on_id'] ? scope()->find('setups', $setup['based_on_id']) : null;
		$changes = $parent ? SetupSheet::diff($sections, self::values($parent), $values) : [];
		$history = scope()->all(
			'SELECT s.id, s.name, s.kind, s.created_at, s.based_on_id, s.event_id, u.name AS author FROM setups s
			 LEFT JOIN users u ON u.id = s.created_by
			 WHERE s.team_id = :team_id AND s.asset_id = :asset ORDER BY s.created_at DESC LIMIT 60',
			['asset' => $setup['asset_id']],
		);
		$sessions = scope()->all(
			'SELECT s.id, s.kind, s.name, s.starts_at, s.laps, e.name AS event_name FROM track_sessions s LEFT JOIN events e ON e.id = s.event_id
			 WHERE s.team_id = :team_id AND s.setup_id = :setup ORDER BY s.starts_at',
			['setup' => $id],
		);
		return view('setups/show', [
			'title' => $setup['name'] . ' · ' . $setup['nickname'],
			'nav' => 'setups',
			'setup' => $setup,
			'sections' => $sections,
			'values' => $values,
			'parent' => $parent,
			'parentValues' => $parent ? self::values($parent) : [],
			'changes' => $changes,
			'history' => $history,
			'sessions' => $sessions,
			'orphans' => self::orphans($sections, $values),
			'ruleIssues' => self::ruleIssues($setup, $sections, $values),
		]);
	}

	/** Compare any two setups of the same car: /setups/{id}/compare?with={other} */
	public function compare(Request $request, string $id): string {
		$a = $this->load($id);
		$b = $this->load($request->str('with'));
		if ($a['asset_id'] !== $b['asset_id']) {
			throw new HttpException(400, 'Those setups belong to different cars.');
		}
		[$older, $newer] = $a['created_at'] <= $b['created_at'] ? [$a, $b] : [$b, $a];
		$sections = SetupSheet::parse($newer['definition']);
		return view('setups/compare', [
			'title' => 'Compare setups',
			'nav' => 'setups',
			'older' => $older,
			'newer' => $newer,
			'changes' => SetupSheet::diff($sections, self::values($older), self::values($newer)),
		]);
	}

	public function print(Request $request, string $id): string {
		$setup = $this->load($id);
		$sections = SetupSheet::parse($setup['definition']);
		return View::render('setups/print', [
			'title' => $setup['name'],
			'setup' => $setup,
			'sections' => $sections,
			'values' => self::values($setup),
			'team' => team(),
		], null);
	}

	public function templates(Request $request): string {
		return view('setups/templates', [
			'title' => 'Setup sheet templates',
			'nav' => 'setups',
			'templates' => scope()->all(
				'SELECT t.*, (SELECT COUNT(*) FROM setups s WHERE s.template_id = t.id) AS used
				 FROM setup_templates t WHERE t.team_id = :team_id ORDER BY t.name'
			),
		]);
	}

	/** The latest setup of each car, for the car page. */
	public static function latestFor(string $assetId): ?array {
		return scope()->one(
			'SELECT s.*, u.name AS author FROM setups s LEFT JOIN users u ON u.id = s.created_by
			 WHERE s.team_id = :team_id AND s.asset_id = :asset ORDER BY s.created_at DESC LIMIT 1',
			['asset' => $assetId],
		);
	}

	public static function values(array $setup): array {
		$values = json_decode((string) $setup['values_json'], true);
		return is_array($values) ? $values : [];
	}

	/** Values saved under fields that are no longer on the template (a field was renamed or removed). */
	private static function orphans(array $sections, array $values): array {
		$known = [];
		foreach ($sections as $section) {
			foreach ($section['fields'] as $field) {
				$known[$field['key']] = true;
			}
		}
		return array_diff_key($values, $known);
	}

	private function load(string $id): array {
		$setup = scope()->one(
			'SELECT s.*, t.definition, t.name AS template_name, a.nickname, a.year, a.make, a.model, u.name AS author, e.name AS event_name
			 FROM setups s
			 JOIN setup_templates t ON t.id = s.template_id
			 JOIN assets a ON a.id = s.asset_id
			 LEFT JOIN users u ON u.id = s.created_by
			 LEFT JOIN events e ON e.id = s.event_id
			 WHERE s.team_id = :team_id AND s.id = :id',
			['id' => $id],
		);
		if ($setup === null) {
			throw new HttpException(404);
		}
		return $setup;
	}

	/** A car keeps its own sheet: the template its last setup used, else the team's first. */
	public function templateFor(string $assetId): string {
		$last = scope()->value(
			'SELECT template_id FROM setups WHERE team_id = :team_id AND asset_id = :asset ORDER BY created_at DESC, id DESC LIMIT 1',
			['asset' => $assetId],
		);
		return $last !== null && $last !== false ? (string) $last : $this->defaultTemplateId();
	}

	/** First template, creating the standard one if the team has none yet. */
	private function defaultTemplateId(): string {
		$id = scope()->value('SELECT id FROM setup_templates WHERE team_id = :team_id ORDER BY created_at LIMIT 1');
		if (is_string($id)) {
			return $id;
		}
		return scope()->insert('setup_templates', ['name' => 'Standard sheet', 'definition' => SetupSheet::DEFAULT_TEMPLATE]);
	}
}
