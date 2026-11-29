<?php
$edit = can('jobs.edit');
$open = array_filter($jobs, fn ($j) => $j['status'] !== 'done');
$done = array_filter($jobs, fn ($j) => $j['status'] === 'done');
$back = '/job-lists/' . $list['id'];
?>
<div class="page-head">
	<div>
		<div class="crumbs"><a href="<?= e(url('/jobs')) ?>">Jobs</a><?= $list['is_template'] ? ' / Template' : '' ?></div>
		<h1><?= e($list['title']) ?></h1>
		<div class="meta">
			<?php if ($event): ?><a href="<?= e(url('/events/' . $event['id'])) ?>"><?= e($event['name']) ?></a><span class="sep">/</span><?php endif; ?>
			<?php if ($asset): ?><a href="<?= e(url('/assets/' . $asset['id'])) ?>"><?= e($asset['nickname']) ?></a><span class="sep">/</span><?php endif; ?>
			<?= e(count($done)) ?> of <?= e(count($jobs)) ?> done
		</div>
	</div>
	<div class="actions">
		<?php if ($edit): ?>
			<?php if (!$list['is_template']): ?><?= post_button('/job-lists/' . $list['id'] . '/archive', $list['archived_at'] ? 'Restore' : 'Archive', 'btn') ?><?php endif; ?>
			<a class="btn" href="<?= e(url('/job-lists/' . $list['id'] . '/edit')) ?>">Edit list</a>
		<?php endif; ?>
	</div>
</div>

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

<?php if ($list['notes']): ?><div class="prose"><?= rich($list['notes']) ?></div><?php endif; ?>

<?php if (!$jobs): ?>
	<p class="empty">No jobs yet.</p>
<?php endif; ?>

<ul class="plain job-list">
	<?php foreach (array_merge($open, $done) as $j): ?>
		<li class="job<?= $j['status'] === 'done' ? ' is-done' : '' ?>">
			<?php if ($edit && !$list['is_template']): ?>
				<form method="post" action="<?= e(url('/jobs/' . $j['id'] . '/toggle')) ?>" class="inline-form">
					<?= csrf_field() ?><input type="hidden" name="back" value="<?= e($back) ?>">
					<button type="submit" class="tick<?= $j['status'] === 'done' ? ' on' : '' ?>" aria-label="<?= $j['status'] === 'done' ? 'Mark not done' : 'Mark done' ?>"></button>
				</form>
			<?php endif; ?>
			<span class="job-text">
				<span class="job-title"><?= e($j['title']) ?></span><?php if ($j['status'] === 'doing'): ?> <span class="st st-spare">in progress</span><?php endif; ?>
				<span class="sub">
					<?= e(implode(' · ', array_filter([
						$j['first_name'] ? person_name($j, true) : null,
						$j['due_date'] ? 'due ' . fmt_date($j['due_date'], 'M j') : null,
						$j['status'] === 'done' && $j['done_at'] ? 'done ' . fmt_dt($j['done_at'], null, 'M j g:i A') . ($j['done_by_name'] ? ' by ' . $j['done_by_name'] : '') : null,
					]))) ?>
				</span>
				<?php if ($j['details']): ?><span class="sub"><?= e_lines($j['details']) ?></span><?php endif; ?>
			</span>
			<?php if ($edit): ?><a class="small job-edit" href="<?= e(url('/jobs/' . $j['id'] . '/edit')) ?>">edit</a><?php endif; ?>
		</li>
	<?php endforeach; ?>
</ul>

<?php if ($edit): ?>
	<form method="post" action="<?= e(url('/job-lists/' . $list['id'] . '/add')) ?>" class="inline-fields quick-add">
		<?= csrf_field() ?>
		<div class="field">
			<label for="q-title">Add jobs</label>
			<textarea id="q-title" name="title" rows="2" placeholder="One job per line" required></textarea>
		</div>
		<div class="field field-who">
			<label for="q-who">For</label>
			<select id="q-who" name="assignee_person_id"><option value="">Anyone</option><?php foreach ($people as $id => $label): ?><option value="<?= e($id) ?>"><?= e($label) ?></option><?php endforeach; ?></select>
		</div>
		<div class="field tiny"><button type="submit" class="btn">Add</button></div>
	</form>
<?php endif; ?>
