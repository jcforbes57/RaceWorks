<?php
/**
 * A car's Stream page: status, mode controls, the YouTube key and watch link,
 * pull feeds, the overlay, the host key and the action log.
 * public/js/stream.js fills the status and controls and keeps them current,
 * with each feed's readers and the Copy link buttons.
 * The YouTube key is never on this page: only whether it is set, by whom, when.
 */
use RaceWorks\Live;
use RaceWorks\Stream;
$edit = can('strategy.edit');
$base = '/garage/' . $asset['id'] . '/stream';
$watchUrl = (string) ($asset['live_youtube_url'] ?? '');
$liveFeeds = array_values(array_filter($feeds, fn ($f) => $f['revoked_at'] === null));
$posLabel = fn (string $p) => ['tl' => 'Top left', 'tr' => 'Top right', 'bl' => 'Bottom left', 'br' => 'Bottom right'][$p] ?? ucfirst(str_replace('-', ' ', $p));
$look = Live::look($asset);
$hudPos = Stream::hudPos($asset);
?>
<?= page_head('Stream', [['Garage', '/garage'], [$asset['nickname'], '/garage/' . $asset['id']]], [
	'meta' => e($stream['car'] ?? ($asset['default_number'] ? '#' . $asset['default_number'] : $asset['nickname'])) . ($stream ? '<span class="sep">/</span>host ' . e($stream['host']) : ''),
]) ?>

<?php $watchForm = function () use ($edit, $base, $watchUrl): void { ?>
	<?php if ($edit): ?>
		<form method="post" action="<?= e(url($base . '/youtube')) ?>" class="inline-fields stream-form">
			<?= csrf_field() ?>
			<div class="field">
				<label for="watch_url">Watch link</label>
				<input type="url" id="watch_url" name="watch_url" maxlength="255" value="<?= e($watchUrl) ?>" placeholder="https://www.youtube.com/live/…">
			</div>
			<div class="field tiny"><button type="submit" class="btn">Save</button></div>
		</form>
		<p class="hint">Where people watch: embedded on the car's public live page and named when going live. A /channel/UC… link shows whatever the channel is streaming, so it needn't change from one stream to the next.</p>
	<?php else: ?>
		<dl class="kv"><dt>Watch link</dt><dd><?= $watchUrl !== '' ? e($watchUrl) : '<span class="muted">none</span>' ?></dd></dl>
	<?php endif; ?>
<?php }; ?>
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
		<p><?= post_button('/garage/' . $asset['id'] . '/stream/key', 'Set up the stream', 'btn btn-primary') ?></p>
	<?php else: ?>
		<p class="muted">Anyone who can edit the run sheet can set it up.</p>
	<?php endif; ?>
	<div class="section-head" id="youtube"><h2>YouTube</h2></div>
	<?php $watchForm(); ?>
<?php else: ?>
	<div class="section-head"><h2>Status</h2></div>
	<div class="stream-panel" data-stream="<?= e(json_encode($stream)) ?>" data-poll-url="<?= e(url('/garage/' . $asset['id'] . '/stream.json')) ?>"<?= $edit ? ' data-can-edit="1"' : '' ?>></div>
	<p class="hint">The host reports every 5 seconds; a report older than <?= (int) $stream['stale_s'] ?> seconds is shown as stale. A mode asked for here is applied by the host within a few seconds. Live starts the public broadcast: it asks first, naming the car and its YouTube watch link<?= $stream['live_url'] ? ' (<code>' . e($stream['live_url']) . '</code>)' : ' (none set yet: see YouTube below)' ?>. Arm times are in <?= e($stream['zone']) ?> (<?= e($stream['zone_abbr']) ?>).</p>

	<div class="section-head" id="sentinel"><h2>Sentinel</h2></div>
	<div class="sentinel-panel"<?= $edit ? ' data-can-edit="1"' : '' ?>></div>
	<p class="hint">The in-car video unit's settings, as the bridge on the stream host last read them (every 5 minutes, or on Check now), against what the bridge's config wants. RaceWorks never changes them on its own: Apply saves the wanted values, after showing what changes. Sentinel only uses saved settings once someone presses Start in it.</p>

	<div class="section-head" id="youtube"><h2>YouTube</h2></div>
	<dl class="kv">
		<dt>Stream key</dt>
		<dd><?php if (!$ytKey['set']): ?><span class="muted">Not set here: the host uses the key in its own config.env.</span>
			<?php elseif (!$ytKey['readable']): ?><span class="warn-text">Set, but it can't be read any more (the app key changed). Set it again.</span>
			<?php else: ?>Set<?= $ytKey['by'] ? ' by ' . e($ytKey['by']) : '' ?><?= $ytKey['at'] ? ', ' . e(fmt_dt($ytKey['at'], $zone, 'M j, g:i A T')) : '' ?>. It is never shown again.<?php endif; ?></dd>
	</dl>
	<?php if ($edit): ?>
		<form method="post" action="<?= e(url($base . '/youtube')) ?>" class="inline-fields stream-form" data-stream-key-form autocomplete="off">
			<?= csrf_field() ?>
			<input type="hidden" name="confirm" value="0">
			<div class="field">
				<label for="yt_key"><?= $ytKey['set'] ? 'Replace the stream key' : 'Set the stream key' ?></label>
				<input type="password" id="yt_key" name="key" maxlength="128" autocomplete="new-password" spellcheck="false" placeholder="YouTube Studio → Go live → Stream key" required>
			</div>
			<div class="field tiny"><button type="submit" class="btn"><?= $ytKey['set'] ? 'Replace' : 'Set' ?></button></div>
		</form>
		<p class="hint">Write-only: it is stored encrypted, sent only to the stream host, and never shown on any page again. The host restarts its encoder with a key that differs from its own; while the broadcast is on air that is a short drop, so setting or replacing it then asks first.</p>
	<?php endif; ?>
	<?php $watchForm(); ?>

	<div class="section-head" id="feeds"><h2>Pull feeds</h2></div>
	<p class="hint">A pull feed lets someone outside the team (a broadcaster, a sponsor) read the program, overlay included, from the stream host: a secret RTMP link, at most <?= (int) Stream::FEED_MAX_READERS ?> readers at a time. Replace link makes a new one and the old one stops working; Revoke ends it for good.<?= $edit ? ' Copy link gives you the link to hand over. Only editors see who a feed is for.' : '' ?></p>
	<div class="table-scroll"><table class="grid stream-feeds">
		<thead><tr><th>Feed</th><?php if ($edit): ?><th>For</th><?php endif; ?><th>Made</th><th class="num">Readers</th><?php if ($edit): ?><th></th><?php endif; ?></tr></thead>
		<tbody<?= list_attrs('car_stream_feeds') ?>>
		<?php foreach ($feeds as $f): $revoked = $f['revoked_at'] !== null; ?>
			<tr<?= $revoked ? ' class="dim"' : '' ?><?= $revoked ? '' : row_attrs($f['id'], $f['name']) ?>>
				<td class="f-name"><?= e($f['name']) ?><?= $revoked ? ' <span class="st st-retired">revoked</span>' : '' ?></td>
				<?php if ($edit): ?><td class="f-for"><?= $f['for_whom'] !== null ? e($f['for_whom']) : '<span class="muted">–</span>' ?></td><?php endif; ?>
				<td class="small f-made"><?= e(fmt_dt($f['created_at'], $zone, 'M j, g:i A')) ?><?= $f['created_by_name'] ? ' by ' . e($f['created_by_name']) : '' ?>
					<?php if ($f['link_replaced_at'] && !$revoked): ?><span class="sub">link replaced <?= e(fmt_dt($f['link_replaced_at'], $zone, 'M j, g:i A')) ?></span><?php endif; ?>
					<?php if ($revoked): ?><span class="sub">revoked <?= e(fmt_dt($f['revoked_at'], $zone, 'M j, g:i A')) ?><?= $f['revoked_by_name'] ? ' by ' . e($f['revoked_by_name']) : '' ?></span><?php endif; ?></td>
				<?php if ($revoked): ?><td class="num f-readers"></td>
				<?php elseif (!$f['readable']): ?><td class="num f-readers needs-link" title="Its link can't be read since the app key changed, so the host has dropped it">needs a new link</td>
				<?php else: ?><td class="num f-readers" data-feed-readers="<?= e($f['id']) ?>">–</td><?php endif; ?>
				<?php if ($edit): ?><td class="act nowrap"><?php if (!$revoked): ?>
					<?php if ($f['readable']): ?><button type="button" class="btn btn-small" data-feed-copy="<?= e($base . '/feeds/' . $f['id'] . '/link') ?>">Copy link</button><?php endif; ?>
					<?= row_action($base . '/feeds/' . $f['id'] . '/replace', 'Replace link', ['swipe' => 'right', 'confirm' => 'Make a new link for "' . $f['name'] . '"? The current link stops working within seconds, cutting off anyone reading it.']) ?>
					<?= row_action($base . '/feeds/' . $f['id'] . '/revoke', 'Revoke', ['class' => 'linkish danger', 'kind' => 'danger', 'swipe' => 'left', 'confirm' => 'Revoke "' . $f['name'] . '"? Its link stops working within seconds and can never come back.']) ?>
					<input type="text" class="feed-link-out" readonly hidden aria-label="Link for <?= e($f['name']) ?>">
				<?php endif; ?></td><?php endif; ?>
			</tr>
		<?php endforeach; ?>
			<tr class="stream-legacy-feed" data-legacy-feed hidden>
				<td class="f-name">Hand-made feed</td>
				<td colspan="<?= $edit ? 2 : 1 ?>" class="small muted f-for">Made on the host (tools/program-feed.sh), not here: revoke it there.</td>
				<td class="num f-readers" data-legacy-readers>–</td><?php if ($edit): ?><td class="act"></td><?php endif; ?>
			</tr>
		</tbody>
	</table></div>
	<?php if (!$feeds): ?><p class="empty">No pull feeds made here yet.</p><?php endif; ?>
	<?php if ($edit && count($liveFeeds) < Stream::MAX_FEEDS): ?>
		<form method="post" action="<?= e(url($base . '/feeds')) ?>" class="inline-fields stream-form">
			<?= csrf_field() ?>
			<div class="field">
				<label for="feed_name">New feed: name</label>
				<input type="text" id="feed_name" name="name" maxlength="60" required placeholder="Speedvision">
			</div>
			<div class="field">
				<label for="feed_for">For (optional)</label>
				<input type="text" id="feed_for" name="for_whom" maxlength="120" placeholder="Who will read it, and how to reach them">
			</div>
			<div class="field tiny"><button type="submit" class="btn">Create</button></div>
		</form>
	<?php elseif ($edit): ?>
		<p class="muted">A car can have <?= (int) Stream::MAX_FEEDS ?> pull feeds at once. Revoke one to make another.</p>
	<?php endif; ?>

	<div class="section-head" id="overlay"><h2>Overlay</h2></div>
	<?php if ($edit): ?>
		<form method="post" action="<?= e(url($base . '/overlay')) ?>" class="inline-fields stream-form">
			<?= csrf_field() ?>
			<div class="field">
				<label for="ov_look">Look</label>
				<select id="ov_look" name="look">
					<?php foreach (Live::LOOKS as $k => $label): ?><option value="<?= e($k) ?>"<?= $look === $k ? ' selected' : '' ?>><?= e(strtoupper($k) . ': ' . $label) ?></option><?php endforeach; ?>
				</select>
			</div>
			<div class="field">
				<label for="ov_pos">Cluster position (look C)</label>
				<select id="ov_pos" name="pos">
					<option value=""<?= $hudPos === null ? ' selected' : '' ?>>Right middle (default)</option>
					<?php foreach (Live::POSITIONS as $p): ?><option value="<?= e($p) ?>"<?= $hudPos === $p ? ' selected' : '' ?>><?= e($posLabel($p)) ?></option><?php endforeach; ?>
				</select>
			</div>
			<div class="field tiny"><button type="submit" class="btn">Save</button></div>
		</form>
	<?php else: ?>
		<dl class="kv"><dt>Look</dt><dd><?= e(strtoupper($look) . ': ' . Live::LOOKS[$look]) ?></dd><dt>Cluster position</dt><dd><?= e($hudPos === null ? 'Right middle (default)' : $posLabel($hudPos)) ?></dd></dl>
	<?php endif; ?>
	<p class="hint">The same look and layout as the car's own OBS overlay page (finer layout under the car's Edit). The stream host reloads its overlay page with them; the broadcast keeps going. It has only look C so far and shows C until B is built. The driver comes from the run sheet.</p>

	<div class="section-head"><h2>Host key</h2></div>
	<?php if ($edit && !$newKey): ?>
		<p><?= $stream['has_key'] ? 'A key is set. It cannot be shown again.' : 'No key yet.' ?> The host reads these from <code>overlay-server/config.env</code>:</p>
		<pre class="stream-env">RW_STREAM_URL=<?= e($baseUrl) ?>

RW_STREAM_ASSET=<?= e($asset['id']) ?>

RW_STREAM_KEY=<em>(the key, shown once when made)</em></pre>
		<p><?= post_button('/garage/' . $asset['id'] . '/stream/key', $stream['has_key'] ? 'New host key' : 'Make a host key', 'btn', $stream['has_key'] ? 'Make a new host key? The current one stops working at once. The host stays in whatever mode it is in (live stays live), and RaceWorks cannot control it again until the new key is in config.env on the host.' : null) ?></p>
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
