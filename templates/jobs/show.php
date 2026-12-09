<?php
$edit = can('jobs.edit');
// Progress counts work items: jobs without sub-jobs, and sub-jobs.
$work = array_filter($jobs, fn ($j) => empty($children[$j['id']]));
$done = array_filter($work, fn ($j) => $j['status'] === 'done');
$back = '/job-lists/' . $list['id'];
$canTick = $edit && !$list['is_template'];
// One job row: drag handle (open top-level jobs and sub-jobs), tick, text, edit.
$row = function (array $j, bool $sub) use ($edit, $canTick, $back, $children, &$row): string {
	$subs = $children[$j['id']] ?? [];
	$draggable = $edit && ($sub || $j['status'] !== 'done');
	ob_start(); ?>
	<li class="job-node<?= $subs ? ' has-subs' : '' ?>"<?= row_attrs($j['id'], $j['title'], $canTick ? [$j['status'] === 'done' ? 'undone' : 'done', 'delete'] : ($edit ? ['delete'] : []), $edit ? '/jobs/' . $j['id'] . '/edit' : '') ?><?= $draggable ? ' data-drag' : '' ?>>
		<div class="job<?= $j['status'] === 'done' ? ' is-done' : '' ?>">
			<?php if ($draggable): ?><span class="drag-handle" title="Drag to reorder" aria-hidden="true">⠿</span><?php elseif ($edit): ?><span class="drag-handle off" aria-hidden="true"></span><?php endif; ?>
			<?php if ($canTick): ?><?= job_tick($j, $back, (bool) $subs) ?><?php endif; ?>
			<span class="job-text">
				<span class="job-title"><?= e($j['title']) ?></span><?php if ($subs): ?> <span class="muted small"><?= count(array_filter($subs, fn ($x) => $x['status'] === 'done')) ?>/<?= count($subs) ?></span><?php endif; ?><?php if ($j['status'] === 'doing'): ?> <span class="st st-spare">in progress</span><?php endif; ?>
				<span class="sub">
					<?= e(implode(' · ', array_filter([
						$j['first_name'] ? person_name($j, true) : null,
						$j['due_date'] ? 'due ' . fmt_date($j['due_date'], 'M j') : null,
						$j['status'] === 'done' && $j['done_at'] ? 'done ' . fmt_dt($j['done_at'], null, 'M j g:i A') . ($j['done_by_name'] ? ' by ' . $j['done_by_name'] : '') : null,
					]))) ?>
				</span>
				<?php if ($j['details']): ?><span class="sub"><?= e_lines($j['details']) ?></span><?php endif; ?>
			</span>
			<?php if ($edit): ?><a class="small job-edit" href="<?= e(url('/jobs/' . $j['id'] . '/edit')) ?>"><?= $sub ? 'edit' : 'edit · sub-jobs' ?></a>
				<?= row_action('/jobs/' . $j['id'] . '/delete', 'Delete', ['class' => 'linkish danger swipe-only', 'kind' => 'danger', 'confirm' => 'Delete "' . $j['title'] . '"' . ($subs ? ' and its sub-jobs' : '') . '?', 'swipe' => 'left']) ?><?php endif; ?>
		</div>
		<?php if ($subs): ?>
			<ul class="plain job-subs" data-sortable data-parent="<?= e($j['id']) ?>">
				<?php foreach ($subs as $c) { echo $row($c, true); } ?>
			</ul>
		<?php endif; ?>
	</li>
	<?php return (string) ob_get_clean();
};
?>
<?php ob_start(); ?>
	<?php if ($event): ?><a href="<?= e(url('/events/' . $event['id'])) ?>"><?= e($event['name']) ?></a><span class="sep">/</span><?php endif; ?>
	<?php if ($asset): ?><a href="<?= e(url('/garage/' . $asset['id'])) ?>"><?= e($asset['nickname']) ?></a><span class="sep">/</span><?php endif; ?>
	<?= e(count($done)) ?> of <?= e(count($work)) ?> done
<?php $meta = ob_get_clean(); ?>
<?php ob_start(); ?>
	<?php if ($edit): ?>
		<?php if (!$list['is_template']): ?><?= post_button('/job-lists/' . $list['id'] . '/archive', $list['archived_at'] ? 'Restore' : 'Archive', 'btn') ?><?php endif; ?>
		<a class="btn" href="<?= e(url('/job-lists/' . $list['id'] . '/edit')) ?>">Edit list</a>
	<?php endif; ?>
<?php $actions = ob_get_clean(); ?>
<?= page_head($list['title'], [['Jobs', '/jobs']], [
	'after_title' => $list['is_template'] ? ' <span class="mode-tag">template</span>' : '',
	'meta' => $meta,
	'actions' => $actions,
]) ?>

<?php if ($list['is_template'] && $edit): ?>
	<form method="post" action="<?= e(url('/job-lists/' . $list['id'] . '/copy')) ?>" class="inline-fields use-template">
		<?= csrf_field() ?>
		<div class="field">
			<label for="t-event">Use for event</label>
			<select id="t-event" name="event_id"><option value="">—</option><?php foreach ($events as $id => $label): ?><option value="<?= e($id) ?>"><?= e($label) ?></option><?php endforeach; ?></select>
		</div>
		<div class="field">
			<label for="t-car">Car</label>
			<select id="t-car" name="asset_id"><option value="">—</option><?php foreach ($cars as $id => $label): ?><option value="<?= e($id) ?>"><?= e($label) ?></option><?php endforeach; ?></select>
		</div>
		<div class="field tiny"><button type="submit" class="btn btn-primary">Use template</button></div>
	</form>
<?php endif; ?>

<?php if (!$list['is_template'] && $edit && $jobs): ?>
	<details class="save-template">
		<summary>Save as template</summary>
		<form method="post" action="<?= e(url('/job-lists/' . $list['id'] . '/template')) ?>" class="inline-fields">
			<?= csrf_field() ?>
			<div class="field">
				<label for="tpl-title">Template name</label>
				<input id="tpl-title" name="title" maxlength="160" required value="<?= e(\RaceWorks\Controllers\JobsController::templateName($list)) ?>">
				<div class="help">Same jobs and sub-jobs, all to do, not tied to an event or car. This list stays as it is.</div>
			</div>
			<div class="field tiny"><button type="submit" class="btn btn-primary">Save template</button></div>
		</form>
	</details>
<?php endif; ?>

<?php if ($list['notes']): ?><div class="prose"><?= rich($list['notes']) ?></div><?php endif; ?>

<?php if (!$jobs): ?>
	<p class="empty">No jobs yet.</p>
<?php endif; ?>

<?php if ($edit && $canNest): ?>
	<p class="hint">Lines starting with "-" can become sub-jobs of the line above them.
		<?= post_button('/job-lists/' . $list['id'] . '/nest', 'Make "-" lines sub-jobs', 'linkish') ?></p>
<?php endif; ?>

<ul class="plain job-list" data-sortable data-parent=""<?= list_attrs('jobs', $canTick ? ['done', 'undone', 'delete'] : ($edit ? ['delete'] : []), $back, $edit ? '/job-lists/' . $list['id'] . '/order' : '') ?>>
	<?php foreach ($top as $j) { echo $row($j, false); } ?>
</ul>

<?php if ($edit): ?>
	<?= partial('jobs/_quick_add', ['listId' => $list['id'], 'id' => 'q-title', 'label' => 'Add jobs', 'placeholder' => 'One job per line', 'people' => $people]) ?>
<?php endif; ?>
