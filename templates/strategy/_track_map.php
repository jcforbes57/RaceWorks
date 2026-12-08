<?php
/**
 * The track map panel (public/js/track-map.js): on the run sheet as a
 * collapsible section, and on its own page (/strategy/{id}/map) full size.
 * $plan, $full (the pop-out page), $car (our race number, when there's no
 * live timing to say it), $window (the run sheet's window id, on the sheet),
 * $event (the pop-out page's up-link).
 */
$full = !empty($full);
?>
<link rel="stylesheet" href="<?= e(asset('css/track-map.css')) ?>">
<?php if ($full): ?>
<section class="track-map tm-full" id="track-map" data-url="<?= e('/strategy/' . $plan['id'] . '/map.json') ?>" data-car="<?= e((string) ($car ?? '')) ?>">
	<?= nav_up([[$event['name'], '/events/' . $event['id'] . '/strategy'], [$plan['name'], '/strategy/' . $plan['id']]]) ?>
	<div class="tm-head">
		<h1><?= e($plan['name']) ?> · Track map</h1>
		<span class="tm-status muted small"></span>
		<a class="btn btn-small" href="<?= e(url('/strategy/' . $plan['id'])) ?>">Run sheet</a>
	</div>
<?php else: ?>
<details class="track-map" id="track-map" data-url="<?= e('/strategy/' . $plan['id'] . '/map.json') ?>" data-car="<?= e((string) ($car ?? '')) ?>"<?= empty($window) ? '' : ' data-window="' . e($window) . '"' ?>>
	<summary class="tm-head">
		<h2>Track map</h2>
		<span class="tm-status muted small"></span>
		<a class="btn btn-small tm-pop" href="<?= e(url('/strategy/' . $plan['id'] . '/map')) ?>" target="_blank" rel="noopener">Pop out</a>
	</summary>
<?php endif; ?>
	<div class="tm-classes" role="group" aria-label="Show class" hidden></div>
	<div class="tm-stage">
		<svg class="tm-svg" role="img" aria-label="Track map with cars" hidden></svg>
		<p class="tm-empty empty">Loading the track…</p>
	</div>
	<p class="tm-lane muted small" hidden></p>
	<?php help_begin(); ?>
		<p class="hint">Every car at its place on the track outline.</p>
		<ul>
			<li>Orange: our car. Solid: our class. Faded: other classes.</li>
			<li>Solid dot: GPS. Ours comes from our logger, the field's from Red Mist.</li>
			<li>Dashed dot: estimated from the car's last line crossing and its recent green laps.</li>
			<li>A dashed dot stops just short of the line until the car crosses.</li>
			<li>Square: in the pit lane.</li>
			<li>Car numbers show on hover, and always for us and the cars just ahead and behind in class.</li>
		</ul>
		<p class="tm-notes muted small"></p>
	<?php help_end('track-map-key'); ?>
<?= $full ? '</section>' : '</details>' ?>
<script src="<?= e(asset('js/map-feed.js')) ?>" defer></script>
<script src="<?= e(asset('js/track-map-core.js')) ?>" defer></script>
<script src="<?= e(asset('js/track-map-draw.js')) ?>" defer></script>
<script src="<?= e(asset('js/map-anim-core.js')) ?>" defer></script>
<script src="<?= e(asset('js/map-anim.js')) ?>" defer></script>
<script src="<?= e(asset('js/track-map.js')) ?>" defer></script>
