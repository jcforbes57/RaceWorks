<div class="page-head">
	<div>
		<h1>Setups</h1>
		<div class="meta">Every save is a new version, so the history of changes is never lost</div>
	</div>
	<div class="actions">
		<a class="btn" href="<?= e(url('/setups/templates')) ?>">Sheet templates</a>
		<?php if (can('setups.edit')): ?><a class="btn btn-primary" href="<?= e(url('/setups/new')) ?>">New setup</a><?php endif; ?>
	</div>
</div>

<h2>Current setup by car</h2>
<?php if (!$cars): ?>
	<p class="empty">Add a car to the fleet first.</p>
<?php else: ?>
	<table class="grid">
		<thead><tr><th>Car</th><th>Latest setup</th><th class="num">Versions</th><th class="act"></th></tr></thead>
		<tbody>
		<?php foreach ($cars as $c): $s = $latest[$c['id']] ?? null; ?>
			<tr>
				<td><a href="<?= e(url('/assets/' . $c['id'])) ?>"><?= e($c['nickname']) ?></a><span class="sub"><?= e(trim($c['year'] . ' ' . $c['make'] . ' ' . $c['model'])) ?></span></td>
				<td><?php if ($s): ?><a href="<?= e(url('/setups/' . $s['id'])) ?>"><?= e($s['name']) ?></a><span class="sub"><?= e(fmt_dt($s['created_at'], null, 'M j, g:i A')) ?></span><?php else: ?><span class="muted">None recorded</span><?php endif; ?></td>
				<td class="num"><?= e($counts[$c['id']] ?? 0) ?></td>
				<td class="act"><?php if (can('setups.edit')): ?>
					<?php if ($s): ?><a href="<?= e(url('/setups/new', ['based_on' => $s['id']])) ?>">Make a change</a><?php else: ?><a href="<?= e(url('/setups/new', ['asset_id' => $c['id']])) ?>">Record baseline</a><?php endif; ?>
				<?php endif; ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
<?php endif; ?>

<h2>Recent versions</h2>
<?php if (!$recent): ?>
	<p class="empty">No setups recorded yet.</p>
<?php else: ?>
	<table class="grid">
		<thead><tr><th>When</th><th>Car</th><th>Setup</th><th class="hide-sm">By</th><th class="hide-sm">Event</th></tr></thead>
		<tbody>
		<?php foreach ($recent as $s): ?>
			<tr>
				<td class="nowrap"><?= e(fmt_dt($s['created_at'], null, 'M j, g:i A')) ?></td>
				<td><?= e($s['nickname']) ?></td>
				<td><a href="<?= e(url('/setups/' . $s['id'])) ?>"><?= e($s['name']) ?></a><?= $s['based_on_id'] ? '' : ' <span class="muted small">baseline</span>' ?></td>
				<td class="hide-sm"><?= e($s['author']) ?></td>
				<td class="hide-sm"><?= e($s['event_name']) ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
<?php endif; ?>
