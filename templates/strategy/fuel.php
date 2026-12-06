<?php
/**
 * Jug weights for a plan. One form per stop, newest first. Typed values are
 * kept on this device until they're saved, so a dropped connection in the
 * pits doesn't lose them (see the script at the bottom).
 */
use RaceWorks\Core\Units;

$fu = fuel_unit();
$edit = can('garage.edit');
$fmtW = fn ($kg) => $kg === null ? '' : rtrim(rtrim(number_format((float) Units::kgTo((float) $kg, $wu), 2, '.', ''), '0'), '.');
$vol = fn (?float $l, string $unit, int $d = 2) => $l === null ? '' : number_format((float) Units::litresTo($l, $unit), $d);
$ordinal = fn (int $n) => $n . ([1 => 'st', 2 => 'nd', 3 => 'rd'][$n % 100 >= 11 && $n % 100 <= 13 ? 0 : $n % 10] ?? 'th');
?>
<div class="page-head">
	<div>
		<div class="crumbs"><a href="<?= e(url('/events/' . $event['id'] . '/strategy')) ?>"><?= e($event['name']) ?></a> / <a href="<?= e(url('/strategy/' . $plan['id'])) ?>"><?= e($plan['name']) ?></a></div>
		<h1>Jug weights</h1>
		<div class="meta">Weights in <?= e($wu) ?><span class="sep">/</span>fuel density <?= e(number_format((float) Units::densityTo($density, $wu), 2)) ?> <?= e(Units::densityLabel($wu)) ?><span class="sep">/</span>stop 1 applies to the 1st pit lap in the lap log, stop 2 to the 2nd…</div>
	</div>
	<div class="actions">
		<a class="btn" href="<?= e(url('/strategy/' . $plan['id'])) ?>">Strategy sheet</a>
		<?php if ($edit && $jugs): ?><?= post_button('/strategy/' . $plan['id'] . '/fuel/new', 'New stop', 'btn btn-primary') ?><?php endif; ?>
	</div>
</div>

<?php if (!$jugs): ?>
	<p class="empty">No fuel jugs registered yet. <?php if ($edit): ?><a href="<?= e(url('/fuel-jugs/new')) ?>">Add your jugs</a> with their number, size and dry weight.<?php endif; ?></p>
<?php elseif (!$stops): ?>
	<p class="empty">No stops yet. Each pit lap on the run sheet adds its stop here by itself; to weigh jugs before the car comes in, tap <strong>New stop</strong>.</p>
<?php endif; ?>

<?php foreach ($stops as $i => $stop): $c = $stop['calc']; $no = (int) $stop['stop_no']; ?>
	<section class="fuel-stop" id="stop-<?= e($stop['id']) ?>">
		<div class="section-head">
			<h2>Stop <?= e($no) ?></h2>
			<div class="actions small">
				<?php if (isset($pitLaps[$no - 1])): ?>
					<span>Applies to lap <?= e($pitLaps[$no - 1]) ?> (<?= e($ordinal($no)) ?> pit stop)</span>
				<?php else: ?>
					<span class="muted">Applies to the <?= e($ordinal($no)) ?> pit stop once it's in the lap log</span>
				<?php endif; ?>
			</div>
		</div>

		<form method="post" action="<?= e(url('/strategy/' . $plan['id'] . '/fuel/' . $stop['id'])) ?>" class="jug-form" data-draft="rw-jugs-<?= e($stop['id']) ?>">
			<?= csrf_field() ?>
			<input type="hidden" name="stop_no" value="<?= e($no) ?>">
			<div class="table-scroll">
			<table class="grid jug-grid">
				<thead><tr>
					<th>Jug</th><th class="num hide-sm">Size</th><th class="num hide-sm">Dry</th>
					<th class="num">Before</th><th class="num">After</th>
					<th class="num hide-sm">In jug <?= e($vu) ?></th><th class="num">Used <?= e($vu) ?></th><?php if ($vu !== $fu): ?><th class="num">Used <?= e($fu) ?></th><?php endif; ?>
					<th></th>
				</tr></thead>
				<tbody>
				<?php foreach ($c['rows'] as $r): $j = $r['jug']; ?>
					<tr class="jug-<?= e($r['state']) ?>">
						<td class="mono"><?= e($j['label']) ?><?php if ($j['serial']): ?><span class="sub"><?= e($j['serial']) ?></span><?php endif; ?></td>
						<td class="num hide-sm"><?= e($vol((float) $j['capacity_l'], $vu, 1)) ?></td>
						<td class="num hide-sm"><?= e($fmtW($j['empty_kg'])) ?></td>
						<td class="num"><input name="w[<?= e($j['id']) ?>][before]" value="<?= e($fmtW($r['before_kg'])) ?>" data-saved="<?= e($fmtW($r['before_kg'])) ?>" inputmode="decimal" autocomplete="off" aria-label="Jug <?= e($j['label']) ?> before"<?= $edit ? '' : ' disabled' ?>></td>
						<td class="num"><input name="w[<?= e($j['id']) ?>][after]" value="<?= e($fmtW($r['after_kg'])) ?>" data-saved="<?= e($fmtW($r['after_kg'])) ?>" inputmode="decimal" autocomplete="off" aria-label="Jug <?= e($j['label']) ?> after"<?= $edit ? '' : ' disabled' ?>></td>
						<td class="num hide-sm"><?= e($vol($r['fuel_before_l'], $vu)) ?></td>
						<td class="num"><?= e($vol($r['used_l'], $vu)) ?><?php if ($r['state'] === 'missing_after'): ?><span class="sub flag-note">no after</span><?php elseif ($r['state'] === 'heavier'): ?><span class="sub flag-note">heavier?</span><?php endif; ?></td>
						<?php if ($vu !== $fu): ?><td class="num"><?= e($vol($r['used_l'], $fu)) ?></td><?php endif; ?>
						<td class="act"><?php if ($edit): ?><button type="button" class="linkish" data-unused title="Not poured: copy before into after">Unused</button><?php endif; ?></td>
					</tr>
				<?php endforeach; ?>
				</tbody>
				<tfoot>
					<tr>
						<td>Total</td><td class="hide-sm"></td><td class="hide-sm"></td>
						<td class="num"><?= e($fmtW($c['before_kg'] ?: null)) ?></td>
						<td class="num"><?= e($fmtW($c['after_kg'] ?: null)) ?></td>
						<td class="hide-sm"></td>
						<td class="num"><?= e($vol($c['used_l'], $vu)) ?></td>
						<?php if ($vu !== $fu): ?><td class="num"><?= e($vol($c['used_l'], $fu)) ?></td><?php endif; ?>
						<td></td>
					</tr>
				</tfoot>
			</table>
			</div>

			<div class="fuel-added<?= $c['complete'] ? ' is-complete' : '' ?>">
				<span class="val"><?= e($vol($c['used_l'], $fu)) ?> <?= e($fu) ?></span>
				<span class="lbl"><?= $c['complete'] ? 'Fuel added: used for this stop on the run sheet' : ($c['weighed'] ? 'Not used yet: finish the after weights' : 'Nothing weighed yet') ?></span>
			</div>
			<?php foreach ($c['problems'] as $problem): ?><p class="flag-note"><?= e($problem) ?></p><?php endforeach; ?>

			<?php if ($edit): ?>
				<div class="form-actions">
					<button type="submit" class="btn btn-primary">Save stop <?= e($no) ?></button>
					<span class="draft-note hint" hidden>Unsaved weights on this device were restored. Save to keep them.</span>
				</div>
			<?php endif; ?>
		</form>
		<?php if ($edit): ?>
			<div class="small stop-delete"><?= post_button('/strategy/' . $plan['id'] . '/fuel/' . $stop['id'] . '/delete', 'Delete stop ' . $no, 'linkish danger', 'Delete stop ' . $no . ' and its weights? Later stops are renumbered.') ?></div>
		<?php endif; ?>
	</section>
<?php endforeach; ?>

<script>
// Unused: copy the before weight into after. Drafts: everything typed is kept
// in this browser until the server has it, so a failed save (no signal at the
// track) can be retried later without re-weighing.
(function () {
	document.querySelectorAll('[data-unused]').forEach(function (btn) {
		btn.addEventListener('click', function () {
			var row = btn.closest('tr');
			var inputs = row.querySelectorAll('input');
			inputs[1].value = inputs[0].value;
			inputs[1].dispatchEvent(new Event('input', { bubbles: true }));
		});
	});
	document.querySelectorAll('form[data-draft]').forEach(function (form) {
		var key = form.getAttribute('data-draft');
		var draft = {};
		try { draft = JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch (e) { draft = {}; }
		var restored = false;
		form.querySelectorAll('input[data-saved]').forEach(function (input) {
			var saved = input.getAttribute('data-saved');
			if (draft[input.name] === undefined || draft[input.name] === saved) {
				delete draft[input.name];
			} else {
				input.value = draft[input.name];
				input.classList.add('is-changed');
				restored = true;
			}
			input.addEventListener('input', function () {
				if (input.value === saved) {
					delete draft[input.name];
					input.classList.remove('is-changed');
				} else {
					draft[input.name] = input.value;
					input.classList.add('is-changed');
				}
				try { localStorage.setItem(key, JSON.stringify(draft)); } catch (e) { /* private mode */ }
			});
		});
		try { localStorage.setItem(key, JSON.stringify(draft)); } catch (e) { /* private mode */ }
		var note = form.querySelector('.draft-note');
		if (restored && note) { note.hidden = false; }
	});
})();
</script>
