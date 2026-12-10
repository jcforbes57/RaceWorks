<?php
/**
 * Driver fuel rates: the form, and the suggested rates from dash readings (public/js/windows/sheet-panels.js). $rateRows: the event's drivers.
 */
?>
<details class="plan-details" id="driver-rates" data-window="driver-rates"<?= $rateRows && array_filter($rateRows, fn ($r) => $r['fuel_green_l'] !== null) ? '' : ' open' ?>>
	<summary>Driver fuel rates (<?= e(fuel_unit()) ?>/lap)</summary>
	<?php help_begin(); ?><p class="hint">Each driver's own lap-time and fuel rates.</p><ul><li>Blank uses the plan's rate.</li><li>Pace laps use the yellow rate.</li><li>Drivers come from the event roster, marked as driving.</li><li>Suggestions come from dash readings. Use puts one in the box.</li><li>Save rates applies it.</li></ul><?php help_end('driver-rates-help'); ?>
	<?php if (!$rateRows): ?>
		<p class="empty">No drivers on this event's roster yet. Add them on the Roster tab with "Driving at this event" ticked.</p>
	<?php else: ?>
		<form method="post" action="<?= e(url('/strategy/' . $plan['id'] . '/drivers')) ?>">
			<?= csrf_field() ?>
			<div class="table-scroll">
			<table class="grid rates-grid">
				<thead><tr><th>Driver</th><th class="num">Green</th><th class="num">Sugg.</th><th class="num">Yellow</th><th class="num">Sugg.</th><th class="num">Fuel save</th></tr></thead>
				<tbody>
				<?php foreach ($rateRows as $r): ?>
					<tr data-rates-key="<?= e($r['id']) ?>">
						<td><?= e(person_name($r, true)) ?></td>
						<?php foreach (['green', 'caution', 'save'] as $k): ?>
							<?php $v = $r['fuel_' . $k . '_l'] !== null ? rtrim(rtrim(number_format((float) \RaceWorks\Core\Units::litresTo((float) $r['fuel_' . $k . '_l'], fuel_unit()), 3, '.', ''), '0'), '.') : ''; ?>
							<td class="num">
								<?php if (can('strategy.edit')): ?>
									<input name="rate[<?= e($r['id']) ?>][<?= $k ?>]" value="<?= e($v) ?>" inputmode="decimal" autocomplete="off" aria-label="<?= e(person_name($r) . ' ' . $k) ?>">
									<?php /* What this page shows: the save keeps a rate someone else changed since (Strategy\SettingsController::saveDrivers). */ ?>
									<input type="hidden" name="rate_base[<?= e($r['id']) ?>][<?= $k ?>]" value="<?= e($v) ?>">
								<?php else: ?>
									<?= e($v) ?>
								<?php endif; ?>
							</td>
							<?php if ($k !== 'save'): ?><td class="num suggest" data-suggest="<?= $k ?>">&mdash;</td><?php endif; ?>
						<?php endforeach; ?>
					</tr>
				<?php endforeach; ?>
				</tbody>
			</table>
			</div>
			<p class="hint">Sugg. is <?= e(fuel_unit()) ?>/lap from dash readings: suggestions only, nothing changes until you save the rates.</p>
			<?php if (can('strategy.edit')): ?><div class="form-actions rw-save-row"><span class="rw-save-status" role="status"></span><button type="submit" class="btn rw-save" data-save-key="driver-rates">Save rates</button></div><?php endif; ?>
		</form>
	<?php endif; ?>
</details>
