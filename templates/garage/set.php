<div class="page-head">
	<div>
		<div class="crumbs"><a href="<?= e(url('/garage/sets')) ?>">Sets</a> / <?= e($type['name']) ?></div>
		<h1><?= e($set['name']) ?><?= $set['retired_on'] ? ' <span class="st st-retired">retired</span>' : '' ?></h1>
		<div class="meta"><?= e($type['name']) ?><?php if ($set['axle']): ?><span class="sep">/</span><?= e(ucfirst($set['axle'])) ?> axle (<?= e(implode(', ', $positions)) ?>)<?php elseif (in_array($type['category'], \RaceWorks\Garage::AXLE_CATEGORIES, true)): ?><span class="sep">/</span><span class="warn-text">No axle set: edit the set to choose front or rear</span><?php endif; ?></div>
	</div>
	<div class="actions">
		<?php if (can('garage.edit')): ?>
			<?php if ($type['category'] !== 'wheel'): ?><a class="btn" href="<?= e(url('/garage/wear', ['set_id' => $set['id']])) ?>">Enter wear</a><?php endif; ?>
			<a class="btn" href="<?= e(url('/garage/install', ['type' => $type['id'], 'set' => $set['id']])) ?>">Install set</a>
			<a class="btn" href="<?= e(url('/sets/' . $set['id'] . '/edit')) ?>">Edit</a>
		<?php endif; ?>
	</div>
</div>

<?php if (!$members): ?>
	<p class="empty">No parts in this set.</p>
<?php else: ?>
	<div class="table-scroll">
	<table class="grid">
		<thead><tr><th>Slot</th><th>Serial</th><?php if ($partnerCategory): ?><th><?= $partnerCategory === 'wheel' ? 'On wheel' : 'Tire on it' ?></th><?php endif; ?><th>Where</th><th class="num">Distance</th><th class="num">Sessions</th><?php if ($type['category'] !== 'wheel'): ?><th>Latest wear</th><?php endif; ?><th class="act"></th></tr></thead>
		<tbody>
		<?php foreach ($members as $m): $p = $parts[$m['part_id']] ?? null; if (!$p) { continue; } ?>
			<tr>
				<td class="mono"><?= e($m['slot']) ?></td>
				<td><a class="mono" href="<?= e(url('/parts/' . $p['id'])) ?>"><?= e($p['serial']) ?></a><?php if ($p['flags']): ?><span class="sub flag-note"><?= e(implode(' · ', $p['flags'])) ?></span><?php endif; ?></td>
				<?php if ($partnerCategory): ?><td><?php if ($p['mount']): ?><a class="mono" href="<?= e(url('/parts/' . $p['mount']['partner_id'])) ?>"><?= e($p['mount']['partner_serial']) ?></a><?php if ($p['mount']['partner_set']): ?><span class="sub"><?= e($p['mount']['partner_set']) ?></span><?php endif; ?><?php else: ?><span class="muted">—</span><?php endif; ?></td><?php endif; ?>
				<td><?= $p['location'] ? '<span class="st st-installed">' . e($p['location']['nickname'] . ' ' . $p['location']['position']) . '</span>' : '<span class="st st-spare">Spare</span>' ?></td>
				<td class="num"><?= e(dist($p['total_km'])) ?></td>
				<td class="num"><?= e($p['usage']['sessions']) ?></td>
				<?php if ($type['category'] !== 'wheel'): ?><td class="tread nowrap"><?= $p['wear'] ? partial('garage/_wear', ['part' => $p]) : '<span class="muted">—</span>' ?></td><?php endif; ?>
				<td class="act"><?php if (can('garage.edit')): ?><?= post_button('/sets/' . $set['id'] . '/members/' . $m['id'] . '/remove', 'Take out', 'linkish', 'Take ' . $p['serial'] . ' out of this set?') ?><?php endif; ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
	</div>
<?php endif; ?>

<?php if ($partnerCategory && can('garage.edit') && !$set['retired_on']):
	$mountedNow = array_filter(array_map(fn ($m) => $parts[$m['part_id']]['mount'] ?? null, $members));
?>
	<h2><?= $partnerCategory === 'wheel' ? 'Wheels' : 'Tires' ?></h2>
	<p class="hint"><?= $partnerCategory === 'wheel'
		? 'Mount these tires on a wheel set, corner by corner (the FL tire on the FL wheel). Once mounted, installing or removing a tire on a car does the same to its wheel.'
		: 'Mount a tire set on these wheels, corner by corner. Once mounted, installing or removing a wheel on a car does the same to its tire.' ?></p>
	<?php if ($partnerSets): ?>
		<form method="post" action="<?= e(url('/sets/' . $set['id'] . '/mount')) ?>" class="inline-fields">
			<?= csrf_field() ?>
			<div class="field">
				<label for="partner_set_id"><?= $partnerCategory === 'wheel' ? 'Mount on wheel set' : 'Mount tire set' ?></label>
				<select id="partner_set_id" name="partner_set_id"><?php foreach ($partnerSets as $ps): ?><option value="<?= e($ps['id']) ?>"><?= e($ps['name']) ?></option><?php endforeach; ?></select>
			</div>
			<div class="field"><label for="mounted_at">Mounted</label><input type="datetime-local" id="mounted_at" name="mounted_at" value="<?= e(\RaceWorks\Core\Time::inputValue(\RaceWorks\Core\Time::nowUtc(), tz())) ?>"></div>
			<div class="field tiny"><button type="submit" class="btn">Mount</button></div>
		</form>
	<?php else: ?>
		<p class="empty small">No <?= $partnerCategory ?> sets yet. <a href="<?= e(url('/garage/bulk')) ?>">Add <?= $partnerCategory ?>s as a set</a> (part type <?= $partnerCategory === 'wheel' ? '"Wheel"' : 'a tire type' ?>).</p>
	<?php endif; ?>
	<?php if ($mountedNow): ?>
		<?= post_button('/sets/' . $set['id'] . '/dismount', 'Dismount all', 'btn', 'Take every tire in this set off its wheel?') ?>
	<?php endif; ?>
<?php endif; ?>

<?php if (!empty($pressureRuns)): ?>
	<h2>Pressure history</h2>
	<p class="hint">Sessions on these tires (newest first), from each run sheet's tire pressures: baseline → hot (bleeds added back), and the suggested new baseline, in <?= e(pressure_unit()) ?>.</p>
	<div class="table-scroll">
	<table class="grid pressure-history">
		<thead><tr><th>Run sheet</th><?php foreach ($positions as $pos): ?><th class="num"><?= e($pos) ?></th><?php endforeach; ?><th class="num">Tire / track °<?= e(temp_unit()) ?></th></tr></thead>
		<tbody>
		<?php foreach ($pressureRuns as $r): ?>
			<tr>
				<td><a href="<?= e(url('/strategy/' . $r['plan_id'])) ?>"><?= e($r['plan']) ?></a><span class="sub"><?= e($r['event']) ?></span></td>
				<?php foreach ($positions as $pos): $c = $r['corners'][$pos] ?? null; ?>
					<td class="num mono nowrap"><?php if (isset($r['tires'][$pos]) && $c): ?>
						<?= e(pressure($c['baseline'] ?? null) ?: '—') ?> → <?= e(pressure($c['hot_eq'] ?? null) ?: '—') ?>
						<?php if (isset($c['suggested'])): ?><span class="sub">next <?= e(pressure($c['suggested'])) ?></span><?php endif; ?>
					<?php endif; ?></td>
				<?php endforeach; ?>
				<td class="num nowrap"><?= e(temperature($r['conditions']['tire_c'] ?? null) ?: '—') ?> / <?= e(temperature($r['conditions']['track_c'] ?? null) ?: '—') ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
	</div>
<?php endif; ?>

<?php if (can('garage.edit') && $candidates): ?>
	<h2>Add a part</h2>
	<form method="post" action="<?= e(url('/sets/' . $set['id'] . '/members')) ?>" class="inline-fields">
		<?= csrf_field() ?>
		<div class="field">
			<label for="part_id">Part (not in a set)</label>
			<select id="part_id" name="part_id">
				<?php foreach ($candidates as $c): ?><option value="<?= e($c['id']) ?>"><?= e($c['serial']) ?> · <?= e(dist($c['total_km'])) ?></option><?php endforeach; ?>
			</select>
		</div>
		<div class="field tiny">
			<label for="slot">Slot</label>
			<select id="slot" name="slot">
				<?php foreach ($freeSlots ?: $positions as $pos): ?><option value="<?= e($pos) ?>"><?= e($pos) ?></option><?php endforeach; ?>
			</select>
		</div>
		<div class="field tiny"><button type="submit" class="btn">Add</button></div>
	</form>
<?php endif; ?>

<?php if ($history): ?>
	<h2>Former members</h2>
	<table class="grid">
		<tbody>
		<?php foreach ($history as $h): ?>
			<tr><td class="mono"><a href="<?= e(url('/parts/' . $h['part_id'])) ?>"><?= e($h['serial']) ?></a></td><td><?= e($h['slot']) ?></td><td class="small muted"><?= e(fmt_dt($h['joined_at'], null, 'M j, Y')) ?> – <?= e(fmt_dt($h['left_at'], null, 'M j, Y')) ?></td></tr>
		<?php endforeach; ?>
		</tbody>
	</table>
<?php endif; ?>
<?php if ($set['notes']): ?><h2>Notes</h2><div class="prose"><?= rich($set['notes']) ?></div><?php endif; ?>
