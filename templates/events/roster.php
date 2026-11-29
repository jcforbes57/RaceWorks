<div class="section-head">
	<h2>Roster</h2>
	<div class="actions">
		<?php if (can('logistics.edit')): ?><a href="<?= e(url('/assignments/new', ['event_id' => $event['id']])) ?>">+ Add person</a><?php endif; ?>
	</div>
</div>

<?php if (!$rows): ?>
	<p class="empty">Nobody on the roster yet.</p>
<?php else: ?>
	<div class="table-scroll">
	<table class="grid">
		<thead><tr><th>Position</th><th>Name</th><th>Phone</th><th class="hide-sm">Email</th><th>Pit duty</th><th class="act"></th></tr></thead>
		<tbody>
		<?php $group = null; foreach ($rows as $r): ?>
			<?php $g = $r['car'] ? ('#' . ($r['race_number'] ?: '?') . ' · ' . $r['car']) : 'Whole team'; ?>
			<?php if ($g !== $group): $group = $g; ?>
				<tr class="group"><td colspan="6"><?= e($g) ?></td></tr>
			<?php endif; ?>
			<tr>
				<td><?= e($r['position']) ?><?php if ($r['is_driver']): ?> <span class="st st-ok">Driver</span><?php endif; ?></td>
				<td><a href="<?= e(url('/people/' . $r['person_id'])) ?>"><?= e(person_name($r)) ?></a></td>
				<td class="nowrap"><?php if ($r['phone']): ?><a href="tel:<?= e(preg_replace('/[^0-9+]/', '', $r['phone'])) ?>"><?= e($r['phone']) ?></a><?php endif; ?></td>
				<td class="hide-sm"><?php if ($r['email']): ?><a href="mailto:<?= e($r['email']) ?>"><?= e($r['email']) ?></a><?php endif; ?></td>
				<td><?= $r['pit_duty'] ? e($r['pit_duty']) : '<span class="tbd">TBD</span>' ?></td>
				<td class="act"><?php if (can('logistics.edit')): ?><a href="<?= e(url('/assignments/' . $r['id'] . '/edit')) ?>">Edit</a><?php endif; ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
	</div>
<?php endif; ?>

<?php if (can('logistics.edit') && $available): ?>
	<h2>Quick add</h2>
	<form method="post" action="<?= e(url('/events/' . $event['id'] . '/roster/quick')) ?>">
		<?= csrf_field() ?>
		<div class="check-list">
			<?php foreach ($available as $p): ?>
				<label class="check"><input type="checkbox" name="people[]" value="<?= e($p['id']) ?>"> <?= e(person_name($p)) ?> <span class="muted"><?= e($p['primary_role'] ?: ($p['is_driver'] ? 'Driver' : '')) ?></span></label>
			<?php endforeach; ?>
		</div>
		<div class="form-actions"><button type="submit" class="btn">Add selected</button></div>
	</form>
<?php endif; ?>
