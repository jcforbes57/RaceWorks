<?php
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;
?>
<?php ob_start(); ?>
	<?php if (can('garage.edit') && $asset['kind'] === 'car'): ?>
		<a class="btn" href="<?= e(url('/parts/wear', ['asset_id' => $asset['id']])) ?>">Enter tread</a>
		<a class="btn" href="<?= e(url('/parts/install', ['asset_id' => $asset['id']])) ?>">Install parts</a>
	<?php endif; ?>
	<?php if (can('core.edit')): ?><a class="btn" href="<?= e(url('/garage/' . $asset['id'] . '/edit')) ?>">Edit</a><?php endif; ?>
<?php $actions = ob_get_clean(); ?>
<?= page_head($asset['nickname'], [['Garage', '/garage']], [
	'after_title' => $asset['is_active'] ? '' : ' <span class="st st-retired">inactive</span>',
	'meta' => e(trim($asset['year'] . ' ' . $asset['make'] . ' ' . $asset['model'])) . ($asset['default_number'] ? '<span class="sep">/</span>#' . e($asset['default_number']) : ''),
	'actions' => $actions,
]) ?>

<?php if ($asset['kind'] === 'car'): ?>
	<div class="figures">
		<?php
		$last = $distance['last_reading'];
		// Estimated when sessions have run since the last reading (or there are no readings).
		$estimated = $last === null || abs($distance['odometer_km'] - $last['km']) > 0.05;
		?>
		<div class="figure"><span class="val"><?= e(fmt_num(Units::kmTo($distance['odometer_km'], $odometerUnit), 1)) ?><small><?= e($odometerUnit) ?></small></span>
			<span class="lbl">Odometer<?= $last === null ? ' (from sessions: no readings yet)' : ($estimated ? ' (estimated since ' . e(date('M j', intdiv($last['at'], 1000))) . ')' : '') ?></span></div>
		<div class="figure"><span class="val"><?= e($distance['sessions']) ?></span><span class="lbl">Sessions</span></div>
		<div class="figure"><span class="val"><?= e(fmt_num($distance['laps'])) ?></span><span class="lbl">Laps</span></div>
		<div class="figure"><span class="val"><?= e($distance['last_run'] ? fmt_dt($distance['last_run'], null, 'M j') : '—') ?></span><span class="lbl">Last run</span></div>
	</div>

	<?php foreach ($types as $type): ?>
		<?php
		$positions = array_filter(explode(',', $type['positions']));
		$onCar = $mounted[$type['id']] ?? [];
		?>
		<div class="section-head">
			<h2><?= e($type['name']) ?>s on the car</h2>
			<div class="actions">
				<?php if (can('garage.edit')): ?><a href="<?= e(url('/parts/install', ['asset_id' => $asset['id'], 'type' => $type['id']])) ?>">Install / swap</a><?php endif; ?>
			</div>
		</div>
		<div class="corners">
			<?php foreach ($positions as $pos): $p = $onCar[$pos] ?? null; ?>
				<div class="corner">
					<div class="corner-pos"><span><?= e($pos) ?></span><?php if ($p && $p['set']): ?><span><?= e($p['set']['name']) ?></span><?php endif; ?></div>
					<?php if ($p): ?>
						<a class="corner-serial" href="<?= e(url('/parts/' . $p['id'])) ?>"><?= e($p['serial']) ?></a>
						<div class="corner-meta"><?= e(Units::distance($p['total_km'], $odometerUnit)) ?> · <?= e(plural($p['usage']['sessions'], 'session')) ?></div>
						<?php if ($p['wear']): ?>
							<div class="corner-meta tread"><?= partial('garage/_wear', ['part' => $p]) ?></div>
						<?php endif; ?>
						<?php if ($p['flags']): ?><div class="flag-note"><?= e(implode(' · ', $p['flags'])) ?></div><?php endif; ?>
					<?php else: ?>
						<div class="corner-empty">Nothing recorded</div>
					<?php endif; ?>
				</div>
			<?php endforeach; ?>
		</div>
	<?php endforeach; ?>
<?php endif; ?>

<?php if ($asset['kind'] === 'car'): ?>
	<div class="cols">
		<div>
			<div class="section-head">
				<h2>Current setup</h2>
				<div class="actions">
					<?php if (can('setups.edit')): ?>
						<?php if ($latestSetup): ?><a href="<?= e(url('/setups/new', ['based_on' => $latestSetup['id']])) ?>">Make a change</a><?php else: ?><a href="<?= e(url('/setups/new', ['asset_id' => $asset['id']])) ?>">Record baseline</a><?php endif; ?>
					<?php endif; ?>
				</div>
			</div>
			<?php if ($latestSetup): ?>
				<p><a href="<?= e(url('/setups/' . $latestSetup['id'])) ?>"><?= e($latestSetup['name']) ?></a> <span class="muted small"><?= e(fmt_dt($latestSetup['created_at'], null, 'M j, g:i A')) ?><?= $latestSetup['author'] ? ' · ' . e($latestSetup['author']) : '' ?></span></p>
			<?php else: ?>
				<p class="empty">No setup recorded yet.</p>
			<?php endif; ?>
		</div>
		<div>
			<div class="section-head">
				<h2>Open jobs</h2>
				<div class="actions"><?php if (can('jobs.edit')): ?><a href="<?= e(url('/job-lists/new', ['asset_id' => $asset['id']])) ?>">+ New list</a><?php endif; ?></div>
			</div>
			<?php if (!$jobLists): ?>
				<p class="empty">No open job lists for this car.</p>
			<?php else: ?>
				<ul class="plain open-items">
					<?php foreach ($jobLists as $l): ?><li><a href="<?= e(url('/job-lists/' . $l['id'])) ?>"><?= e($l['title']) ?></a> <span class="muted small"><?= e($l['done']) ?>/<?= e($l['total']) ?> done</span></li><?php endforeach; ?>
				</ul>
			<?php endif; ?>

			<?php
			// Session checklists, like the job lists above: the ones under way, then the latest finished.
			$ckWhere = fn (array $c) => implode(' · ', array_filter([$c['event_name'], $c['plan_name']]));
			?>
			<div class="section-head">
				<h2>Checklists</h2>
				<div class="actions"><a href="<?= e(url('/checklists')) ?>">All checklists</a></div>
			</div>
			<?php if (!$checklists['open'] && !$checklists['done']): ?>
				<p class="empty">No checklists for this car yet. Start one for a session from Checklists.</p>
			<?php endif; ?>
			<?php if ($checklists['open']): ?>
				<ul class="plain open-items">
					<?php foreach ($checklists['open'] as $c): ?>
						<li><a href="<?= e(url('/checklists/' . $c['id'])) ?>"><?= e($c['title']) ?></a>
							<span class="muted small"><?= e($c['done']) ?>/<?= e($c['items']) ?> done</span><?php if ($c['not_ok']): ?> <span class="st st-bad"><?= e($c['not_ok']) ?> not OK</span><?php endif; ?>
							<?php if ($ckWhere($c) !== ''): ?><span class="sub"><?= e($ckWhere($c)) ?></span><?php endif; ?></li>
					<?php endforeach; ?>
				</ul>
			<?php endif; ?>
			<?php if ($checklists['done']): ?>
				<h3 class="list-subhead">Completed</h3>
				<ul class="plain open-items">
					<?php foreach ($checklists['done'] as $c): ?>
						<li class="is-done"><a href="<?= e(url('/checklists/' . $c['id'])) ?>"><?= e($c['title']) ?></a>
							<span class="muted small">done <?= e(fmt_dt($c['finished_at'], null, 'M j')) ?></span><?php if ($c['not_ok']): ?> <span class="st st-bad"><?= e($c['not_ok']) ?> not OK</span><?php endif; ?>
							<?php if ($ckWhere($c) !== ''): ?><span class="sub"><?= e($ckWhere($c)) ?></span><?php endif; ?></li>
					<?php endforeach; ?>
				</ul>
			<?php endif; ?>
		</div>
	</div>
<?php endif; ?>

<?php if ($asset['kind'] === 'car' && can('core.edit')): ?>
	<?php
	$abs = fn (string $path) => \RaceWorks\Controllers\DocController::absoluteUrl($path);
	$liveOn = $asset['live_token'] !== null;
	?>
	<div class="section-head" id="live"><h2>Public live page</h2></div>
	<?php if ($liveOn): ?>
		<dl class="kv">
			<dt>Live page</dt><dd><code data-select-all><?= e($abs('/live/' . ($asset['live_slug'] ?: $asset['live_token']))) ?></code><?= $asset['live_slug'] ? '' : ' <span class="muted small">(set a Live page name under Edit for a short link)</span>' ?></dd>
			<dt>Overlay (OBS)</dt><dd><code data-select-all><?= e($abs('/live/' . $asset['live_token'] . '/overlay')) ?></code></dd>
			<dt>Data</dt><dd><code data-select-all><?= e($abs('/api/live/' . $asset['live_token'] . '.json')) ?></code></dd>
			<dt>Stream</dt><dd><?= $asset['live_youtube_url'] ? e($asset['live_youtube_url']) : '<span class="muted">No YouTube watch link yet (<a href="' . e(url('/garage/' . $asset['id'] . '/stream#youtube')) . '">Stream page</a>)</span>' ?></dd>
		</dl>
		<p class="hint">Anyone with these links, signed in or not, sees the car's position, laps, gaps, flags, current driver's name, speed, RPM and where it is on the track map, and the stream. Fuel, pit windows, strategy and every other channel are never shown. The overlay link is secret: <strong>New overlay link</strong> replaces it (put the new one into OBS); <strong>Turn off</strong> stops the live page, the overlay and the data at once.</p>
		<p><?= post_button('/garage/' . $asset['id'] . '/live', 'New overlay link', 'btn', 'Make a new overlay link? The current one stops working.', ['action' => 'rotate']) ?>
			<?= post_button('/garage/' . $asset['id'] . '/live', 'Turn off', 'btn', 'Turn the public link off? The live page, the overlay and the data stop at once.', ['action' => 'revoke']) ?></p>
	<?php else: ?>
		<p class="hint">Off: nothing about this car is public. Turning it on makes a link anyone can open without signing in, showing the car's timing, flags, driver's name and map position beside its YouTube live stream (never fuel or strategy).</p>
		<p><?= post_button('/garage/' . $asset['id'] . '/live', 'Make a public link', 'btn', null, ['action' => 'enable']) ?></p>
	<?php endif; ?>
<?php endif; ?>

<?php if ($asset['kind'] === 'car'): ?>
	<div class="section-head" id="stream"><h2>Stream</h2></div>
	<p><a href="<?= e(url('/garage/' . $asset['id'] . '/stream')) ?>">Stream page</a>: the stream's status and mode (hold, arm, auto, live), the YouTube key and watch link, pull feeds, the overlay, the host key and the action log.</p>
<?php endif; ?>

<div class="cols">
	<div>
		<h2>Details</h2>
		<dl class="kv">
			<dt>Type</dt><dd><?= e(ucfirst($asset['kind'])) ?></dd>
			<?php if ($asset['color']): ?><dt>Color</dt><dd><?= e($asset['color']) ?></dd><?php endif; ?>
			<?php if ($asset['vin']): ?><dt>VIN / chassis</dt><dd class="mono"><?= e($asset['vin']) ?></dd><?php endif; ?>
			<?php if ($asset['fuel_type']): ?><dt>Fuel</dt><dd><?= e($asset['fuel_type']) ?></dd><?php endif; ?>
			<dt>Owner</dt><dd><?= $people['owner_person_id'] ? '<a href="' . e(url('/people/' . $people['owner_person_id']['id'])) . '">' . e(person_name($people['owner_person_id'])) . '</a>' : e($asset['owner_text'] ?: '—') ?></dd>
			<dt>Mechanic</dt><dd><?= $people['preferred_mechanic_id'] ? e(person_name($people['preferred_mechanic_id'])) : '—' ?></dd>
			<dt>Engineer</dt><dd><?= $people['preferred_engineer_id'] ? e(person_name($people['preferred_engineer_id'])) : '—' ?></dd>
			<?php if ((float) $asset['base_km'] > 0): ?><dt>Before RaceWorks</dt><dd><?= e(Units::distance($asset['base_km'], $odometerUnit)) ?></dd><?php endif; ?>
		</dl>
		<?php if ($asset['notes']): ?><div class="prose"><?= rich($asset['notes']) ?></div><?php endif; ?>

		<h2>Events</h2>
		<?php if (!$events): ?>
			<p class="empty">Not entered in any events yet.</p>
		<?php else: ?>
			<?php
			// Fuel per distance in the team's units, e.g. L/mi: per lap ÷ lap length.
			$fu = fuel_unit();
			$du = distance_unit();
			$perDist = fn (?float $perKm) => $perKm === null ? null : (float) Units::litresTo($perKm, $fu) / (float) Units::kmTo(1, $du);
			?>
			<div class="table-scroll">
			<table class="grid car-history">
				<?php if ($history): ?><thead><tr><th>When</th><th>Event</th><th class="num">Best lap</th><th class="num" title="Measured in the final session with a fuel figure">Fuel / lap</th><th class="num" title="Fuel per lap ÷ lap length: multiply by a new track's length for a starting fuel per lap">Fuel / <?= e($du) ?></th></tr></thead><?php endif; ?>
				<tbody>
				<?php foreach ($events as $ev): $h = $history[$ev['id']] ?? null; ?>
					<tr><td class="nowrap"><?= e(fmt_date_range($ev['start_date'], $ev['end_date'])) ?></td><td><a href="<?= e(url('/events/' . $ev['id'])) ?>"><?= e($ev['name']) ?></a><span class="sub"><?= e(trim(($ev['race_number'] ? '#' . $ev['race_number'] : '') . ' ' . ($ev['class_name'] ?? ''))) ?></span></td>
					<?php if ($history): ?>
						<td class="num mono"><?= $h && $h['best_ms'] !== null ? e(Time::duration($h['best_ms'], false, 3)) : '' ?></td>
						<td class="num"><?php if ($h && $h['fuel_per_lap_l'] !== null): ?><?= e(number_format((float) Units::litresTo($h['fuel_per_lap_l'], $fu), 3)) ?> <span class="muted"><?= e($fu) ?></span><span class="sub"><?= e($h['from']) ?></span><?php endif; ?></td>
						<td class="num"><?php if ($h && $h['fuel_per_km_l'] !== null): ?><?= e(number_format($perDist($h['fuel_per_km_l']), 3)) ?> <span class="muted"><?= e($fu) ?></span><?php endif; ?></td>
					<?php endif; ?></tr>
				<?php endforeach; ?>
				</tbody>
			</table>
			</div>
		<?php endif; ?>
	</div>
	<div>
		<?php if ($asset['photo_url']): ?><img class="figure-img" src="<?= e(media_url($asset['photo_url'])) ?>" alt="<?= e($asset['nickname']) ?>"><?php endif; ?>
		<?php if ($asset['kind'] === 'car'): ?>
			<h2 id="odometer">Odometer</h2>
			<p class="hint">Readings are the truth for distance: parts' lives count everything the car does, test drives and paddock laps included. Between readings, sessions share out the distance; after the last one they add an estimate until the next reading. Also taken from run sheets (start / end), sessions and the checklist. Each reading keeps the unit it was typed in, so a dash switched between km and miles stays right; a reading that looks typed in the other unit is flagged with a fix.</p>
			<?php if (can('garage.edit')): ?>
				<form method="post" action="<?= e(url('/garage/' . $asset['id'] . '/odometer')) ?>" class="inline-fields">
					<?= csrf_field() ?>
					<div class="field tiny"><label for="odo_reading">Reading</label><input id="odo_reading" name="odometer" inputmode="decimal" required autocomplete="off"></div>
					<div class="field tiny"><label for="odo_unit">Unit</label><select id="odo_unit" name="unit"><?php foreach (['km' => 'km', 'mi' => 'miles'] as $u => $label): ?><option value="<?= e($u) ?>"<?= $u === $odometerUnit ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?></select></div>
					<div class="field"><label for="read_at">When</label><input type="datetime-local" id="read_at" name="read_at" value="<?= e(Time::inputValue(Time::nowUtc(), tz())) ?>"></div>
					<div class="field"><label for="odo_note">Note</label><input id="odo_note" name="note" maxlength="255" placeholder="After the dyno"></div>
					<div class="field tiny"><button type="submit" class="btn">Save</button></div>
				</form>
			<?php endif; ?>
			<?php if ($odometerReadings): ?>
				<table class="grid">
					<thead><tr><th>When</th><th class="num">Reading</th><th>From</th><th class="act"></th></tr></thead>
					<tbody>
					<?php foreach ($odometerReadings as $r): ?>
						<tr>
							<td class="nowrap"><?= e(fmt_dt($r['read_at'], null, 'M j, Y g:i A')) ?></td>
							<td class="num mono"><?= e(number_format((float) Units::kmTo((float) $r['odometer_km'], $odometerUnit), 1)) ?> <span class="muted"><?= e($odometerUnit) ?></span><?php if ($r['entered_unit'] && $r['entered_unit'] !== $odometerUnit): ?><span class="sub">typed <?= e(rtrim(rtrim(number_format((float) $r['entered_value'], 1, '.', ','), '0'), '.') . ' ' . $r['entered_unit']) ?></span><?php endif; ?></td>
							<td><?= e(match ($r['source']) {
								'run_sheet' => ($r['plan_name'] ?? 'Run sheet') . ' ' . ($r['which'] ?? ''),
								'session' => ($r['session_name'] ?: 'Session') . ' ' . ($r['which'] ?? ''),
								'checklist' => 'Checklist',
								default => 'Typed',
							}) ?><?php if ($r['note'] || $r['by_name']): ?><span class="sub"><?= e(trim(($r['note'] ?? '') . ($r['by_name'] ? ' · ' . $r['by_name'] : ''), ' ·')) ?></span><?php endif; ?></td>
							<td class="act"><?php if (array_key_exists($r['id'], $odometerMisfits)): ?>
								<?php $fixes = $odometerMisfits[$r['id']] !== null ? [$odometerMisfits[$r['id']]] : array_values(array_diff(['km', 'mi'], [$r['entered_unit']])); ?>
								<span class="warn-text" title="<?= e($odometerMisfits[$r['id']] !== null ? 'Out of order with the other readings; it fits if it was typed in ' . ($odometerMisfits[$r['id']] === 'mi' ? 'miles' : 'km') : 'Out of order with the other readings. If the dash was switched between km and miles, say which unit this one was typed in; if it\'s a typo, delete it') ?>">Out of order</span>
								<?php if (can('garage.edit')): ?><?php foreach ($fixes as $u): ?> <?= post_button('/odometer/' . $r['id'] . '/unit', 'It was ' . ($u === 'mi' ? 'miles' : 'km'), 'linkish', null, ['unit' => $u]) ?><?php endforeach; ?><?php endif; ?>
							<?php endif; ?><?php if (can('garage.edit') && $r['source'] === 'manual'): ?><?= post_button('/odometer/' . $r['id'] . '/delete', 'Delete', 'linkish danger', 'Delete this reading?') ?><?php endif; ?></td>
						</tr>
					<?php endforeach; ?>
					</tbody>
				</table>
			<?php endif; ?>

			<h2>Recent sessions</h2>
			<?php if (!$sessions): ?>
				<p class="empty">No sessions logged. Sessions are added from an event's Sessions tab.</p>
			<?php else: ?>
				<table class="grid">
					<thead><tr><th>When</th><th>Session</th><th class="num">Laps</th><th class="num">Distance</th></tr></thead>
					<tbody>
					<?php foreach ($sessions as $s): ?>
						<tr>
							<td class="nowrap"><?= e(fmt_dt($s['starts_at'], $s['timezone'] ?? null, 'M j, Y')) ?></td>
							<td><?= e(ucfirst($s['kind'])) ?><?= $s['name'] ? ' · ' . e($s['name']) : '' ?><span class="sub"><?= e($s['event_name']) ?></span></td>
							<td class="num"><?= e($s['laps']) ?></td>
							<td class="num"><?= e(Units::distance($s['km'], $odometerUnit)) ?></td>
						</tr>
					<?php endforeach; ?>
					</tbody>
				</table>
			<?php endif; ?>
		<?php endif; ?>
	</div>
</div>
