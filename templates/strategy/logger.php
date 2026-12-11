<?php
/** Logger data for a run sheet: upload a per-lap CSV, pick the session and the columns to show. */
?>
<?= page_head('Logger data', [[$event['name'], '/events/' . $event['id'] . '/schedule'], [$plan['name'], '/strategy/' . $plan['id']]], [
	'meta' => 'Lap statistics from the data system, one row per lap',
]) ?>
<?php if ($error): ?><p class="notice notice-error" role="alert"><?= e($error) ?></p><?php endif; ?>

<?php if (can('strategy.edit')): ?>
	<form method="post" enctype="multipart/form-data" class="inline-fields">
		<?= csrf_field() ?>
		<div class="field"><label for="csv"><?= $row ? 'Replace with a new export' : 'Logger CSV' ?></label><input type="file" id="csv" name="csv" accept=".csv,.txt,text/csv" required></div>
		<div class="field tiny"><button type="submit" class="btn btn-primary">Import</button></div>
	</form>
	<?php help_begin(); ?><p class="hint">Import lap statistics from a logger export (WinDarab, MoTeC i2, AiM …) as CSV.</p><ul><li>First column: the lap number, such as "1 (Out Lap)" or "7".</li><li>Then one column per channel.</li><li>Lap numbers match the run sheet's laps.</li><li>A file with several sessions is split where the lap numbers start again.</li></ul><?php help_end('logger-export-help'); ?>
<?php endif; ?>

<?php if ($row || $live): ?>
	<h2><?= e($row ? $row['source_name'] : \RaceWorks\Telemetry\Fill::LOGGER_SOURCE) ?></h2>
	<?php if ($row): ?><p><a class="btn" href="<?= e(url('/strategy/' . $plan['id'] . '/report')) ?>">Data report</a></p><?php endif; ?>
	<?php if ($row && can('strategy.edit')): ?>
		<p class="hint">This import is what the lap table shows. <?= post_button('/strategy/' . $plan['id'] . '/logger/delete', 'Delete the import', 'linkish danger', 'Delete this import? Live telemetry channels (if the car sends any) take its place.') ?></p>
	<?php elseif (!$row): ?>
		<p class="hint">Channels from the car's live telemetry: each lap's average, minimum and maximum.</p>
	<?php endif; ?>
	<form method="post">
		<?= csrf_field() ?>
		<?php if (count($blocks) > 1): ?>
			<fieldset class="logger-blocks">
				<legend>Which session is this run sheet?</legend>
				<?php foreach ($blocks as $i => $b): $laps = array_filter(array_column($b, 'lap'), fn ($x) => $x !== null); ?>
					<label class="check"><input type="radio" name="block" value="<?= $i ?>"<?= (int) $meta['block'] === $i ? ' checked' : '' ?>>
						Session <?= $i + 1 ?>: <?= e(count($b)) ?> rows, laps <?= e($laps ? min($laps) . '–' . max($laps) : '—') ?><?= $b[0]['label'] !== '' ? ' (starts "' . e($b[0]['label']) . '")' : '' ?></label>
				<?php endforeach; ?>
			</fieldset>
		<?php endif; ?>
		<fieldset class="logger-columns">
			<legend>Show as lap table columns (up to 12)</legend>
			<?php foreach ($meta['columns'] as $c): ?>
				<label class="check"><input type="checkbox" name="show[]" value="<?= e($c) ?>"<?= in_array($c, $shown, true) ? ' checked' : '' ?>> <?= e($c) ?></label>
			<?php endforeach; ?>
		</fieldset>
		<?php if (can('strategy.edit')): ?><div class="form-actions"><button type="submit" class="btn btn-primary">Save</button></div><?php endif; ?>
	</form>
<?php endif; ?>
<script src="<?= e(asset('js/rw-help.js')) ?>" defer></script>
