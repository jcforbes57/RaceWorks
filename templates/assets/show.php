<?php
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;
?>
<div class="page-head">
	<div>
		<div class="crumbs"><a href="<?= e(url('/assets')) ?>">Fleet</a></div>
		<h1><?= e($asset['nickname']) ?><?php if (!$asset['is_active']): ?> <span class="st st-retired">inactive</span><?php endif; ?></h1>
		<div class="meta"><?= e(trim($asset['year'] . ' ' . $asset['make'] . ' ' . $asset['model'])) ?><?= $asset['default_number'] ? '<span class="sep">/</span>#' . e($asset['default_number']) : '' ?></div>
	</div>
	<div class="actions">
		<?php if (can('garage.edit') && $asset['kind'] === 'car'): ?>
			<a class="btn" href="<?= e(url('/garage/wear', ['asset_id' => $asset['id']])) ?>">Enter tread</a>
			<a class="btn" href="<?= e(url('/garage/install', ['asset_id' => $asset['id']])) ?>">Install parts</a>
		<?php endif; ?>
		<?php if (can('core.edit')): ?><a class="btn" href="<?= e(url('/assets/' . $asset['id'] . '/edit')) ?>">Edit</a><?php endif; ?>
	</div>
</div>

<?php if ($asset['kind'] === 'car'): ?>
	<div class="figures">
		<div class="figure"><span class="val"><?= e(fmt_num(\RaceWorks\Core\Units::kmTo($totalKm, distance_unit()), 1)) ?><small><?= e(distance_unit()) ?></small></span><span class="lbl">Track distance</span></div>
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
				<?php if (can('garage.edit')): ?><a href="<?= e(url('/garage/install', ['asset_id' => $asset['id'], 'type' => $type['id']])) ?>">Install / swap</a><?php endif; ?>
			</div>
		</div>
		<div class="corners">
			<?php foreach ($positions as $pos): $p = $onCar[$pos] ?? null; ?>
				<div class="corner">
					<div class="corner-pos"><span><?= e($pos) ?></span><?php if ($p && $p['set']): ?><span><?= e($p['set']['name']) ?></span><?php endif; ?></div>
					<?php if ($p): ?>
						<a class="corner-serial" href="<?= e(url('/parts/' . $p['id'])) ?>"><?= e($p['serial']) ?></a>
						<div class="corner-meta"><?= e(dist($p['total_km'])) ?> · <?= e(plural($p['usage']['sessions'], 'session')) ?></div>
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
		</div>
	</div>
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
			<?php if ((float) $asset['base_km'] > 0): ?><dt>Before RaceWorks</dt><dd><?= e(dist($asset['base_km'])) ?></dd><?php endif; ?>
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
		<?php if ($asset['photo_url']): ?><img class="figure-img" src="<?= e($asset['photo_url']) ?>" alt="<?= e($asset['nickname']) ?>"><?php endif; ?>
		<?php if ($asset['kind'] === 'car'): ?>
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
							<td class="num"><?= e(dist($s['km'])) ?></td>
						</tr>
					<?php endforeach; ?>
					</tbody>
				</table>
			<?php endif; ?>
		<?php endif; ?>
	</div>
</div>
