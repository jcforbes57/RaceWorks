<div class="page-head">
	<div>
		<div class="crumbs"><a href="<?= e(url('/garage/sets')) ?>">Sets</a> / <?= e($type['name']) ?></div>
		<h1><?= e($set['name']) ?><?= $set['retired_on'] ? ' <span class="st st-retired">retired</span>' : '' ?></h1>
	</div>
	<div class="actions">
		<?php if (can('garage.edit')): ?>
			<a class="btn" href="<?= e(url('/garage/wear', ['set_id' => $set['id']])) ?>">Enter wear</a>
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
		<thead><tr><th>Slot</th><th>Serial</th><th>Where</th><th class="num">Distance</th><th class="num">Sessions</th><th>Latest wear</th><th class="act"></th></tr></thead>
		<tbody>
		<?php foreach ($members as $m): $p = $parts[$m['part_id']] ?? null; if (!$p) { continue; } ?>
			<tr>
				<td class="mono"><?= e($m['slot']) ?></td>
				<td><a class="mono" href="<?= e(url('/parts/' . $p['id'])) ?>"><?= e($p['serial']) ?></a><?php if ($p['flags']): ?><span class="sub flag-note"><?= e(implode(' · ', $p['flags'])) ?></span><?php endif; ?></td>
				<td><?= $p['location'] ? '<span class="st st-installed">' . e($p['location']['nickname'] . ' ' . $p['location']['position']) . '</span>' : '<span class="st st-spare">Spare</span>' ?></td>
				<td class="num"><?= e(dist($p['total_km'])) ?></td>
				<td class="num"><?= e($p['usage']['sessions']) ?></td>
				<td class="tread nowrap"><?= $p['wear'] ? partial('garage/_wear', ['part' => $p]) : '<span class="muted">—</span>' ?></td>
				<td class="act"><?php if (can('garage.edit')): ?><?= post_button('/sets/' . $set['id'] . '/members/' . $m['id'] . '/remove', 'Take out', 'linkish', 'Take ' . $p['serial'] . ' out of this set?') ?><?php endif; ?></td>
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
