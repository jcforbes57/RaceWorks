<?php
/** Plan the weekend: one row per session makes the run sheets (Strategy\WeekendController::weekend). */
?>
<?= page_head('Plan the weekend', [['Events', '/events'], [$event['name'], '/events/' . $event['id']], ['Run sheets', '/events/' . $event['id'] . '/strategy']], [
	'meta' => 'One row per session; a new row appears as you name each one. Times are track time (' . e($zone) . ').',
]) ?>
<?php if ($errors): ?><div class="notice notice-error" role="alert"><?php foreach ($errors as $m): ?><div><?= e($m) ?></div><?php endforeach; ?></div><?php endif; ?>
<?php if ($existing): ?>
	<p class="hint">Already made: <?= e(implode(', ', array_map(fn ($p) => $p['name'], $existing))) ?>. Rows here are added as new run sheets.</p>
<?php endif; ?>

<form method="post" class="weekend-form">
	<?= csrf_field() ?>
	<div class="inline-fields">
		<div class="field">
			<label for="entry_id">Car</label>
			<select id="entry_id" name="entry_id"><option value="">—</option><?php foreach ($entries as $id => $label): ?><option value="<?= e($id) ?>"<?= $basics['entry_id'] === $id ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?></select>
		</div>
		<div class="field tiny"><label for="tank">Tank (<?= e(fuel_unit()) ?>)</label><input id="tank" name="tank" inputmode="decimal" value="<?= e($basics['tank']) ?>"></div>
		<div class="field tiny"><label for="rate">Fuel per lap (<?= e(fuel_unit()) ?>)</label><input id="rate" name="rate" inputmode="decimal" value="<?= e($basics['rate']) ?>"></div>
		<div class="field tiny"><label for="lap">Regular lap</label><input id="lap" name="lap" inputmode="decimal" placeholder="2:13.0" value="<?= e($basics['lap']) ?>"></div>
	</div>
	<?php help_begin(); ?><p class="hint">Each session copies its settings from this event's latest run sheet.</p><ul><li>Copied: reserve, stint rules, tire pressure settings, transit fuel.</li></ul><?php help_end('weekend-copy-help'); ?>

	<div class="table-scroll">
	<table class="grid weekend-grid">
		<thead><tr><th>Session</th><th>Mode</th><th>Day</th><th>Start</th><th>Pre-grid closes</th><th>Length</th><th>Tire set</th><th class="act"></th></tr></thead>
		<tbody id="weekend-rows">
		<?php foreach ($rows as $i => $r): ?>
			<tr>
				<td><input name="s[<?= $i ?>][name]" maxlength="80" value="<?= e($r['name'] ?? '') ?>" placeholder="FP3" aria-label="Session name"></td>
				<td><select name="s[<?= $i ?>][mode]" aria-label="Mode"><?php foreach ($modes as $k => $label): ?><option value="<?= e($k) ?>"<?= ($r['mode'] ?? '') === $k ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?></select></td>
				<td><select name="s[<?= $i ?>][date]" aria-label="Day"><?php foreach ($dates as $d => $label): ?><option value="<?= e($d) ?>"<?= ($r['date'] ?? '') === $d ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?></select></td>
				<td><input type="time" name="s[<?= $i ?>][start]" value="<?= e($r['start'] ?? '') ?>" aria-label="Start time"></td>
				<td><input type="time" name="s[<?= $i ?>][pregrid]" value="<?= e($r['pregrid'] ?? '') ?>" aria-label="Pre-grid closes"></td>
				<td><input name="s[<?= $i ?>][length]" inputmode="decimal" placeholder="0:30:00" value="<?= e($r['length'] ?? '') ?>" aria-label="Length"></td>
				<td><select name="s[<?= $i ?>][set]" aria-label="Tire set"><option value="">—</option><?php foreach ($sets as $id => $name): ?><option value="<?= e($id) ?>"<?= ($r['set'] ?? '') === $id ? ' selected' : '' ?>><?= e($name) ?></option><?php endforeach; ?></select></td>
				<td class="act"><button type="button" class="linkish danger weekend-remove" aria-label="Remove this session" title="Remove">×</button></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
	</div>
	<p><button type="button" class="btn" id="weekend-add">+ Add session</button></p>
	<div class="form-actions">
		<button type="submit" class="btn btn-primary">Make run sheets</button>
		<a class="btn" href="<?= e(url('/events/' . $event['id'] . '/strategy')) ?>">Cancel</a>
	</div>
</form>
<script src="<?= e(asset('js/rw-help.js')) ?>" defer></script>
<script src="<?= e(asset('js/weekend.js')) ?>" defer></script>
