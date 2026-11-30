<?php
use RaceWorks\Core\Units;

$tu = tread_unit();
$label = Units::treadLabel($tu);
?>
<div class="page-head">
	<div>
		<div class="crumbs"><a href="<?= e(url('/garage')) ?>">&larr; Garage</a></div>
		<h1>Enter wear readings</h1>
		<div class="meta"><?= $context !== '' ? e($context) . '<span class="sep">/</span>' : '' ?>in <?= e($label) ?></div>
	</div>
</div>

<form method="get" action="<?= e(url('/garage/wear')) ?>" class="filters">
	<select name="asset_id" data-autosubmit aria-label="Car">
		<option value="">Pick a car…</option>
		<?php foreach ($cars as $id => $name): ?><option value="<?= e($id) ?>"<?= $assetId === $id ? ' selected' : '' ?>><?= e($name) ?></option><?php endforeach; ?>
	</select>
	<?php if ($sets): ?>
		<span class="muted">or</span>
		<select name="set_id" data-autosubmit aria-label="Set">
			<option value="">Pick a set…</option>
			<?php foreach ($sets as $id => $name): ?><option value="<?= e($id) ?>"<?= $setId === $id ? ' selected' : '' ?>><?= e($name) ?></option><?php endforeach; ?>
		</select>
	<?php endif; ?>
</form>

<?php if (!$parts): ?>
	<p class="empty"><?= $context !== '' ? 'No parts are installed there. Install parts first, then measure them.' : 'Choose a car or a set.' ?></p>
<?php else: ?>
	<form method="post" action="<?= e(url('/garage/wear')) ?>" class="wear-form">
		<?= csrf_field() ?>
		<input type="hidden" name="asset_id" value="<?= e($assetId) ?>">
		<input type="hidden" name="set_id" value="<?= e($setId) ?>">
		<div class="form-grid">
			<div class="field">
				<label for="measured_at">Measured</label>
				<input type="datetime-local" id="measured_at" name="measured_at" value="<?= e($now) ?>">
			</div>
			<?php if ($sessions): ?>
				<div class="field">
					<label for="session_id">After session</label>
					<select id="session_id" name="session_id">
						<option value="">—</option>
						<?php foreach ($sessions as $s): ?><option value="<?= e($s['id']) ?>"><?= e(fmt_dt($s['starts_at'], null, 'M j')) ?> · <?= e(ucfirst($s['kind'])) ?><?= $s['name'] ? ' ' . e($s['name']) : '' ?><?= $s['event_name'] ? ' · ' . e($s['event_name']) : '' ?></option><?php endforeach; ?>
					</select>
				</div>
			<?php endif; ?>
		</div>

		<div class="table-scroll">
		<table class="grid wear-grid">
			<thead><tr><th>Pos</th><th>Part</th><th class="num">Inside</th><th class="num">Center</th><th class="num">Outside</th></tr></thead>
			<tbody>
			<?php $lastType = null; foreach ($parts as $p):
				$pos = $p['location']['position'] ?? ($p['set']['slot'] ?? '');
				$prev = $p['wear'];
				$isTire = $p['category'] === 'tire';
				$isPad = $p['category'] === 'brake_pad';
			?>
				<?php if ($p['type_name'] !== $lastType): $lastType = $p['type_name']; ?>
					<tr class="group"><td colspan="5"><?= e($p['type_name']) ?><?= $isTire ? '' : ($isPad ? ' — inner pad under Inside, outer pad under Outside' : ' — one thickness reading') ?></td></tr>
				<?php endif; ?>
				<tr>
					<td class="mono"><?= e($pos) ?></td>
					<td><span class="mono"><?= e($p['serial']) ?></span><span class="sub"><?= e(dist($p['total_km'])) ?></span></td>
					<?php if ($isTire): ?>
						<?php foreach (['inside', 'center', 'outside'] as $k): ?>
							<td class="num">
								<input name="wear[<?= e($p['id']) ?>][<?= $k ?>]" inputmode="decimal" autocomplete="off" aria-label="<?= e($pos . ' ' . $k) ?>">
								<?php if ($prev && $prev[$k . '_mm'] !== null): ?><span class="prev">was <?= e(tread($prev[$k . '_mm'])) ?></span><?php endif; ?>
							</td>
						<?php endforeach; ?>
					<?php elseif ($isPad): ?>
						<?php foreach (['inside' => 'inner', 'center' => null, 'outside' => 'outer'] as $k => $side): ?>
							<td class="num"><?php if ($side): ?>
								<input name="wear[<?= e($p['id']) ?>][<?= $k ?>]" inputmode="decimal" autocomplete="off" aria-label="<?= e($pos . ' ' . $side . ' pad') ?>">
								<?php if ($prev && $prev[$k . '_mm'] !== null): ?><span class="prev">was <?= e(tread($prev[$k . '_mm'])) ?></span>
								<?php elseif ($prev && $prev['center_mm'] !== null): ?><span class="prev">was <?= e(tread($prev['center_mm'])) ?></span><?php endif; ?>
							<?php endif; ?></td>
						<?php endforeach; ?>
					<?php else: ?>
						<td></td>
						<td class="num">
							<input name="wear[<?= e($p['id']) ?>][center]" inputmode="decimal" autocomplete="off" aria-label="<?= e($pos . ' thickness') ?>">
							<?php if ($prev && $prev['center_mm'] !== null): ?><span class="prev">was <?= e(tread($prev['center_mm'])) ?></span><?php endif; ?>
						</td>
						<td></td>
					<?php endif; ?>
				</tr>
			<?php endforeach; ?>
			</tbody>
		</table>
		</div>
		<p class="hint">Leave a row blank to skip that part. Values are in <?= e($label) ?> (change units in Settings).</p>
		<div class="form-actions"><button type="submit" class="btn btn-primary">Save readings</button></div>
	</form>
<?php endif; ?>
