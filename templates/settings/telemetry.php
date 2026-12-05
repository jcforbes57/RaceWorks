<?= partial('settings/_tabs', ['title' => $title, 'active' => 'telemetry']) ?>
<p class="lead">The <strong>RaceWorks Data Bridge</strong> runs around the clock on a server away from the track and collects two live feeds for RaceWorks. Nothing needs to run in the pit, and no run sheet has to be open.</p>
<ul>
	<li><strong>Car telemetry from Podium:</strong> each car's RaceCapture logger streams to Podium, and the bridge passes on lap times, fuel and every logger channel.</li>
	<li><strong>Official timing from Race Monitor:</strong> for each event with a Race Monitor race set, the bridge passes on the official laps, class bests and flags for our cars.</li>
</ul>

<h2>Setup</h2>
<ol>
	<li>Create a key below and put it, with the address <code data-select-all><?= e($baseUrl) ?></code>, in the bridge's config (<code>config.toml</code>; the program is still named podium-tap there) under <code>[raceworks]</code> as <code>url</code> and <code>key</code>.</li>
	<li>On each car's page, set <strong>Podium device</strong> to the streaming key typed into its logger (not a Podium event link: those change every day).</li>
	<li>On each event, set <strong>Race Monitor race</strong> to the race's link or number.</li>
	<li>Paste a <strong>Podium sign-in</strong> below, and again when the bridge's status says it's running out (every 7 days).</li>
	<li>On a run sheet, the <strong>Telemetry</strong> and <strong>Live timing</strong> lights switch filling its lap log from each feed on or off.</li>
</ol>

<?php if ($notice): ?>
	<div class="notice notice-ok">
		<p>Key <strong><?= e($notice['name']) ?></strong> created. Put it in the bridge's config under <code>[raceworks]</code> as <code>key</code>:</p>
		<p><code data-select-all><?= e($notice['key']) ?></code></p>
		<p class="small">This is shown once. Only a fingerprint of it is stored; if it's lost, revoke it and make another.</p>
	</div>
<?php endif; ?>

<h2>Keys</h2>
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
<p>The bridge reads Podium with your Podium sign-in, a cookie that lasts 7 days and that the bridge renews by itself while it runs. Paste its value here and the bridge collects it within a minute; it is stored encrypted and deleted from here once collected. A new paste replaces any earlier one that hasn't been collected.</p>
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

<h2>Data Bridge status</h2>
<p class="small">What the bridge last reported (every 30 s): the Podium sign-in, each car's stream and last lap, and each Race Monitor race it is following.</p>
<?php if (!$reports): ?>
	<p class="muted">The bridge hasn't reported yet.</p>
<?php endif; ?>
<?php
// Each state as a tone (ok / idle / warn / bad) and words; the raw state stays in the title.
$tone = [
	'ok' => ['ok', 'Signed in'], 'no_cookie' => ['bad', 'No sign-in'], 'refused' => ['bad', 'Sign-in refused'], 'error' => ['bad', 'Error'],
	'streaming' => ['ok', 'Streaming'], 'offline' => ['idle', 'Logger offline'], 'no_event' => ['idle', 'No Podium event now'],
	'live' => ['ok', 'Live'], 'waiting' => ['idle', 'No session live'],
];
$rmTone = ['refused' => ['bad', 'Refused (approved sites only)']];
$pill = function (string $state, array $map) use ($tone): string {
	[$t, $words] = $map[$state] ?? $tone[$state] ?? ['idle', $state !== '' ? $state : 'unknown'];
	return '<span class="tap-pill tap-' . $t . '" title="' . e($state) . '"><span class="dot"></span>' . e($words) . '</span>';
};
$flagTone = fn (string $f) => match (strtolower($f)) {
	'green' => 'flag-g', 'yellow', 'caution', 'fcy', 'code 35', 'code35' => 'flag-y', 'red' => 'flag-r',
	'black' => 'flag-b', 'white' => 'flag-w', 'finish', 'checkered', 'chequered' => 'flag-c', default => 'flag-x',
};
?>
<?php foreach ($reports as $r):
	$rep = $r['report'];
	$podium = $rep['podium'] ?? [];
	$state = (string) ($r['podium_state'] ?? '');
	$left = $r['cookie_expires_at'] ? strtotime($r['cookie_expires_at'] . ' UTC') - time() : null;
	$signinBad = $state === 'refused' || $state === 'no_cookie' || ($left !== null && $left < 0);
	$signinWarn = !$signinBad && $left !== null && $left < 2 * 86400;
	$since = $r['reported_at'] ? time() - (int) strtotime($r['reported_at'] . ' UTC') : null;
	$stale = $since === null || $since > 120;
	$cars = $rep['cars'] ?? [];
	$races = $rep['race_monitor'] ?? [];
	$bad = $stale || $signinBad || $state === 'error'
		|| array_filter($races, fn ($m) => in_array($m['state'] ?? '', ['refused', 'error'], true))
		|| array_filter($cars, fn ($c) => ($c['state'] ?? '') === 'error');
	$warn = !$bad && ($signinWarn || array_filter($cars, fn ($c) => !empty($c['alarm'])));
	[$overall, $overallWords] = $stale ? ['bad', 'Not reporting'] : ($bad ? ['bad', 'Needs attention'] : ($warn ? ['warn', 'Check below'] : ['ok', 'All good']));
?>
	<section class="tap-card tap-card-<?= $overall ?>">
		<header class="tap-head">
			<span class="tap-pill tap-<?= $overall ?>"><span class="dot"></span><?= e($overallWords) ?></span>
			<span>Data Bridge <code><?= e(mb_substr((string) $r['bridge_id'], 0, 8)) ?></code></span>
			<span class="small muted">reported <?= e($ago($r['reported_at'])) ?> · version <?= e((string) ($r['version'] ?? '?')) ?></span>
		</header>
		<?php if ($stale): ?><p class="tap-note tap-bad-text">No report for over 2 minutes: the bridge may be stopped or can't reach RaceWorks. The rows below are its last report.</p><?php endif; ?>
		<div class="tap-rows">
			<div class="tap-row">
				<div class="tap-what">Podium</div>
				<div><?= $pill($state, []) ?></div>
				<div class="tap-detail">
					<?php if ($r['cookie_expires_at']): ?>
						<span class="<?= $signinBad ? 'tap-bad-text' : ($signinWarn ? 'tap-warn-text' : '') ?>">sign-in expires <?= e(fmt_dt($r['cookie_expires_at'], null, 'M j, g:i A')) ?><?= $left !== null && $left < 0 ? ' (expired: paste a new one above)' : ($left < 2 * 86400 ? ' (' . max(1, (int) floor($left / 3600)) . ' h left: paste a new one above)' : '') ?></span>
					<?php elseif ($state === 'no_cookie'): ?>
						<span class="tap-bad-text">no sign-in: paste one above</span>
					<?php endif; ?>
					<?php if (!empty($podium['error'])): ?><div class="tap-bad-text small"><?= e((string) $podium['error']) ?></div><?php endif; ?>
				</div>
			</div>
			<?php foreach ($cars as $c): ?>
				<div class="tap-row">
					<div class="tap-what">Car <?= e((string) ($c['number'] ?? '')) ?></div>
					<div><?= $pill((string) ($c['state'] ?? ''), []) ?></div>
					<div class="tap-detail">
						<span><?= e((string) ($c['event_name'] ?? 'no event')) ?></span>
						<span class="small muted"><?= ($t = $msTime($c['last_lap_utc'] ?? null)) !== '' ? 'last lap ' . e($t) : 'no lap yet' ?><?= !empty($c['lap_channel']) ? ' · laps from ' . e((string) $c['lap_channel']) : '' ?></span>
						<?php if (!empty($c['alarm'])): ?><div class="tap-warn-text">⚠ <?= e((string) $c['alarm']) ?></div><?php endif; ?>
					</div>
				</div>
			<?php endforeach; ?>
			<?php foreach ($races as $m): $flag = (string) ($m['flag'] ?? ''); ?>
				<div class="tap-row">
					<div class="tap-what">Race Monitor <?= e((string) ($m['race'] ?? '')) ?></div>
					<div><?= $pill((string) ($m['state'] ?? ''), $rmTone) ?></div>
					<div class="tap-detail">
						<?php if (($m['session_name'] ?? '') !== ''): ?><span><?= e((string) $m['session_name']) ?></span><?php endif; ?>
						<?php if ($flag !== ''): ?><span class="tap-flag <?= $flagTone($flag) ?>"><?= e($flag) ?></span><?php endif; ?>
						<?php if (($t = $msTime($m['last_line_utc'] ?? null)) !== ''): ?><span class="small muted">last data <?= e($t) ?></span><?php endif; ?>
					</div>
				</div>
			<?php endforeach; ?>
		</div>
	</section>
<?php endforeach; ?>
