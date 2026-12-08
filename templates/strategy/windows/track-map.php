<?php
/**
 * Track map: every car on the circuit (public/js/track-map.js).
 * $screen: on the control screen, whose window header pops a window out, so the map has no link of its own.
 */
?>
<?= partial('strategy/_track_map', ['plan' => $plan, 'car' => $entry['race_number'] ?? null, 'window' => 'track-map', 'popLink' => empty($screen)]) ?>
