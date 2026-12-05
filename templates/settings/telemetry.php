<?= partial('settings/_tabs', ['title' => $title, 'active' => 'telemetry']) ?>
<p class="lead">Live car telemetry comes from Podium through <strong>podium-tap</strong>, a program running around the clock on a server away from the track; nothing needs to run in the pit. It also follows each event's Race Monitor race. Give it the address below and a key from this page. Then set each car's Podium device on the car's page, and click the <strong>Telemetry</strong> light on the run sheet to switch it on.</p>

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
	<input name="name" maxlength="80" required placeholder="Telemetry server" aria-label="Key name">
	<button type="submit" class="btn btn-primary">Create key</button>
</form>

<h2>Podium sign-in</h2>
<?php
// The bridge's reports as the panel shows them: ms epoch → local time, and how stale.
$ago = function (?string $utc): string {
	$s = $utc ? max(0, time() - (int) strtotime($utc . ' UTC')) : null;
	return $s === null ? 'never' : ($s < 90 ? $s . ' s ago' : ($s < 5400 ? round($s / 60) . ' min ago' : round($s / 3600) . ' h ago'));
};
$msTime = fn ($ms) => is_numeric($ms) && $ms > 0 ? fmt_dt(gmdate('Y-m-d H:i:s', intdiv((int) $ms, 1000)), null, 'M j, g:i:s A') : '';
?>
<p>Podium signs in with a cookie that lasts 7 days. Paste its value here and the bridge collects it on its next check; it is stored encrypted and deleted from here once the bridge has it. A new paste replaces any earlier one that hasn't been collected.</p>
<form method="post" action="<?= e(url('/settings/telemetry/cookie')) ?>" class="inline-fields">
	<?= csrf_field() ?>
	<input name="cookie" maxlength="4000" required autocomplete="off" spellcheck="false" placeholder="podium_refresh_token value" aria-label="podium_refresh_token value">
	<button type="submit" class="btn btn-primary">Save sign-in</button>
</form>
<?php if ($cookiePastedAt): ?><p class="small">A sign-in pasted <?= e(fmt_dt($cookiePastedAt, null, 'M j, g:i A')) ?> is waiting for a bridge to collect it.</p><?php endif; ?>
<details>
	<summary class="small">How to get the value</summary>
	<ol class="small">
		<li>In a browser signed in to <code>app.podium.live</code>, open DevTools and go to the Network tab.</li>
		<li>Filter for <code>graphql</code> and click any request.</li>
		<li>Under Request Headers, find <code>cookie</code> and copy what follows <code>podium_refresh_token=</code> (up to the next <code>;</code>).</li>
	</ol>
	<p class="small">The Application → Cookies list often doesn't show it, because the cookie belongs to <code>api.podium.live</code>.</p>
</details>

<h2>Bridge status</h2>
<?php if (!$reports): ?>
	<p class="muted">No bridge has reported yet.</p>
<?php endif; ?>
<?php foreach ($reports as $r):
	$rep = $r['report'];
	$podium = $rep['podium'] ?? [];
	$state = (string) ($r['podium_state'] ?? '');
	$left = $r['cookie_expires_at'] ? strtotime($r['cookie_expires_at'] . ' UTC') - time() : null;
	$warn = $state === 'refused' || $state === 'no_cookie' || ($left !== null && $left < 2 * 86400);
?>
	<div class="table-scroll">
	<table class="grid">
		<thead><tr><th colspan="5">Bridge <code><?= e(mb_substr((string) $r['bridge_id'], 0, 8)) ?></code> · reported <?= e($ago($r['reported_at'])) ?> · version <?= e((string) ($r['version'] ?? '?')) ?></th></tr></thead>
		<tbody>
		<tr<?= $warn ? ' class="warn"' : '' ?>>
			<td>Podium</td>
			<td colspan="4"><?= e($state ?: 'unknown') ?><?= !empty($podium['error']) ? ' (' . e((string) $podium['error']) . ')' : '' ?>
				<?php if ($r['cookie_expires_at']): ?>· sign-in expires <?= e(fmt_dt($r['cookie_expires_at'], null, 'M j, g:i A')) ?><?= $left !== null && $left < 0 ? ' (expired)' : ($left < 2 * 86400 ? ' (' . max(1, (int) floor($left / 3600)) . ' h left: paste a new one)' : '') ?>
				<?php elseif ($state === 'no_cookie'): ?>· no sign-in: paste one above<?php endif; ?></td>
		</tr>
		<?php foreach (($rep['cars'] ?? []) as $c): ?>
			<tr<?= !empty($c['alarm']) ? ' class="warn"' : '' ?>>
				<td>Car <?= e((string) ($c['number'] ?? '')) ?></td>
				<td><?= e((string) ($c['state'] ?? '')) ?></td>
				<td><?= e((string) ($c['event_name'] ?? 'no event')) ?></td>
				<td class="small"><?= ($t = $msTime($c['last_lap_utc'] ?? null)) !== '' ? 'last lap ' . e($t) : 'no lap yet' ?></td>
				<td class="small"><?= e((string) ($c['alarm'] ?? '')) ?></td>
			</tr>
		<?php endforeach; ?>
		<?php foreach (($rep['race_monitor'] ?? []) as $m): ?>
			<tr<?= in_array($m['state'] ?? '', ['refused', 'error'], true) ? ' class="warn"' : '' ?>>
				<td>Race Monitor <?= e((string) ($m['race'] ?? '')) ?></td>
				<td><?= e((string) ($m['state'] ?? '')) ?></td>
				<td><?= e((string) ($m['session_name'] ?? '')) ?></td>
				<td class="small"><?= ($t = $msTime($m['last_line_utc'] ?? null)) !== '' ? 'last data ' . e($t) : '' ?></td>
				<td class="small"><?= e((string) ($m['flag'] ?? '')) ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
	</div>
<?php endforeach; ?>
