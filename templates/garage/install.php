<?php
$positions = $type ? array_values(array_filter(explode(',', $type['positions']))) : [];
?>
<div class="page-head">
	<div>
		<div class="crumbs"><a href="<?= e(url('/garage')) ?>">&larr; Garage</a></div>
		<h1>Install parts</h1>
		<div class="meta">Whatever is on a position now is marked removed at the same moment</div>
	</div>
</div>

<?php if (!$cars): ?>
	<p class="empty">Add a car to the fleet first.</p>
<?php else: ?>
	<form method="get" action="<?= e(url('/garage/install')) ?>" class="filters">
		<select name="asset_id" data-autosubmit aria-label="Car">
			<?php foreach ($cars as $id => $label): ?><option value="<?= e($id) ?>"<?= $assetId === $id ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?>
		</select>
		<select name="type" data-autosubmit aria-label="Part type">
			<?php foreach ($types as $t): ?><option value="<?= e($t['id']) ?>"<?= ($type['id'] ?? '') === $t['id'] ? ' selected' : '' ?>><?= e($t['name']) ?></option><?php endforeach; ?>
		</select>
	</form>

	<?php if ($type): ?>
		<form method="post" action="<?= e(url('/garage/install')) ?>" class="resource-form" id="install-form">
			<?= csrf_field() ?>
			<input type="hidden" name="asset_id" value="<?= e($assetId) ?>">
			<input type="hidden" name="type_id" value="<?= e($type['id']) ?>">

			<?php if ($sets): ?>
				<div class="field">
					<label for="fill-set">Fill from a set</label>
					<select id="fill-set" data-set-fill>
						<option value="">—</option>
						<?php foreach ($sets as $s): ?>
							<option value="<?= e($s['id']) ?>" data-members="<?= json_attr(array_map(fn ($m) => ['part' => $m['part_id'], 'slot' => $m['slot']], $setMembers[$s['id']] ?? [])) ?>"<?= $preselectSet === $s['id'] ? ' selected' : '' ?>><?= e($s['name']) ?></option>
						<?php endforeach; ?>
					</select>
					<div class="help">Picks each set member for the position matching its slot.</div>
				</div>
			<?php endif; ?>

			<table class="grid install-grid">
				<thead><tr><th>Position</th><th>On the car now</th><th>Install</th></tr></thead>
				<tbody>
				<?php foreach ($positions as $pos): $onNow = $current[$pos] ?? null; ?>
					<tr>
						<td class="mono"><?= e($pos) ?></td>
						<td><?= $onNow ? '<span class="mono">' . e($onNow['serial']) . '</span> <span class="muted">' . e(dist($onNow['total_km'])) . '</span>' : '<span class="muted">—</span>' ?></td>
						<td>
							<select name="position[<?= e($pos) ?>]" data-position="<?= e($pos) ?>" aria-label="Part for <?= e($pos) ?>">
								<option value="">Leave as is</option>
								<?php foreach ($available as $p): ?>
									<option value="<?= e($p['id']) ?>"><?= e($p['serial']) ?> · <?= e(dist($p['total_km'])) ?><?= $p['location'] ? ' · now on ' . e($p['location']['nickname'] . ' ' . $p['location']['position']) : '' ?><?= $p['set'] ? ' · ' . e($p['set']['name']) : '' ?></option>
								<?php endforeach; ?>
							</select>
						</td>
					</tr>
				<?php endforeach; ?>
				</tbody>
			</table>

			<div class="form-grid">
				<div class="field">
					<label for="installed_at">When</label>
					<input type="datetime-local" id="installed_at" name="installed_at" value="<?= e($now) ?>">
					<div class="help">Sessions after this time count toward the new parts (<?= e(tz()) ?>)</div>
				</div>
				<div class="field">
					<label for="note">Note</label>
					<input id="note" name="note" maxlength="255" placeholder="Fresh set for qualifying">
				</div>
			</div>
			<div class="form-actions">
				<button type="submit" class="btn btn-primary">Install</button>
				<a class="btn" href="<?= e(url('/assets/' . $assetId)) ?>">Cancel</a>
			</div>
		</form>
		<script>
		// "Fill from a set": choose each member for the position matching its slot.
		(function () {
			var picker = document.querySelector('[data-set-fill]');
			if (!picker) { return; }
			function fill() {
				var opt = picker.options[picker.selectedIndex];
				var members = opt && opt.dataset.members ? JSON.parse(opt.dataset.members) : [];
				members.forEach(function (m) {
					var select = document.querySelector('select[data-position="' + m.slot + '"]');
					if (select) { select.value = m.part; }
				});
			}
			picker.addEventListener('change', fill);
			if (picker.value) { fill(); }
		})();
		</script>
	<?php endif; ?>
<?php endif; ?>
