<?php
use RaceWorks\Core\Units;

$unit = distance_unit();
$tu = tread_unit();
$isTire = $part['category'] === 'tire';
// Pads read from a checklist carry the inner pad (inside_mm) and the outer
// pad (outside_mm) of the corner; the garage wear form gives one thickness.
$padSides = $part['category'] === 'brake_pad'
	&& array_filter($readings, fn ($r) => $r['inside_mm'] !== null || $r['outside_mm'] !== null);
$hasCenter = (bool) array_filter($readings, fn ($r) => $r['center_mm'] !== null);

/*
 * Wear chart: tread depth (up) against distance run (across), drawn as an
 * inline SVG so there's no chart library to load. One line per measuring
 * point for tires (inside, center, outside), one for discs and pads.
 */
$chart = null;
$points = array_values(array_filter($readings, fn ($r) => $r['avg_mm'] !== null));
if (count($points) >= 2) {
	$w = 640; $h = 200; $pad = 34;
	$xs = array_map(fn ($r) => (float) Units::kmTo($r['km_at'], $unit), $points);
	$vals = [];
	foreach ($points as $r) {
		foreach (['inside_mm', 'center_mm', 'outside_mm'] as $k) {
			if ($r[$k] !== null) {
				$vals[] = (float) Units::mmTo((float) $r[$k], $tu);
			}
		}
	}
	$minX = min($xs); $maxX = max($xs); $spanX = max($maxX - $minX, 1);
	$minY = min(0, min($vals)); $maxY = max($vals) * 1.1; $spanY = max($maxY - $minY, 0.1);
	$px = fn ($x) => $pad + ($x - $minX) / $spanX * ($w - $pad * 2);
	$py = fn ($y) => $h - $pad + 10 - ($y - $minY) / $spanY * ($h - $pad - 10);
	$series = $isTire ? ['inside_mm' => 'Inside', 'center_mm' => 'Center', 'outside_mm' => 'Outside']
		: ($padSides ? ['inside_mm' => 'Inner pad', 'outside_mm' => 'Outer pad'] : ['center_mm' => 'Thickness']);
	$lines = [];
	foreach ($series as $k => $label) {
		$pts = [];
		foreach ($points as $i => $r) {
			$v = $r[$k];
			// An older single-thickness pad reading stands for both pads, so the lines join up.
			if ($v === null && $padSides && $r['inside_mm'] === null && $r['outside_mm'] === null) {
				$v = $r['center_mm'];
			}
			if ($v !== null) {
				$pts[] = round($px($xs[$i]), 1) . ',' . round($py((float) Units::mmTo((float) $v, $tu)), 1);
			}
		}
		$lines[$k] = ['label' => $label, 'points' => implode(' ', $pts)];
	}
	$limit = $part['min_wear_mm'] !== null ? $py((float) Units::mmTo((float) $part['min_wear_mm'], $tu)) : null;
	$chart = compact('w', 'h', 'pad', 'lines', 'limit', 'minX', 'maxX', 'maxY', 'minY');
}
?>
<?php ob_start(); ?>
	<?= e(trim($part['brand'] . ' ' . $part['model'])) ?><?= $part['size'] ? '<span class="sep">/</span>' . e($part['size']) : '' ?>
	<span class="sep">/</span>
	<?php if ($part['status'] === 'installed'): ?>
		<span class="st st-installed">On <?= e($part['location']['nickname']) ?> <?= e($part['location']['position']) ?></span>
	<?php elseif ($part['status'] === 'retired'): ?>
		<span class="st st-retired">Retired <?= e(fmt_date($part['retired_on'])) ?></span>
	<?php else: ?>
		<span class="st st-spare">Spare</span>
	<?php endif; ?>
<?php $meta = ob_get_clean(); ?>
<?php ob_start(); ?>
	<?php if (can('garage.edit')): ?>
		<?php if ($part['category'] === 'wheel'): ?>
		<?php elseif ($part['location']): ?>
			<a class="btn" href="<?= e(url('/garage/wear', ['asset_id' => $part['location']['asset_id']])) ?>">Enter wear</a>
		<?php elseif ($part['set']): ?>
			<a class="btn" href="<?= e(url('/garage/wear', ['set_id' => $part['set']['set_id']])) ?>">Enter wear</a>
		<?php endif; ?>
		<a class="btn" href="<?= e(url('/parts/' . $part['id'] . '/edit')) ?>">Edit</a>
	<?php endif; ?>
<?php $actions = ob_get_clean(); ?>
<?= page_head($part['serial'], [['Garage', '/garage'], [$part['type_name'], '/garage?type=' . rawurlencode((string) $part['part_type_id'])]], [
	'title_class' => 'mono',
	'meta' => $meta,
	'actions' => $actions,
]) ?>

<?php if ($part['flags']): ?><p class="notice notice-warn"><?= e(implode(' · ', $part['flags'])) ?></p><?php endif; ?>

<div class="figures">
	<div class="figure"><span class="val"><?= e(fmt_num(Units::kmTo($part['total_km'], $unit), 1)) ?><small><?= e($unit) ?></small></span><span class="lbl">Total distance</span></div>
	<div class="figure"><span class="val"><?= e($part['usage']['sessions']) ?></span><span class="lbl">Sessions (heat cycles)</span></div>
	<div class="figure"><span class="val"><?= e(fmt_num($part['usage']['laps'])) ?></span><span class="lbl">Laps</span></div>
	<?php if ($part['life'] !== null): ?>
		<div class="figure<?= $part['life_pct'] >= 0.9 ? ' warn' : '' ?>"><span class="val"><?= e(round($part['life_pct'] * 100)) ?><small>%</small></span><span class="lbl">Of <?= e(dist($part['life'], 0)) ?> life</span></div>
	<?php endif; ?>
	<?php if ($wearRate !== null): ?>
		<div class="figure"><span class="val"><?= e(number_format((float) Units::mmTo($wearRate['per100_mm'], $tu), Units::treadDecimals($tu) + 1)) ?><small><?= e(Units::treadLabel($tu)) ?></small></span><span class="lbl">Wear per 100 <?= e($unit) ?></span></div>
	<?php endif; ?>
</div>

<?php if ($part['category'] !== 'wheel'): // wheels have no tread to measure ?>
<div class="section-head">
	<h2>Wear readings</h2>
	<div class="actions"><span class="muted small"><?= e(Units::treadLabel($tu)) ?></span></div>
</div>
<?php if ($chart): ?>
	<svg class="wear-chart" viewBox="0 0 <?= $chart['w'] ?> <?= $chart['h'] ?>" role="img" aria-label="Wear against distance">
		<line class="axis" x1="<?= $chart['pad'] ?>" y1="<?= $chart['h'] - $chart['pad'] + 10 ?>" x2="<?= $chart['w'] - $chart['pad'] ?>" y2="<?= $chart['h'] - $chart['pad'] + 10 ?>"/>
		<?php if ($chart['limit'] !== null): ?><line class="limit" x1="<?= $chart['pad'] ?>" y1="<?= round($chart['limit'], 1) ?>" x2="<?= $chart['w'] - $chart['pad'] ?>" y2="<?= round($chart['limit'], 1) ?>"/><?php endif; ?>
		<?php foreach ($chart['lines'] as $k => $line): ?>
			<polyline class="ln ln-<?= e(str_replace('_mm', '', $k)) ?>" points="<?= e($line['points']) ?>"/>
		<?php endforeach; ?>
		<text x="<?= $chart['pad'] ?>" y="<?= $chart['h'] - 6 ?>" class="lbl"><?= e(fmt_num($chart['minX'], 0)) ?> <?= e($unit) ?></text>
		<text x="<?= $chart['w'] - $chart['pad'] ?>" y="<?= $chart['h'] - 6 ?>" class="lbl" text-anchor="end"><?= e(fmt_num($chart['maxX'], 0)) ?> <?= e($unit) ?></text>
		<text x="4" y="16" class="lbl"><?= e(number_format($chart['maxY'], 1)) ?></text>
	</svg>
	<div class="chart-key small">
		<?php foreach ($chart['lines'] as $k => $line): ?><span class="key key-<?= e(str_replace('_mm', '', $k)) ?>"><?= e($line['label']) ?></span><?php endforeach; ?>
		<?php if ($chart['limit'] !== null): ?><span class="key key-limit">Minimum</span><?php endif; ?>
	</div>
<?php endif; ?>
<?php if (!$readings): ?>
	<p class="empty">No readings yet.</p>
<?php else: ?>
	<div class="table-scroll">
	<table class="grid">
		<thead><tr><th>Measured</th><th class="num">At distance</th>
			<?php if ($isTire): ?><th class="num">Inside</th><th class="num">Center</th><th class="num">Outside</th>
			<?php elseif ($padSides): ?><th class="num">Inner pad</th><th class="num">Outer pad</th><?php if ($hasCenter): ?><th class="num">Thickness</th><?php endif; ?>
			<?php else: ?><th class="num">Thickness</th><?php endif; ?>
			<th class="hide-sm">After</th><th class="act"></th></tr></thead>
		<tbody>
		<?php foreach (array_reverse($readings) as $r): ?>
			<tr>
				<td class="nowrap"><?= e(fmt_dt($r['measured_at'], null, 'M j, Y g:i A')) ?></td>
				<td class="num"><?= e(fmt_num(Units::kmTo($r['km_at'], $unit), 1)) ?></td>
				<?php if ($isTire): ?>
					<td class="num"><?= e(tread($r['inside_mm'])) ?></td><td class="num"><?= e(tread($r['center_mm'])) ?></td><td class="num"><?= e(tread($r['outside_mm'])) ?></td>
				<?php elseif ($padSides): ?>
					<td class="num"><?= e(tread($r['inside_mm'])) ?></td><td class="num"><?= e(tread($r['outside_mm'])) ?></td><?php if ($hasCenter): ?><td class="num"><?= e(tread($r['center_mm'])) ?></td><?php endif; ?>
				<?php else: ?>
					<td class="num"><?= e(tread($r['center_mm'])) ?></td>
				<?php endif; ?>
				<td class="hide-sm"><?= e($r['session_name'] ?: ($r['session_kind'] ? ucfirst($r['session_kind']) : '')) ?><?php if ($r['notes']): ?><span class="sub"><?= e($r['notes']) ?></span><?php endif; ?></td>
				<td class="act"><?php if (can('garage.edit')): ?><?= post_button('/wear/' . $r['id'] . '/delete', 'Delete', 'linkish danger', 'Delete this reading?') ?><?php endif; ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
	</div>
	<?php if ($isTire && $part['wear']): ?>
		<?php
		$w = $part['wear'];
		$skew = ($w['inside_mm'] !== null && $w['outside_mm'] !== null) ? (float) $w['inside_mm'] - (float) $w['outside_mm'] : null;
		?>
		<?php if ($skew !== null && abs($skew) >= 0.5): ?>
			<p class="hint">Latest reading: the <?= $skew < 0 ? 'inside' : 'outside' ?> edge is <?= e(number_format(abs((float) Units::mmTo($skew, $tu)), Units::treadDecimals($tu))) ?> <?= e(Units::treadLabel($tu)) ?> more worn than the <?= $skew < 0 ? 'outside' : 'inside' ?>. Worth a look at camber and pressures.</p>
		<?php endif; ?>
	<?php endif; ?>
	<?php if ($padSides && $part['wear']): ?>
		<?php
		$w = $part['wear'];
		$taper = ($w['inside_mm'] !== null && $w['outside_mm'] !== null) ? (float) $w['inside_mm'] - (float) $w['outside_mm'] : null;
		?>
		<?php if ($taper !== null && abs($taper) >= 1.0): ?>
			<p class="hint">Latest reading: the <?= $taper < 0 ? 'inner' : 'outer' ?> pad is <?= e(number_format(abs((float) Units::mmTo($taper, $tu)), Units::treadDecimals($tu))) ?> <?= e(Units::treadLabel($tu)) ?> thinner than the <?= $taper < 0 ? 'outer' : 'inner' ?>. Worth checking the caliper pistons for sticking and the pads for knock-back.</p>
		<?php endif; ?>
	<?php endif; ?>
<?php endif; ?>

<?php endif; ?>

<div class="cols">
	<div>
		<h2>Installations</h2>
		<?php if (!$installs): ?>
			<p class="empty">Never installed.</p>
		<?php else: ?>
			<table class="grid">
				<thead><tr><th>Car</th><th>On</th><th>Off</th><th class="num">Ran</th><th class="act"></th></tr></thead>
				<tbody>
				<?php foreach ($installs as $i): ?>
					<tr>
						<td><a href="<?= e(url('/assets/' . $i['asset_id'])) ?>"><?= e($i['nickname']) ?></a> <?= e($i['position']) ?></td>
						<td class="nowrap"><?= e(fmt_dt($i['installed_at'], null, 'M j, Y')) ?><?php if ($i['install_note']): ?><span class="sub"><?= e($i['install_note']) ?></span><?php endif; ?></td>
						<td class="nowrap"><?= $i['removed_at'] ? e(fmt_dt($i['removed_at'], null, 'M j, Y')) : '<span class="st st-installed">On now</span>' ?><?php if ($i['remove_note']): ?><span class="sub"><?= e($i['remove_note']) ?></span><?php endif; ?></td>
						<td class="num"><?= e(dist($i['km'])) ?><span class="sub"><?= e(plural((int) $i['sessions'], 'session')) ?></span></td>
						<td class="act">
							<?php if (!$i['removed_at'] && can('garage.edit')): ?>
								<?= post_button('/installations/' . $i['id'] . '/remove', 'Remove', 'linkish', 'Mark this part as removed from ' . $i['nickname'] . ' now?', ['back' => '/parts/' . $part['id']]) ?>
							<?php endif; ?>
						</td>
					</tr>
				<?php endforeach; ?>
				</tbody>
			</table>
		<?php endif; ?>
	</div>
	<div>
		<h2>Details</h2>
		<dl class="kv">
			<dt>Type</dt><dd><?= e($part['type_name']) ?></dd>
			<?php if ($part['purchased_on']): ?><dt>Purchased</dt><dd><?= e(fmt_date($part['purchased_on'])) ?><?= $part['vendor'] ? ' · ' . e($part['vendor']) : '' ?></dd><?php endif; ?>
			<?php if ($part['cost'] !== null): ?><dt>Cost</dt><dd><?= e(fmt_money($part['cost'])) ?></dd><?php endif; ?>
			<?php if ((float) $part['initial_km'] > 0): ?><dt>Entered with</dt><dd><?= e(dist($part['initial_km'])) ?></dd><?php endif; ?>
			<?php if ($part['retired_reason']): ?><dt>Retired because</dt><dd><?= e($part['retired_reason']) ?></dd><?php endif; ?>
		</dl>
		<?php if ($part['notes']): ?><div class="prose"><?= rich($part['notes']) ?></div><?php endif; ?>
		<?php if ($partnerCategory): ?>
			<h2><?= $partnerCategory === 'wheel' ? 'Wheel' : 'Tire' ?></h2>
			<?php if ($part['mount']): ?>
				<p><?= $partnerCategory === 'wheel' ? 'Mounted on' : 'Carrying' ?> <a class="mono" href="<?= e(url('/parts/' . $part['mount']['partner_id'])) ?>"><?= e($part['mount']['partner_serial']) ?></a><?= $part['mount']['partner_set'] ? ' <span class="muted">(' . e($part['mount']['partner_set']) . ')</span>' : '' ?>
					since <?= e(fmt_dt($part['mount']['since'], null, 'M j, Y')) ?>.
					<?php if (can('garage.edit')): ?><?= post_button('/parts/' . $part['id'] . '/dismount', 'Dismount', 'linkish', 'Take the tire off the wheel now?') ?><?php endif; ?></p>
				<p class="hint">Installing or removing either one on a car does the same to the other.</p>
			<?php else: ?>
				<p class="muted"><?= $partnerCategory === 'wheel' ? 'Not mounted on a wheel.' : 'No tire mounted.' ?></p>
			<?php endif; ?>
			<?php if (can('garage.edit') && !$part['retired_on'] && $mountCandidates): ?>
				<form method="post" action="<?= e(url('/parts/' . $part['id'] . '/mount')) ?>" class="inline-fields">
					<?= csrf_field() ?>
					<div class="field">
						<label for="partner_part_id"><?= $part['mount'] ? 'Move to' : 'Mount on' ?> <?= $partnerCategory === 'wheel' ? 'wheel' : 'tire' ?> (not mounted)</label>
						<select id="partner_part_id" name="partner_part_id"><?php foreach ($mountCandidates as $c): ?><option value="<?= e($c['id']) ?>"><?= e($c['serial']) ?><?= $c['set'] ? ' · ' . e($c['set']['name']) . ($c['set']['slot'] ? ' ' . e($c['set']['slot']) : '') : '' ?></option><?php endforeach; ?></select>
					</div>
					<div class="field tiny"><button type="submit" class="btn">Mount</button></div>
				</form>
			<?php endif; ?>
			<?php if ($mounts): ?>
				<table class="grid">
					<tbody>
					<?php foreach ($mounts as $m): ?>
						<tr><td><a class="mono" href="<?= e(url('/parts/' . $m['partner_id'])) ?>"><?= e($m['partner_serial']) ?></a></td>
							<td class="nowrap small muted"><?= e(fmt_dt($m['mounted_at'], null, 'M j, Y')) ?> – <?= $m['dismounted_at'] ? e(fmt_dt($m['dismounted_at'], null, 'M j, Y')) : 'now' ?></td></tr>
					<?php endforeach; ?>
					</tbody>
				</table>
			<?php endif; ?>
		<?php endif; ?>
		<?php if ($sets): ?>
			<h2>Sets</h2>
			<table class="grid">
				<tbody>
				<?php foreach ($sets as $s): ?>
					<tr><td><a href="<?= e(url('/sets/' . $s['set_id'])) ?>"><?= e($s['name']) ?></a><?= $s['slot'] ? ' · ' . e($s['slot']) : '' ?></td>
						<td class="nowrap small muted"><?= e(fmt_dt($s['joined_at'], null, 'M j, Y')) ?> – <?= $s['left_at'] ? e(fmt_dt($s['left_at'], null, 'M j, Y')) : 'now' ?></td></tr>
				<?php endforeach; ?>
				</tbody>
			</table>
		<?php endif; ?>
	</div>
</div>
