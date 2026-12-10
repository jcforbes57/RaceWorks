<?= partial('settings/_tabs', ['title' => $title, 'active' => 'telemetry']) ?>
<?php if ($notice): ?>
	<div class="notice notice-ok">
		<p>Key <strong><?= e($notice['name']) ?></strong> created. Put it in the bridge's config under <code>[raceworks]</code> as <code>key</code>:</p>
		<p><code data-select-all><?= e($notice['key']) ?></code></p>
		<p class="small">This is shown once. Only a fingerprint of it is stored; if it's lost, revoke it and make another.</p>
	</div>
<?php endif; ?>

<p class="lead">The <strong>RaceWorks Data Bridge</strong> runs around the clock on a server, so nothing runs in the pit and no run sheet has to be open.</p>
<div class="tap-flow" aria-label="Car logger to Podium, and Race Monitor, through the Data Bridge into RaceWorks">
	<div class="tap-src"><b><span class="tap-ico">◉</span>Car → Podium</b><span>laps · fuel · every channel</span></div>
	<div class="tap-src"><b><span class="tap-ico">⚑</span>Race Monitor</b><span>official laps · class bests · flags</span></div>
	<div class="tap-arrow tap-arrow-1" aria-hidden="true"></div>
	<div class="tap-hub"><b><span class="tap-ico">⇄</span>Data Bridge</b><span>server, 24/7</span></div>
	<div class="tap-arrow tap-arrow-2" aria-hidden="true"></div>
	<div class="tap-dst"><b>RaceWorks</b><span>lap log · logger data · flags</span></div>
</div>

<?php
// The bridge's reports as the panel shows them: ms epoch → local time, and how stale.
$ago = function (?string $utc): string {
	$s = $utc ? max(0, time() - (int) strtotime($utc . ' UTC')) : null;
	return $s === null ? 'never' : ($s < 90 ? $s . ' s ago' : ($s < 5400 ? round($s / 60) . ' min ago' : round($s / 3600) . ' h ago'));
};
$msTime = fn ($ms) => is_numeric($ms) && $ms > 0 ? fmt_dt(gmdate('Y-m-d H:i:s', intdiv((int) $ms, 1000)), null, 'M j, g:i:s A') : '';
?>

<h2>Status</h2>
<?php if (!$reports): ?>
	<p class="muted">The bridge hasn't reported yet. See Setup below.</p>
<?php endif; ?>
<?php
// Each state as a tone (ok / idle / warn / bad) and words; the raw state stays in the title.
$tone = [
	'ok' => ['ok', 'Signed in'], 'no_cookie' => ['bad', 'No sign-in'], 'refused' => ['bad', 'Sign-in refused'], 'error' => ['bad', 'Error'],
	'streaming' => ['ok', 'Streaming'], 'offline' => ['idle', 'Logger offline'], 'no_event' => ['idle', 'No Podium event'],
	'live' => ['ok', 'Live'], 'waiting' => ['idle', 'No session live'],
];
$rmTone = ['refused' => ['bad', 'Refused: approved sites only']];
$word = fn (string $state, array $map = []) => $map[$state] ?? $tone[$state] ?? ['idle', $state !== '' ? $state : 'unknown'];
$flagClass = fn (string $f) => match (\RaceWorks\Flags::kind($f)) {
	'green' => 'flag-g', 'yellow', 'code35', 'code60', 'debris' => 'flag-y', 'red' => 'flag-r',
	'black', 'meatball' => 'flag-b', 'white' => 'flag-w', 'checkered' => 'flag-c', default => 'flag-x',
};
$flagSvg = '<svg class="tap-flagico" viewBox="0 0 20 20" aria-hidden="true"><defs><pattern id="tapchk" width="4" height="4" patternUnits="userSpaceOnUse"><rect width="4" height="4" fill="#fff"/><rect width="2" height="2" fill="#000"/><rect x="2" y="2" width="2" height="2" fill="#000"/></pattern></defs><path d="M4 1.5v17" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path class="cloth" d="M5 2.5c3-1.4 5 1.4 8 0s3.5-.4 3.5-.4v8.4s-1 .9-3.5.4-5-1.4-8 0z"/></svg>';
?>
<?php
$names = [];
foreach ($reports as $x) {
	$h = $x['report']['host'] ?? [];
	$names[$x['bridge_id']] = trim((string) ($h['name'] ?? '')) ?: (trim((string) ($h['hostname'] ?? '')) ?: mb_substr((string) $x['bridge_id'], 0, 8));
}
$picked = $bridgeChoice['picked'];
?>
<?php if ($reports): ?>
	<?php help_begin(); ?><p>Pick which install does the work when you run more than one.</p><ul><li>Active: gets the cars, events, commands and sign-in, and supplies official timing.</li><li>Standby: reports its health only and follows nothing.</li><li>Automatic: every install works.</li><li>A picked install silent for <?= (int) (\RaceWorks\Bridge::SILENT_S / 60) ?> minutes is skipped until it reports again.</li></ul><?php help_end('bridge-choice-help'); ?>
	<?php if ($picked !== null && $bridgeChoice['bridge_id'] === null): ?>
		<p class="tap-note tap-bad-text small"><?= e($names[$picked] ?? $picked) ?> silent <?= $bridgeChoice['silent_s'] === null ? 'and has never reported' : (int) round($bridgeChoice['silent_s'] / 60) . ' min' ?>, using automatic.</p>
	<?php endif; ?>
<?php endif; ?>
<?php foreach ($reports as $r):
	$rep = $r['report'];
	$podium = $rep['podium'] ?? [];
	$state = (string) ($r['podium_state'] ?? '');
	$left = $r['cookie_expires_at'] ? strtotime($r['cookie_expires_at'] . ' UTC') - time() : null;
	$signinBad = $state === 'refused' || $state === 'no_cookie' || ($left !== null && $left < 0);
	$signinWarn = !$signinBad && $left !== null && $left < 2 * 86400;
	$since = $r['reported_at'] ? time() - (int) strtotime($r['reported_at'] . ' UTC') : null;
	$stale = $since === null || $since > \RaceWorks\Bridge::SILENT_S;
	$cars = $rep['cars'] ?? [];
	$races = $rep['race_monitor'] ?? [];
	[$pt, $pw] = $word($state);
	if ($signinWarn) { $pt = 'warn'; }
	if ($left !== null && $left < 0) { [$pt, $pw] = ['bad', 'Sign-in expired']; }
	$tones = [$pt];
	foreach ($cars as $c) { $tones[] = !empty($c['alarm']) ? 'warn' : $word((string) ($c['state'] ?? ''))[0]; }
	foreach ($races as $m) { $tones[] = $word((string) ($m['state'] ?? ''), $rmTone)[0]; }
	$overall = $stale || in_array('bad', $tones, true) ? 'bad' : (in_array('warn', $tones, true) ? 'warn' : 'ok');
	$overallWords = $stale ? 'Not reporting' : ['bad' => 'Needs attention', 'warn' => 'Check', 'ok' => 'All good'][$overall];
	$host = is_array($rep['host'] ?? null) ? $rep['host'] : [];
	$hostName = trim((string) ($host['name'] ?? '')) !== '' ? trim((string) $host['name']) : trim((string) ($host['hostname'] ?? ''));
	$lanIps = array_values(array_filter(array_map('strval', is_array($host['ips'] ?? null) ? $host['ips'] : []), fn ($ip) => $ip !== ''));
	$sentMs = is_numeric($rep['sent_utc'] ?? null) ? (float) $rep['sent_utc'] : null;
	$startedMs = is_numeric($host['started_utc'] ?? null) ? (float) $host['started_utc'] : null;
	$upS = $sentMs !== null && $startedMs !== null && $sentMs > $startedMs ? (int) (($sentMs - $startedMs) / 1000) : null;
	$detail = [];
	if ($host === []) {
		$detail[] = 'host not reported (older bridge)';
	} else {
		if (trim((string) ($host['name'] ?? '')) !== '' && trim((string) ($host['hostname'] ?? '')) !== '') { $detail[] = 'host ' . $host['hostname']; }
		if (!empty($host['os'])) { $detail[] = (string) $host['os'] . (isset($host['container']) && $host['container'] ? ' (container)' : ''); }
		elseif (!empty($host['container'])) { $detail[] = 'container'; }
	}
	$detail[] = 'v' . (string) ($r['version'] ?? '?');
	if ($upS !== null) { $detail[] = 'up ' . ($upS < 5400 ? max(1, (int) round($upS / 60)) . ' min' : ($upS < 172800 ? round($upS / 3600) . ' h' : round($upS / 86400) . ' d')); }
	if (($r['key_name'] ?? '') !== '') { $detail[] = 'key ' . $r['key_name']; }
	$detail[] = 'first seen ' . fmt_dt($r['created_at'], null, 'M j, g:i A');
	$detail[] = 'reported ' . $ago($r['reported_at']);
	$role = $bridgeChoice['bridge_id'] === null ? ($stale ? 'Silent' : 'Active') : ($bridgeChoice['bridge_id'] === $r['bridge_id'] ? 'Active' : 'Standby');
	$daysPct = $left === null ? 0 : max(0, min(100, (int) round($left / (7 * 86400) * 100)));
?>
	<section class="tap-board tap-board-<?= $overall ?>">
		<header class="tap-head">
			<span class="tap-light tap-<?= $overall ?>"></span>
			<b><?= e($overallWords) ?></b>
			<?php if ($hostName !== ''): ?>
				<span class="tap-host-name"><?= e($hostName) ?></span>
				<?php if ($lanIps): ?><span class="small"><?= e(implode(', ', $lanIps)) ?></span><?php endif; ?>
				<?php if (($r['remote_addr'] ?? '') !== ''): ?><span class="small muted">public <?= e((string) $r['remote_addr']) ?></span><?php endif; ?>
			<?php else: ?>
				<span class="small muted">Data Bridge <code><?= e(mb_substr((string) $r['bridge_id'], 0, 8)) ?></code></span>
				<?php if (($r['remote_addr'] ?? '') !== ''): ?><span class="small muted">public <?= e((string) $r['remote_addr']) ?></span><?php endif; ?>
			<?php endif; ?>
			<span class="tap-role tap-role-<?= strtolower($role) ?>"><?= e($role) ?></span>
			<?php if ($picked === $r['bridge_id']): ?><span class="small muted">picked</span>
			<?php else: ?>
				<form method="post" action="<?= e(url('/settings/telemetry/bridge')) ?>" class="tap-pick">
					<?= csrf_field() ?><input type="hidden" name="bridge_id" value="<?= e((string) $r['bridge_id']) ?>">
					<button class="btn btn-small">Use this bridge</button>
				</form>
			<?php endif; ?>
			<?php if ($picked === $r['bridge_id']): ?>
				<form method="post" action="<?= e(url('/settings/telemetry/bridge')) ?>" class="tap-pick">
					<?= csrf_field() ?><input type="hidden" name="bridge_id" value="">
					<button class="btn btn-small">Automatic</button>
				</form>
			<?php endif; ?>
		</header>
		<p class="tap-host-detail small muted">
			<?= e(implode(' · ', $detail)) ?>
		</p>
		<?php if ($stale): ?><p class="tap-note tap-bad-text small">Silent for over 2 minutes: the bridge may be stopped or can't reach RaceWorks. Tiles show its last report.</p><?php endif; ?>
		<div class="tap-tiles">
			<div class="tap-tile tap-<?= $pt ?>" title="<?= e($state) ?>">
				<div class="tap-tile-top"><span class="tap-ico">⚿</span>Podium sign-in</div>
				<div class="tap-big"><?= e($pw) ?></div>
				<?php if ($r['cookie_expires_at']): ?>
					<div class="tap-bar" title="<?= $daysPct ?>% of 7 days left"><span style="width: <?= $daysPct ?>%"></span></div>
					<div class="tap-sub">expires <?= e(fmt_dt($r['cookie_expires_at'], null, 'M j, g:i A')) ?><?= $left !== null && $left >= 0 && $left < 2 * 86400 ? ' · ' . max(1, (int) floor($left / 3600)) . ' h left' : '' ?></div>
				<?php endif; ?>
				<?php if ($signinBad || $signinWarn): ?><div class="tap-act">Paste a new one below</div><?php endif; ?>
				<?php if (!empty($podium['error'])): ?><div class="tap-sub tap-bad-text"><?= e((string) $podium['error']) ?></div><?php endif; ?>
			</div>
			<?php foreach ($cars as $c): [$ct, $cw] = $word((string) ($c['state'] ?? '')); if (!empty($c['alarm'])) { $ct = 'warn'; } ?>
				<div class="tap-tile tap-<?= $ct ?>" title="<?= e((string) ($c['state'] ?? '')) ?>">
					<div class="tap-tile-top"><span class="tap-ico">◉</span>Car <?= e((string) ($c['number'] ?? '')) ?></div>
					<div class="tap-big"><?= e($cw) ?></div>
					<div class="tap-sub"><?= e((string) ($c['event_name'] ?? 'no event')) ?></div>
					<div class="tap-sub"><?= ($t = $msTime($c['last_lap_utc'] ?? null)) !== '' ? 'last lap ' . e($t) : 'no lap yet' ?><?= !empty($c['lap_channel']) ? ' · ' . e((string) $c['lap_channel']) : '' ?></div>
					<?php if (!empty($c['alarm'])): ?><div class="tap-act">⚠ <?= e((string) $c['alarm']) ?></div><?php endif; ?>
				</div>
			<?php endforeach; ?>
			<?php foreach ($races as $m): [$mt, $mw] = $word((string) ($m['state'] ?? ''), $rmTone); $flag = (string) ($m['flag'] ?? ''); ?>
				<div class="tap-tile tap-<?= $mt ?>" title="<?= e((string) ($m['state'] ?? '')) ?>">
					<div class="tap-tile-top"><span class="tap-ico">⚑</span>Race Monitor <?= e((string) ($m['race'] ?? '')) ?></div>
					<div class="tap-big"><?= e($mw) ?><?php if ($flag !== ''): ?><span class="tap-flag <?= $flagClass($flag) ?>" title="<?= e($flag) ?> flag"><?= $flagSvg ?><?= e($flag) ?></span><?php endif; ?></div>
					<?php if (($m['session_name'] ?? '') !== ''): ?><div class="tap-sub"><?= e((string) $m['session_name']) ?></div><?php endif; ?>
					<?php if (($t = $msTime($m['last_line_utc'] ?? null)) !== ''): ?><div class="tap-sub">last data <?= e($t) ?></div><?php endif; ?>
				</div>
			<?php endforeach; ?>
		</div>
	</section>
<?php endforeach; ?>

<script src="<?= e(asset('js/rw-help.js')) ?>" defer></script>
<details class="tap-setup"<?= $reports ? '' : ' open' ?>>
	<summary><h2>Setup</h2></summary>
	<ol>
		<li>Create a key below. Put it and <code data-select-all><?= e($baseUrl) ?></code> in the bridge's <code>config.toml</code> under <code>[raceworks]</code> as <code>key</code> and <code>url</code> (the program is still named podium-tap there).</li>
		<li>Each car's page: <strong>Podium device</strong> = the streaming key typed into its logger, not a Podium event link (those change daily).</li>
		<li>Each event: <strong>Race Monitor race</strong> = the race's link or number.</li>
		<li>Paste a <strong>Podium sign-in</strong> below; again when Status asks (every 7 days).</li>
		<li>Run sheet: the <strong>Telemetry</strong> and <strong>Live timing</strong> lights turn filling the lap log from each feed on or off.</li>
	</ol>
</details>


<h2>Podium sign-in</h2>
<p class="small">A Podium cookie that lasts 7 days; the bridge renews it while it runs. Paste one when the status above says so. It's stored encrypted and deleted once the bridge collects it (within a minute).</p>
<form method="post" action="<?= e(url('/settings/telemetry/cookie')) ?>" class="inline-fields">
	<?= csrf_field() ?>
	<input name="cookie" maxlength="4000" required autocomplete="off" spellcheck="false" placeholder="podium_refresh_token value" aria-label="podium_refresh_token value">
	<button type="submit" class="btn btn-primary">Save sign-in</button>
</form>
<?php if ($cookiePastedAt): ?><p class="small">A sign-in pasted <?= e(fmt_dt($cookiePastedAt, null, 'M j, g:i A')) ?> is waiting for the bridge to collect it.</p><?php endif; ?>
<details>
	<summary class="small">How to get the value</summary>
	<ol class="small">
		<li>In a browser signed in to <code>app.podium.live</code>, open DevTools and go to the Network tab.</li>
		<li>Filter for <code>graphql</code> and click any request.</li>
		<li>Under Request Headers, find <code>cookie</code> and copy what follows <code>podium_refresh_token=</code> (up to the next <code>;</code>).</li>
	</ol>
	<p class="small">The Application → Cookies list often doesn't show it, because the cookie belongs to <code>api.podium.live</code>.</p>
</details>

<h2>Keys</h2>
<p class="small">The bridge sends with a key from here. Name it after where it runs.</p>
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

