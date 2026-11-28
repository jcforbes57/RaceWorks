<?= partial('settings/_tabs', ['title' => $title, 'active' => 'history']) ?>
<form method="get" action="<?= e(url('/settings/history')) ?>" class="filters">
	<select name="type" data-autosubmit aria-label="Record type">
		<option value="">Everything</option>
		<?php foreach ($types as $key => $label): ?><option value="<?= e($key) ?>"<?= $type === $key ? ' selected' : '' ?>><?= e(ucfirst($label)) ?></option><?php endforeach; ?>
	</select>
	<span class="hint">Latest 300 changes. Every add, edit and delete made in RaceWorks is recorded here.</span>
</form>
<?php if (!$rows): ?>
	<p class="empty">No changes recorded.</p>
<?php else: ?>
	<div class="table-scroll">
	<table class="grid">
		<thead><tr><th>When</th><th>Who</th><th>What</th><th class="hide-sm">Detail</th></tr></thead>
		<tbody>
		<?php foreach ($rows as $a): ?>
			<?php $changes = json_decode((string) $a['changes'], true) ?: []; ?>
			<tr>
				<td class="nowrap"><?= e(fmt_dt($a['created_at'], null, 'M j, g:i A')) ?></td>
				<td><?= e($a['user_name'] ?? 'System') ?></td>
				<td><?= e(\RaceWorks\Controllers\SettingsController::describe($a)) ?></td>
				<td class="hide-sm small muted">
					<?php if ($a['action'] === 'update'): ?>
						<?php foreach (array_slice($changes, 0, 5, true) as $col => $pair): ?>
							<div><?= e(str_replace('_', ' ', (string) $col)) ?>:
								<?php if (is_array($pair) && count($pair) === 2): ?>
									<?= e(mb_strimwidth((string) ($pair[0] ?? '∅'), 0, 40, '…')) ?> → <?= e(mb_strimwidth((string) ($pair[1] ?? '∅'), 0, 40, '…')) ?>
								<?php else: ?>
									<?= e(is_scalar($pair) ? (string) $pair : '') ?>
								<?php endif; ?>
							</div>
						<?php endforeach; ?>
					<?php endif; ?>
				</td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
	</div>
<?php endif; ?>
