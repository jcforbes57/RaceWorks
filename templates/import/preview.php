<?php
$counts = array_count_values(array_column($plan, 'status'));
$statusLabel = ['new' => 'Will add', 'exists' => 'Already here — skip', 'repeat' => 'Repeated in file — skip', 'invalid' => 'No name — skip'];
$fields = array_values($map);
?>
<?= partial('settings/_tabs', ['title' => 'Import preview', 'active' => 'import']) ?>
<p class="lead"><?= e($label) ?>: <?= e($counts['new'] ?? 0) ?> to add<?= count($plan) - ($counts['new'] ?? 0) ? ', ' . e(count($plan) - ($counts['new'] ?? 0)) . ' skipped' : '' ?>. Nothing has been saved yet.</p>

<?php if ($privateSkipped): ?>
	<p class="notice notice-warn">Your role can't store private details, so allergies, dietary, TSA and loyalty columns will be left out. An owner, admin or team manager can import those.</p>
<?php endif; ?>

<h2>Columns matched</h2>
<p class="small">
	<?php foreach ($headers as $i => $h): ?>
		<span class="<?= isset($map[$i]) ? '' : 'muted' ?>"><?= e($h) ?><?= isset($map[$i]) ? ' → ' . e(str_starts_with($map[$i], 'loyalty:') ? substr($map[$i], 8) . ' (encrypted)' : str_replace('_', ' ', $map[$i])) : ' (ignored)' ?></span><?= $i < count($headers) - 1 ? ' · ' : '' ?>
	<?php endforeach; ?>
</p>

<h2>Rows</h2>
<div class="table-scroll">
<table class="grid">
	<thead><tr><th>Status</th><th>Name</th><?php foreach (array_slice($fields, 0, 6) as $f): ?><?php if (in_array($f, ['name', 'nickname', 'first_name', 'last_name'], true) || str_starts_with($f, 'loyalty:') || in_array($f, ['known_traveler', 'allergies', 'dietary'], true)) { continue; } ?><th><?= e(str_replace('_', ' ', $f)) ?></th><?php endforeach; ?></tr></thead>
	<tbody>
	<?php foreach ($plan as $p): ?>
		<tr<?= $p['status'] !== 'new' ? ' class="dim"' : '' ?>>
			<td class="nowrap"><span class="st <?= $p['status'] === 'new' ? 'st-ok' : 'st-retired' ?>"><?= e($statusLabel[$p['status']]) ?></span></td>
			<td><?= e($p['label']) ?></td>
			<?php foreach (array_slice($fields, 0, 6) as $f): ?><?php if (in_array($f, ['name', 'nickname', 'first_name', 'last_name'], true) || str_starts_with($f, 'loyalty:') || in_array($f, ['known_traveler', 'allergies', 'dietary'], true)) { continue; } ?><td><?= e(mb_strimwidth((string) ($p['values'][$f] ?? ''), 0, 40, '…')) ?></td><?php endforeach; ?>
		</tr>
	<?php endforeach; ?>
	</tbody>
</table>
</div>

<form method="post" action="<?= e(url('/import/run')) ?>">
	<?= csrf_field() ?>
	<input type="hidden" name="type" value="<?= e($type) ?>">
	<input type="hidden" name="payload" value="<?= e($payload) ?>">
	<div class="form-actions">
		<button type="submit" class="btn btn-primary"<?= empty($counts['new']) ? ' disabled' : '' ?>>Import <?= e($counts['new'] ?? 0) ?></button>
		<a class="btn" href="<?= e(url('/import', ['type' => $type])) ?>">Start over</a>
	</div>
</form>
