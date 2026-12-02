<?php
/**
 * The team doc, modelled on the hand-made "Team Itinerary" PDF:
 * banner, highlights, team & car info, attire, weather, travel, lodging,
 * track info, schedule, food. Sections with nothing in them are left out.
 * In print, each section starts a new page and repeats the banner.
 */
$z = $event['zone'];
$track = $event['track'];
$layout = $event['layout'];
$series = $event['series'];
$teamName = $team['name'] ?? '';
$teamShort = $team['short_name'] ?: $teamName;
$location = $track ? trim(($track['city'] ?? '') . ($track['state'] ? ', ' . $track['state'] : '')) : '';
$tbd = '<span class="doc-tbd">TBD</span>';
$slots = ['breakfast' => 'Breakfast', 'lunch' => 'Lunch', 'dinner' => 'Dinner', 'snacks' => 'Snacks'];

$banner = function (bool $repeat) use ($event, $track, $series, $team, $location) {
	ob_start(); ?>
	<div class="doc-banner<?= $repeat ? ' repeat' : '' ?>">
		<div><?php if (!empty($series['logo_url'])): ?><img src="<?= e(media_url($series['logo_url'])) ?>" alt="<?= e($series['name']) ?>"><?php elseif (!empty($track['logo_url'])): ?><img src="<?= e(media_url($track['logo_url'])) ?>" alt="<?= e($track['name']) ?>"><?php endif; ?></div>
		<div class="doc-title">
			<strong><?= e($event['name']) ?></strong>
			<?php if ($track): ?><div><?= e($track['name']) ?></div><?php endif; ?>
			<div><?= e($location) ?><?= $location ? ' &nbsp; ' : '' ?><?= e(fmt_date_range($event['start_date'], $event['end_date'])) ?></div>
		</div>
		<div><?php if (!empty($team['logo_url'])): ?><img src="<?= e(media_url($team['logo_url'])) ?>" alt="<?= e($team['name']) ?>"><?php endif; ?></div>
	</div>
	<?php return ob_get_clean();
};

$sections = [];
$sections['team'] = 'Team, Drivers, Car Data & Event Info';
if (!empty($blocks['attire']) || !empty($blocks['safety'])) {
	$sections['attire'] = 'Attire';
}
$forecastDays ??= [];
$hasWeather = !empty($blocks['weather']) || $forecastDays;
if ($hasWeather) {
	$sections['weather'] = $blocks['weather']['title'] ?? 'Weather';
}
if ($travel || !empty($blocks['travel'])) {
	$sections['travel'] = 'Travel';
}
if ($lodgings) {
	$sections['lodging'] = 'Accommodations';
}
if ($track) {
	$sections['track'] = 'Track Info';
}
$sections['schedule'] = 'Schedule';
if ($mealGrid || !empty($blocks['food'])) {
	$sections['food'] = 'Food';
}
if (!empty($blocks['general'])) {
	$sections['general'] = $blocks['general']['title'];
}
?>
<article class="doc-paper">
	<?= $banner(false) ?>
	<h1><?= e($teamShort) ?> Team Itinerary</h1>

	<nav class="doc-contents">
		<h3>Contents</h3>
		<ol>
			<?php foreach ($sections as $key => $label): ?><li><a href="#doc-<?= e($key) ?>"><?= e($label) ?></a></li><?php endforeach; ?>
		</ol>
	</nav>

	<?php if ($event['highlights']): ?>
		<h2>Highlights</h2>
		<div class="doc-highlights"><?= rich($event['highlights']) ?></div>
	<?php endif; ?>

	<!-- Team, drivers, car data -->
	<section class="doc-section" id="doc-team">
		<?= $banner(true) ?>
		<h2><?= e($sections['team']) ?></h2>
		<?php if ($roster): ?>
			<table class="doc-table">
				<thead><tr><th>Position</th><th>Name</th><th>Phone</th><th>Email</th><th>Pit Duty</th></tr></thead>
				<tbody>
				<?php foreach ($roster as $r): ?>
					<tr>
						<td><?= e($r['position'] ?: ($r['is_driver'] ? 'Driver' : '')) ?></td>
						<td><?= e(person_name($r)) ?></td>
						<td class="nowrap"><?= e($r['phone']) ?></td>
						<td><?= e($r['email']) ?></td>
						<td><?= $r['pit_duty'] ? e($r['pit_duty']) : $tbd ?></td>
					</tr>
				<?php endforeach; ?>
				</tbody>
			</table>
		<?php else: ?>
			<p>Roster <?= $tbd ?></p>
		<?php endif; ?>

		<?php foreach ($entries as $en): ?>
			<div class="doc-two">
				<div class="doc-facts">
					<div><span>Class</span> – <?= $en['class_name'] ? e($en['class_name']) : $tbd ?></div>
					<div><span>Number</span> – <?= $en['race_number'] ? '#' . e($en['race_number']) : $tbd ?></div>
					<div><span>Garage</span> – <?= $en['garage'] ? e($en['garage']) : $tbd ?></div>
				</div>
				<div>
					<strong><?= e(trim($en['year'] . ' ' . $en['make'] . ' ' . $en['model'])) ?></strong> <span>(<?= e($en['nickname']) ?>)</span>
					<?php if ($en['photo_url']): ?><img class="doc-img" src="<?= e(media_url($en['photo_url'])) ?>" alt="<?= e($en['nickname']) ?>"><?php endif; ?>
				</div>
			</div>
		<?php endforeach; ?>

		<?php if ($links || $series): ?>
			<div class="doc-links">
				<?php if ($series && $series['website_url']): ?><p>Series Website: <a href="<?= e($series['website_url']) ?>"><?= e($series['name']) ?></a></p><?php endif; ?>
				<?php if ($series && $series['rulebook_url']): ?><p>Series Rule Book: <a href="<?= e(media_url($series['rulebook_url'])) ?>"><?= e($series['short_name'] ?: $series['name']) ?> Rule Book</a></p><?php endif; ?>
				<?php foreach ($links as $l): ?>
					<p><?= e($l['label']) ?>: <a href="<?= e($l['url']) ?>"><?= e($l['link_text'] ?: $l['url']) ?></a></p>
				<?php endforeach; ?>
			</div>
		<?php endif; ?>
	</section>

	<?php if (isset($sections['attire'])): ?>
		<section class="doc-section" id="doc-attire">
			<?= $banner(true) ?>
			<?php if (!empty($blocks['attire'])): ?>
				<h2><?= e($blocks['attire']['title']) ?></h2>
				<div class="doc-text"><?= rich($blocks['attire']['body']) ?></div>
			<?php endif; ?>
			<?php if (!empty($blocks['safety'])): ?>
				<h3><?= e($blocks['safety']['title']) ?></h3>
				<div class="doc-text"><?= rich($blocks['safety']['body']) ?></div>
			<?php endif; ?>
			<?php if ($hasWeather): ?>
				<h2 id="doc-weather"><?= e($sections['weather']) ?></h2>
				<?= partial('doc/_forecast', ['days' => $forecastDays, 'event' => $event]) ?>
				<?php if (!empty($blocks['weather'])): ?><div class="doc-text"><?= rich($blocks['weather']['body']) ?></div><?php endif; ?>
			<?php endif; ?>
		</section>
	<?php elseif ($hasWeather): ?>
		<section class="doc-section" id="doc-weather">
			<?= $banner(true) ?>
			<h2><?= e($sections['weather']) ?></h2>
			<?= partial('doc/_forecast', ['days' => $forecastDays, 'event' => $event]) ?>
			<?php if (!empty($blocks['weather'])): ?><div class="doc-text"><?= rich($blocks['weather']['body']) ?></div><?php endif; ?>
		</section>
	<?php endif; ?>

	<?php if (isset($sections['travel'])): ?>
		<section class="doc-section" id="doc-travel">
			<?= $banner(true) ?>
			<h2>Travel</h2>
			<?php if (!empty($blocks['travel'])): ?><div class="doc-text"><?= rich($blocks['travel']['body']) ?></div><?php endif; ?>
			<?php foreach ($travel as $t): ?>
				<h3><?= e($t['title']) ?> <?= $t['is_tbd'] ? $tbd : '' ?></h3>
				<ul class="doc-items">
					<?php if ($t['people_text']): ?><li>Who: <?= e($t['people_text']) ?></li><?php endif; ?>
					<?php if ($t['from_place'] || $t['to_place']): ?><li><?= e($t['from_place']) ?> → <?= e($t['to_place']) ?><?= $t['distance_km'] ? ' · ' . e(dist($t['distance_km'], 0)) : '' ?></li><?php endif; ?>
					<?php if ($t['depart_at']): ?><li>Departs <?= e(fmt_dt($t['depart_at'], $z, 'D M j, g:i A T')) ?></li><?php endif; ?>
					<?php if ($t['arrive_at']): ?><li>Arrives <?= e(fmt_dt($t['arrive_at'], $z, 'D M j, g:i A T')) ?></li><?php endif; ?>
					<?php if ($t['carrier'] || $t['reference']): ?><li><?= e(trim($t['carrier'] . ' ' . $t['reference'])) ?></li><?php endif; ?>
				</ul>
				<?php if ($t['notes']): ?><div class="doc-text"><?= rich($t['notes']) ?></div><?php endif; ?>
			<?php endforeach; ?>
		</section>
	<?php endif; ?>

	<?php if (isset($sections['lodging'])): ?>
		<section class="doc-section" id="doc-lodging">
			<?= $banner(true) ?>
			<h2>Accommodations</h2>
			<?php foreach ($lodgings as $l): ?>
				<div class="doc-two">
					<div>
						<h3><?= e($l['name']) ?> <?= $l['is_tbd'] ? $tbd : '' ?></h3>
						<?php if ($l['drive_minutes_to_track']): ?><p><strong><?= e(ucfirst($l['kind'] === 'rental' ? 'Rental' : $l['kind'])) ?> — <?= e($l['drive_minutes_to_track']) ?> min from track</strong></p><?php endif; ?>
						<?php if ($l['address']): ?><p><strong><?= e($l['address']) ?></strong></p><?php endif; ?>
						<?php if ($l['check_in_at']): ?><p>Check-in: <?= e(fmt_dt($l['check_in_at'], $z, 'D M j, g:i A')) ?></p><?php endif; ?>
						<?php if ($l['check_out_at']): ?><p>Check-out: <?= e(fmt_dt($l['check_out_at'], $z, 'D M j, g:i A')) ?></p><?php endif; ?>
						<?php if ($l['notes']): ?><div class="doc-text"><?= rich($l['notes']) ?></div><?php endif; ?>
						<?php if (!empty($guestsBy[$l['id']])): ?>
							<table class="doc-table">
								<thead><tr><th>Room</th><th>Name</th></tr></thead>
								<tbody>
								<?php foreach ($guestsBy[$l['id']] as $g): ?><tr><td><?= e($g['room']) ?></td><td><?= e(person_name($g)) ?></td></tr><?php endforeach; ?>
								</tbody>
							</table>
						<?php endif; ?>
					</div>
					<div><?php if ($l['photo_url']): ?><img class="doc-img" src="<?= e(media_url($l['photo_url'])) ?>" alt="<?= e($l['name']) ?>"><?php endif; ?></div>
				</div>
			<?php endforeach; ?>
		</section>
	<?php endif; ?>

	<?php if (isset($sections['track'])): ?>
		<section class="doc-section" id="doc-track">
			<?= $banner(true) ?>
			<h2>Track Info</h2>
			<?php if ($track['website_url']): ?><p><a href="<?= e($track['website_url']) ?>"><?= e($track['website_url']) ?></a></p><?php endif; ?>
			<?php if ($layout): ?>
				<p><strong><?= e($layout['name']) ?>: <?= e(dist($layout['length_km'], 3)) ?><?= $layout['turns'] ? ' – ' . e($layout['turns']) . ' turns' : '' ?><?= $layout['direction'] ? ' – ' . ($layout['direction'] === 'cw' ? 'Clockwise' : 'Counter-clockwise') : '' ?></strong></p>
			<?php endif; ?>
			<?php if ($track['address']): ?><p><?= e($track['address']) ?><?= $location ? ', ' . e($location) : '' ?></p><?php endif; ?>
			<?php $map = !empty($layout['map_url']) ? $layout['map_url'] : $track['map_url']; ?>
			<?php if ($map): ?><img class="doc-img" src="<?= e(media_url($map)) ?>" alt="Track map"><?php endif; ?>
			<?php if ($track['paddock_map_url']): ?><img class="doc-img" src="<?= e(media_url($track['paddock_map_url'])) ?>" alt="Paddock map"><?php endif; ?>
			<?php if ($track['notes']): ?><div class="doc-text"><?= rich($track['notes']) ?></div><?php endif; ?>
		</section>
	<?php endif; ?>

	<section class="doc-section" id="doc-schedule">
		<?= $banner(true) ?>
		<h2>Schedule</h2>
		<?php foreach ($dates as $date => $label): ?>
			<?php $day = $days[$date] ?? null; ?>
			<div class="doc-day"><?= e(date('l - F j', strtotime($date))) ?><?= $day && $day['title'] !== '' ? ' - ' . e($day['title']) : '' ?></div>
			<?php if (!empty($scheduleByDate[$date])): ?>
				<ul class="doc-items">
					<?php foreach ($scheduleByDate[$date] as $item): ?>
						<li<?= $item['is_highlight'] ? ' class="hl"' : '' ?>><?= e(fmt_dt($item['starts_at'], $z, 'g:i A')) ?><?= $item['ends_at'] ? ' – ' . e(fmt_dt($item['ends_at'], $z, 'g:i A')) : '' ?> – <?= e($item['title']) ?><?= $item['location'] ? ' – (' . e($item['location']) . ')' : '' ?></li>
					<?php endforeach; ?>
				</ul>
			<?php endif; ?>
		<?php endforeach; ?>
	</section>

	<?php if (isset($sections['food'])): ?>
		<section class="doc-section" id="doc-food">
			<?= $banner(true) ?>
			<h2>Food</h2>
			<?php if (!empty($blocks['food'])): ?><div class="doc-text"><?= rich($blocks['food']['body']) ?></div><?php endif; ?>
			<?php foreach ($dates as $date => $label): ?>
				<?php if (empty($mealGrid[$date])) { continue; } $day = $days[$date] ?? null; ?>
				<div class="doc-day"><?= e(date('l - F j', strtotime($date))) ?><?= $day && $day['title'] !== '' ? ' - ' . e($day['title']) : '' ?></div>
				<div class="doc-meals">
					<?php foreach ($slots as $slot => $slotLabel): ?>
						<?php if (empty($mealGrid[$date][$slot])) { continue; } $m = $mealGrid[$date][$slot]; ?>
						<div><?= e($slotLabel) ?> – <?= $m['time_text'] ? e($m['time_text']) . ' – ' : '' ?><?= $m['description'] ? e($m['description']) : '' ?><?= $m['location'] ? ' (' . e($m['location']) . ')' : '' ?><?= ($m['is_tbd'] || !$m['description']) ? ' ' . $tbd : '' ?></div>
					<?php endforeach; ?>
				</div>
			<?php endforeach; ?>
		</section>
	<?php endif; ?>

	<?php if (!empty($blocks['general'])): ?>
		<section class="doc-section" id="doc-general">
			<?= $banner(true) ?>
			<h2><?= e($blocks['general']['title']) ?></h2>
			<div class="doc-text"><?= rich($blocks['general']['body']) ?></div>
		</section>
	<?php endif; ?>

	<p class="doc-foot">Generated by RaceWorks <?= e(fmt_dt(gmdate('Y-m-d H:i:s'), null, 'M j, Y g:i A T')) ?></p>
</article>
