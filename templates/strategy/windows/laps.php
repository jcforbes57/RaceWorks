<?php
/**
 * Lap list: the lap table and the lap entry form under it (strategy.js, inline-edit.js). $fuel: the fuel unit.
 */
?>
<div class="sheet-wrap" data-window="laps">
	<table class="sheet" id="sheet">
		<thead><tr id="sheet-head"></tr></thead>
		<tbody id="sheet-body"></tbody>
	</table>
</div>
<form class="lap-entry" id="lap-entry" hidden autocomplete="off" data-window-part="laps">
	<div class="field">
		<label>Flag</label>
		<div class="flag-picker" role="group" aria-label="Flag">
			<?php foreach (['G' => 'Green (key g)', 'Y' => 'Yellow (key y)', 'GY' => 'Green, then yellow', 'YG' => 'Yellow, then green', 'R' => 'Red flag: session stopped (key r)', 'B' => 'Black flag: every car to the pits (key b)', 'P' => 'Pace lap (key p)'] as $flag => $title): ?>
				<button type="button" data-flag="<?= e($flag) ?>" title="<?= e($title) ?>" aria-pressed="<?= $flag === 'G' ? 'true' : 'false' ?>"><?= e($flag) ?></button>
			<?php endforeach; ?>
		</div>
	</div>
	<div class="field">
		<label>Mode</label>
		<div class="flag-picker">
			<button type="button" id="f-fs" class="fs-toggle" aria-pressed="false" title="Fuel save: uses the driver's fuel-save rate. Stays on until switched off. Key: f">FS</button>
		</div>
	</div>
	<div class="field">
		<label for="f-driver">Driver</label>
		<select id="f-driver" name="driver"></select>
	</div>
	<div class="field f-time">
		<label for="f-lap">Lap time</label>
		<input id="f-lap" name="lap" inputmode="decimal" placeholder="1:35.500" title="1:35.500, or on a phone 1.35.500 (dots stand in for the colon). Type g, y or p here to switch the flag">
	</div>
	<div class="field">
		<label class="check"><input type="checkbox" id="f-pit" name="pit"> Pit stop</label>
	</div>
	<div class="field pit-only" hidden>
		<label class="check" title="The car left with a full tank: fuel added is kept for information and the sheet runs from the plan's usable capacity"><input type="checkbox" id="f-full" name="full" checked> Full tank</label>
	</div>
	<div class="field f-num pit-only" hidden>
		<label for="f-incar">In car after (<?= e($fuel) ?>)</label>
		<input id="f-incar" name="incar" inputmode="decimal">
	</div>
	<div class="field f-num pit-only" hidden>
		<label for="f-added">Added (<?= e($fuel) ?>)</label>
		<input id="f-added" name="added" inputmode="decimal">
	</div>
	<div class="field f-num pit-only" hidden>
		<label for="f-plugged">Plugged (s)</label>
		<input id="f-plugged" name="plugged" inputmode="decimal">
	</div>
	<div class="field pit-only f-tireset" hidden>
		<label for="f-tireset">Tires</label>
		<select id="f-tireset"></select>
	</div>
	<div class="field pit-only f-corners" id="f-corners" hidden></div>
	<div class="field f-num">
		<label for="f-dash" title="The number on the car's dash: as the dash shows, since the driver's reset">Dash used (<?= e($fuel) ?>)</label>
		<input id="f-dash" name="dash" inputmode="decimal" placeholder="dash" aria-describedby="f-dash-hint" title="The number on the car's dash: as the dash shows, since the driver's reset. The sheet's Used dash column shows it from the line after the fill, so the two differ.">
		<span id="f-dash-hint" hidden>As the dash shows, since the driver's reset.</span>
	</div>
	<div class="field f-notes">
		<label for="f-notes">Notes</label>
		<input id="f-notes" name="notes" maxlength="255">
	</div>
	<div class="field">
		<button type="submit" class="btn btn-primary" id="f-submit">Add lap</button>
		<button type="button" class="btn btn-danger" id="f-delete" hidden>Delete</button>
		<button type="button" class="btn" id="f-cancel" hidden>Cancel</button>
	</div>
	<p class="field-error" id="f-error" hidden></p>
</form>
