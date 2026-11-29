<div class="page-head">
	<div>
		<div class="crumbs"><a href="<?= e(url('/jobs')) ?>">Jobs</a></div>
		<h1>Checklists</h1>
		<div class="meta">Every check records who did it and when</div>
	</div>
	<div class="actions">
		<?php if (can('jobs.edit')): ?><a class="btn" href="<?= e(url('/checklist-templates/new')) ?>">New template</a><?php endif; ?>
	</div>
</div>

<?php if (can('jobs.edit') && $templates): ?>
	<form method="post" action="<?= e(url('/checklists')) ?>" class="inline-fields start-checklist">
		<?= csrf_field() ?>
		<div class="field">
			<label for="template_id">Checklist</label>
			<select id="template_id" name="template_id">
				<?php foreach ($templates as $t): ?><option value="<?= e($t['id']) ?>"><?= e($t['title']) ?></option><?php endforeach; ?>
			</select>
		</div>
		<div class="field">
			<label for="plan_id">For the session (run sheet)</label>
			<select id="plan_id" name="plan_id">
				<option value="">— no run sheet —</option>
				<?php foreach ($plans as $id => $label): ?><option value="<?= e($id) ?>"<?= $planId === $id ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?>
			</select>
		</div>
		<div class="field tiny"><button type="submit" class="btn btn-primary">Start</button></div>
	</form>
	<p class="hint">Pick the run sheet of the session you're getting the car ready for: linked items (fuel in, tires and pressures for the next session) fill it in, and pump-out goes to the session before it.</p>
<?php endif; ?>

<h2>Open checklists</h2>
<?php if (!$lists): ?>
	<p class="empty">None yet.</p>
<?php else: ?>
	<table class="grid">
		<thead><tr><th>Checklist</th><th>Event</th><th>Car</th><th class="num">Done</th><th class="act"></th></tr></thead>
		<tbody>
		<?php foreach ($lists as $l): ?>
			<tr>
				<td><a href="<?= e(url('/checklists/' . $l['id'])) ?>"><?= e($l['title']) ?></a><span class="sub"><?= e(fmt_dt($l['created_at'], null, 'D M j g:i A')) ?></span></td>
				<td><?= e($l['event_name']) ?></td>
				<td><?= e($l['nickname']) ?></td>
				<td class="num nowrap"><?= e($l['done']) ?> / <?= e($l['items']) ?><?php if ($l['not_ok']): ?> <span class="st st-bad"><?= e($l['not_ok']) ?> not OK</span><?php endif; ?></td>
				<td class="act"><?php if (can('jobs.edit')): ?><?= post_button('/checklists/' . $l['id'] . '/archive', 'Archive', 'linkish') ?><?php endif; ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
<?php endif; ?>

<h2>Templates</h2>
<table class="grid">
	<tbody>
	<?php foreach ($templates as $t): ?>
		<tr>
			<td><?= e($t['title']) ?><span class="sub"><?= e(plural(count(\RaceWorks\Checklist::parse((string) $t['definition'])), 'item')) ?></span></td>
			<td class="act"><?php if (can('jobs.edit')): ?><a href="<?= e(url('/checklist-templates/' . $t['id'] . '/edit')) ?>">Edit</a><?php endif; ?></td>
		</tr>
	<?php endforeach; ?>
	</tbody>
</table>
