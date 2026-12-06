<?php
/**
 * A car's Stream page: status, mode controls, the action log and the host key.
 * public/js/stream.js fills the status and controls and keeps them current.
 */
use RaceWorks\Stream;
$edit = can('strategy.edit');
?>
<div class="page-head">
	<div>
		<div class="crumbs"><a href="<?= e(url('/assets')) ?>">Fleet</a> / <a href="<?= e(url('/assets/' . $asset['id'])) ?>"><?= e($asset['nickname']) ?></a></div>
		<h1>Stream</h1>
		<div class="meta"><?= e($stream['car'] ?? ($asset['default_number'] ? '#' . $asset['default_number'] : $asset['nickname'])) ?><?= $stream ? '<span class="sep">/</span>host ' . e($stream['host']) : '' ?></div>
	</div>
</div>

<div class="stream-page">
<?php if ($newKey): ?>
	<div class="notice notice-ok stream-key">
		<p>Host key made. Put these three lines into the stream host's <code>overlay-server/config.env</code> and restart the stream agent:</p>
		<pre class="stream-env" data-select-all>RW_STREAM_URL=<?= e($baseUrl) ?>

RW_STREAM_ASSET=<?= e($asset['id']) ?>

RW_STREAM_KEY=<?= e($newKey) ?></pre>
		<p class="small">This is shown once. Only a fingerprint of the key is stored; if it is lost, make a new one (the old one stops working at once).</p>
	</div>
<?php endif; ?>

<?php if (!$stream): ?>
	<p class="lead">No stream is set up for this car. Setting one up makes a host key for the stream host (zeus): it uses the key to ask RaceWorks what to do and to report how it is. Nothing changes on the host until you put the key into its <code>config.env</code>.</p>
	<?php if ($edit): ?>
		<p><?= post_button('/assets/' . $asset['id'] . '/stream/key', 'Set up the stream', 'btn btn-primary') ?></p>
	<?php else: ?>
		<p class="muted">Anyone who can edit the run sheet can set it up.</p>
	<?php endif; ?>
<?php else: ?>
	<div class="section-head"><h2>Status</h2></div>
	<div class="stream-panel" data-stream="<?= e(json_encode($stream)) ?>" data-poll-url="<?= e(url('/assets/' . $asset['id'] . '/stream.json')) ?>"<?= $edit ? ' data-can-edit="1"' : '' ?>></div>
	<p class="hint">The host reports every 5 seconds; a report older than <?= (int) $stream['stale_s'] ?> seconds is shown as stale. A mode asked for here is applied by the host within a few seconds. Live starts the public broadcast: it asks first, naming the car and its YouTube live URL<?= $stream['live_url'] ? ' (<code>' . e($stream['live_url']) . '</code>)' : ' (none set on the car yet)' ?>. Arm times are in <?= e($stream['zone']) ?> (<?= e($stream['zone_abbr']) ?>).</p>

	<div class="section-head"><h2>Host key</h2></div>
	<?php if ($edit && !$newKey): ?>
		<p><?= $stream['has_key'] ? 'A key is set. It cannot be shown again.' : 'No key yet.' ?> The host reads these from <code>overlay-server/config.env</code>:</p>
		<pre class="stream-env">RW_STREAM_URL=<?= e($baseUrl) ?>

RW_STREAM_ASSET=<?= e($asset['id']) ?>

RW_STREAM_KEY=<em>(the key, shown once when made)</em></pre>
		<p><?= post_button('/assets/' . $asset['id'] . '/stream/key', $stream['has_key'] ? 'New host key' : 'Make a host key', 'btn', $stream['has_key'] ? 'Make a new host key? The current one stops working at once. The host stays in whatever mode it is in (live stays live), and RaceWorks cannot control it again until the new key is in config.env on the host.' : null) ?></p>
	<?php elseif (!$edit): ?>
		<p class="muted">Anyone who can edit the run sheet can make or replace the host key.</p>
	<?php endif; ?>

	<div class="section-head"><h2>Action log</h2></div>
	<?php if (!$log): ?>
		<p class="empty">Nothing yet.</p>
	<?php else: ?>
		<div class="table-scroll"><table class="grid">
			<thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead>
			<tbody>
			<?php foreach ($log as $row): ?>
				<tr><td class="nowrap"><?= e(fmt_dt($row['created_at'], $zone, 'M j, g:i:s A T')) ?></td><td><?= e($row['user_name'] ?? 'system') ?></td><td><?= e(Stream::describeAudit($row, $zone)) ?></td></tr>
			<?php endforeach; ?>
			</tbody>
		</table></div>
		<p class="hint">The last <?= (int) Stream::AUDIT_LIMIT ?> changes. The whole team's change log is under Settings.</p>
	<?php endif; ?>
<?php endif; ?>
</div>
<?php if ($stream): ?>
<script src="<?= e(asset('js/stream-core.js')) ?>" defer></script>
<script src="<?= e(asset('js/stream.js')) ?>" defer></script>
<?php endif; ?>
