<?php
/**
 * Forecast for each day of the event, in the team doc (DocController::data).
 * Open-Meteo forecasts 16 days ahead; days further out say when theirs appears.
 */
use RaceWorks\Weather;

$days = $days ?? [];
$zone = $event['zone'];
$unit = '°' . temp_unit();
$local = fn ($ts, string $f) => \RaceWorks\Core\Time::local(gmdate('Y-m-d H:i:s', (int) $ts), $zone, $f);
?>
<?php if (!$days): ?>
	<?php if ($event['track'] && trim((string) $event['track']['city']) === '' && $event['track']['latitude'] === null): ?>
		<p class="doc-note">Add the track's city (or coordinates) for a forecast.</p>
	<?php endif; ?>
<?php elseif (!array_filter($days)): ?>
	<p class="doc-note">The forecast appears here from <?= e(date('F j', strtotime(array_key_first($days)) - Weather::DAYS_AHEAD * 86400)) ?>, <?= Weather::DAYS_AHEAD ?> days before the event.</p>
<?php else: ?>
	<table class="doc-forecast">
		<thead><tr><th>Day</th><th></th><th>Forecast</th><th>High / low</th><th>Rain</th><th>Wind</th><th>Sun</th></tr></thead>
		<tbody>
		<?php foreach ($days as $date => $d): ?>
			<tr>
				<td class="nowrap"><?= e(date('D M j', strtotime($date))) ?></td>
				<?php if ($d): ?>
					<td><img src="<?= e(asset('img/weather/' . $d['icon'] . '.svg')) ?>" alt="" width="32" height="32"></td>
					<td><?= e($d['label']) ?></td>
					<td class="nowrap"><?= e(temperature($d['max_c'])) ?> / <?= e(temperature($d['min_c'])) ?><?= e($unit) ?></td>
					<td><?= e((int) $d['rain_pct']) ?>%</td>
					<td class="nowrap"><?= e(Weather::compass($d['wind_deg'])) ?> <?= e(Weather::wind($d['wind_kmh'])) ?></td>
					<td class="nowrap"><?= e($local($d['sunrise'], 'g:i A')) ?> – <?= e($local($d['sunset'], 'g:i A')) ?></td>
				<?php else: ?>
					<td></td><td colspan="5" class="doc-note">Forecast from <?= e(date('M j', strtotime($date) - Weather::DAYS_AHEAD * 86400)) ?></td>
				<?php endif; ?>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
	<p class="doc-note">Forecast for <?= e($event['track']['name']) ?> from Open-Meteo, <?= e(\RaceWorks\Core\Time::local(\RaceWorks\Core\Time::nowUtc(), $zone, 'M j g:i A T')) ?>. Wind is where it blows from, at its strongest that day.</p>
<?php endif; ?>
