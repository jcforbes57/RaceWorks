<?= partial('settings/_tabs', ['title' => $title, 'active' => 'telemetry']) ?>
<p class="lead">Live car telemetry comes from Podium through the podium-tap program on a pit laptop. Give it the address below and a key from this page. Then set each car's Podium device on the car's page, and click the <strong>Telemetry</strong> light on the run sheet to switch it on.</p>

<?php if ($notice): ?>
	<div class="notice notice-ok">
		<p>Key <strong><?= e($notice['name']) ?></strong> created. Put it in podium-tap's config as <code>key</code>:</p>
		<p><code data-select-all><?= e($notice['key']) ?></code></p>
		<p class="small">This is shown once. Only a fingerprint of it is stored; if it's lost, revoke it and make another.</p>
	</div>
<?php endif; ?>

<p>Send to <code data-select-all><?= e($ingestUrl) ?></code></p>

<?php if ($keys): ?>
<div class="table-scroll">
<table class="grid">
	<thead><tr><th>Name</th><th>Created</th><th>Last used</th><th class="act"></th></tr></thead>
	<tbody>
	<?php foreach ($keys as $k): ?>
		<tr<?= $k['revoked_at'] ? ' class="muted"' : '' ?>>
			<td><?= e($k['name']) ?></td>
			<td class="nowrap small"><?= e(fmt_dt($k['created_at'], null, 'M j, Y')) ?></td>
			<td class="nowrap small"><?= e($k['last_used_at'] ? fmt_dt($k['last_used_at'], null, 'M j, g:i A') : 'Never') ?></td>
			<td class="act">
				<?php if ($k['revoked_at']): ?>
					<span class="small">Revoked <?= e(fmt_dt($k['revoked_at'], null, 'M j')) ?></span>
				<?php else: ?>
					<?= post_button('/settings/telemetry/' . $k['id'] . '/revoke', 'Revoke', 'linkish danger', 'Revoke ' . $k['name'] . '? Anything sending with it stops being accepted.') ?>
				<?php endif; ?>
			</td>
		</tr>
	<?php endforeach; ?>
	</tbody>
</table>
</div>
<?php else: ?>
	<p class="muted">No keys yet.</p>
<?php endif; ?>

<h2>New key</h2>
<form method="post" action="<?= e(url('/settings/telemetry')) ?>" class="inline-fields">
	<?= csrf_field() ?>
	<input name="name" maxlength="80" required placeholder="Pit laptop" aria-label="Key name">
	<button type="submit" class="btn btn-primary">Create key</button>
</form>
