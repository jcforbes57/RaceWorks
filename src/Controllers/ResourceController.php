<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Form;
use RaceWorks\Core\HttpException;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\BulkUndo;
use RaceWorks\Resources;

/**
 * Add / edit / delete for every resource defined in src/Resources.php.
 *
 * The flow for a form, which every hand-written form in the app follows too:
 *   GET  → load the row (or defaults), convert for display, render the form
 *   POST → Form::parse() validates and converts; on errors, re-render with the
 *          typed values and messages; otherwise save and redirect (303) so a
 *          browser refresh can't submit twice.
 */
final class ResourceController {
	public function create(Request $request, string $name): Response|string {
		$def = Resources::get($name);
		require_can($def['perm']);
		$parent = $this->parent($def, (string) $request->input($def['parent']['key'] ?? '_none', ''));
		self::guard($def, null, $parent);
		$fields = ($def['fields'])(null, $parent);
		$ctx = form_ctx(isset($def['zone']) ? ($def['zone'])($parent, null) : null);
		$errors = [];

		if ($request->isPost()) {
			[$data, $extra] = $this->parse($def, $fields, $request, $ctx, null, $parent, $errors);
			if (!$errors) {
				$scope = scope();
				$id = $scope->transaction(function () use ($def, $data, $extra, $parent, $scope) {
					$id = $scope->insert($def['table'], $data);
					if (isset($def['after_save'])) {
						($def['after_save'])($id, $data, null, $parent, $extra);
					}
					return $id;
				});
				flash(ucfirst($def['label']) . ' added.');
				$row = $scope->find($def['table'], $id);
				return redirect(Resources::back($def, $row, $parent));
			}
			$values = $request->allPost();
		} else {
			$defaults = isset($def['defaults']) ? ($def['defaults'])($parent, $request) : [];
			$values = Form::fromRow($fields, $defaults, $ctx);
		}

		return view('resource/form', [
			'title' => 'Add ' . $def['label'],
			'def' => $def,
			'row' => null,
			'parent' => $parent,
			'fields' => $fields,
			'values' => $values,
			'errors' => $errors,
			'ctx' => $ctx,
			'action' => '/' . Resources::path($name) . '/new',
			'cancel' => Resources::back($def, null, $parent),
		]);
	}

	public function edit(Request $request, string $name, string $id): Response|string {
		$def = Resources::get($name);
		require_can($def['perm']);
		$row = scope()->findOrFail($def['table'], $id);
		$parentKey = $def['parent']['key'] ?? null;
		$parent = $parentKey ? $this->parent($def, (string) ($row[$parentKey] ?? '')) : null;
		self::guard($def, $row, $parent);
		$fields = ($def['fields'])($row, $parent);
		$ctx = form_ctx(isset($def['zone']) ? ($def['zone'])($parent, $row) : null);
		$errors = [];

		if ($request->isPost()) {
			[$data, $extra] = $this->parse($def, $fields, $request, $ctx, $row, $parent, $errors);
			if (!$errors) {
				$scope = scope();
				$scope->transaction(function () use ($def, $id, $data, $extra, $row, $parent, $scope) {
					$scope->update($def['table'], $id, $data);
					if (isset($def['after_save'])) {
						($def['after_save'])($id, $data, $row, $parent, $extra);
					}
				});
				flash(ucfirst($def['label']) . ' saved.');
				return redirect(Resources::back($def, $scope->find($def['table'], $id), $parent));
			}
			$values = $request->allPost();
		} else {
			$values = Form::fromRow($fields, $row, $ctx);
		}

		$deleteBlocked = isset($def['delete_check']) ? ($def['delete_check'])($row) : null;
		return view('resource/form', [
			'title' => 'Edit ' . $def['label'],
			'def' => $def,
			'row' => $row,
			'parent' => $parent,
			'fields' => $fields,
			'values' => $values,
			'errors' => $errors,
			'ctx' => $ctx,
			'action' => '/' . Resources::path($name) . '/' . $id . '/edit',
			'cancel' => Resources::back($def, $row, $parent),
			'deleteAction' => '/' . Resources::path($name) . '/' . $id . '/delete',
			'deleteBlocked' => $deleteBlocked,
		]);
	}

	public function delete(Request $request, string $name, string $id): Response {
		$def = Resources::get($name);
		require_can($def['perm']);
		$row = scope()->findOrFail($def['table'], $id);
		$parentKey = $def['parent']['key'] ?? null;
		$parent = $parentKey ? $this->parent($def, (string) ($row[$parentKey] ?? '')) : null;
		[$blocked, $to] = self::deleteRow($def, $row, $parent);
		if ($blocked !== null) {
			flash($blocked, 'error');
			return redirect('/' . Resources::path($name) . '/' . $id . '/edit');
		}
		flash(ucfirst($def['label']) . ' deleted.');
		return redirect($to);
	}

	/**
	 * Delete one row the way the form's Delete does: its check first, then
	 * whatever follows a delete. Returns [why it can't be deleted or null,
	 * the page to go to after].
	 */
	private static function deleteRow(array $def, array $row, ?array $parent): array {
		self::guard($def, $row, $parent);
		$blocked = isset($def['delete_check']) ? ($def['delete_check'])($row) : null;
		if ($blocked !== null) {
			return [$blocked, null];
		}
		scope()->delete($def['table'], $row['id']);
		return [null, isset($def['after_delete']) ? ($def['after_delete'])($row) : Resources::back($def, null, $parent)];
	}

	/**
	 * The same action on several rows (a list's select mode, or one row's
	 * swipe): POST action, ids[] and back (the page to return to). In one
	 * transaction; a row its delete check refuses is skipped and named in the
	 * flash, the rest are done. An action with 'columns' can be undone: the
	 * flash's Undo posts action=undo with the token BulkUndo kept.
	 */
	public function bulk(Request $request, string $name): Response {
		$def = Resources::get($name);
		require_can($def['perm']);
		$action = $request->str('action');
		$back = safe_next($request->str('back'), '/');
		if ($action === 'undo' && isset($def['bulk'])) {
			$r = scope()->transaction(fn ($s) => BulkUndo::apply($s, $name, $def, $request->str('token')));
			if ($r === null) {
				flash('There is nothing to undo any more.', 'warn');
			} elseif ($r[1] > 0) {
				// Counted by family: a chosen heading is one job, whatever its sub-jobs.
				flash(($r[0] > 0 ? 'Undone, except ' : 'Not undone: ') . plural($r[1], $def['label'], $def['plural'] ?? null) . ' changed since.', 'warn');
			} else {
				flash('Undone.');
			}
			return redirect($back);
		}
		$spec = $def['bulk'][$action] ?? null;
		if ($spec === null) {
			throw new HttpException(404);
		}
		$ids = array_values(array_unique(array_filter((array) $request->post('ids', []), fn ($v) => is_string($v) && $v !== '')));
		if (!$ids || count($ids) > self::BULK_MAX) {
			flash($ids ? 'Choose at most ' . self::BULK_MAX . ' at a time.' : 'Nothing was chosen.', 'warn');
			return redirect($back);
		}
		$parentKey = $def['parent']['key'] ?? null;
		[$done, $blocked, $changed] = scope()->transaction(function () use ($def, $spec, $ids, $parentKey): array {
			$undoable = isset($spec['columns']);
			$touched = $undoable ? (isset($spec['touches']) ? ($spec['touches'])(scope(), $ids) : $ids) : [];
			$before = $undoable ? BulkUndo::read(scope(), $def['table'], $spec['columns'], $touched) : [];
			$done = 0;
			$blocked = [];
			foreach ($ids as $id) {
				// Gone already (a sub-job whose job was deleted just before), or not this team's.
				$row = scope()->find($def['table'], $id);
				if ($row === null) {
					continue;
				}
				if ($spec['run'] === 'delete') {
					$parent = $parentKey ? $this->parent($def, (string) ($row[$parentKey] ?? '')) : null;
					[$why] = self::deleteRow($def, $row, $parent);
					if ($why !== null) {
						$blocked[] = $why;
						continue;
					}
				} else {
					($spec['run'])(scope(), $row);
				}
				$done++;
			}
			$changed = $undoable ? BulkUndo::changed($before, BulkUndo::read(scope(), $def['table'], $spec['columns'], $touched)) : [];
			return [$done, $blocked, $changed];
		});
		$what = fn (int $n) => plural($n, $def['label'], isset($def['plural']) ? $def['plural'] : null);
		if ($blocked) {
			flash(ucfirst($what($done)) . ' ' . $spec['done'] . '; ' . count($blocked) . ' not: ' . implode(' ', array_unique($blocked)), 'warn');
		} else {
			$undo = $changed ? ['action' => '/' . Resources::path($name) . '/bulk', 'fields' => ['action' => 'undo', 'token' => BulkUndo::save(scope(), $def['table'], $name, $action, $changed, $spec['group'] ?? null), 'back' => $back]] : null;
			flash(ucfirst($what($done)) . ' ' . $spec['done'] . '.', 'ok', $undo);
		}
		return redirect($back);
	}

	/** The most rows one bulk action takes. */
	public const BULK_MAX = 60;

	/**
	 * A resource's 'guard' (row, parent) throws when this person may not add, change or delete the row at all, even
	 * with the resource's permission: e.g. a shared track, which only a RaceWorks admin changes.
	 */
	private static function guard(array $def, ?array $row, ?array $parent): void {
		if (isset($def['guard'])) {
			($def['guard'])($row, $parent);
		}
	}

	/**
	 * Child records arrive with their parent's id (?event_id=...). Check it
	 * belongs to this team before anything else touches it.
	 */
	private function parent(array $def, string $parentId): ?array {
		if (!isset($def['parent'])) {
			return null;
		}
		if ($parentId === '' && !empty($def['parent']['optional'])) {
			return null;
		}
		$parent = scope()->find($def['parent']['table'], $parentId);
		if ($parent === null) {
			throw new HttpException(404, 'The record this belongs to was not found.');
		}
		return $parent;
	}

	/** @return array{0: array, 1: array} [columns to save, virtual field values] */
	private function parse(array $def, array $fields, Request $request, array $ctx, ?array $row, ?array $parent, array &$errors): array {
		$data = Form::parse($fields, $request->allPost(), $ctx, $errors);
		$extra = [];
		foreach ($fields as $name => $field) {
			if (!empty($field['virtual'])) {
				$extra[$name] = $data[$name] ?? null;
				unset($data[$name]);
			}
		}
		if ($row === null && isset($def['parent']) && $parent !== null) {
			$data[$def['parent']['key']] = $parent['id'];
		}
		if (isset($def['prepare'])) {
			$data = ($def['prepare'])($data, $row, $parent, $errors, $extra);
		}
		return [$data, $extra];
	}
}
