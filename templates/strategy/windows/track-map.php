<?php
/**
 * Track map: every car on the circuit (public/js/track-map.js).
 */
?>
<?= partial('strategy/_track_map', ['plan' => $plan, 'car' => $entry['race_number'] ?? null, 'window' => 'track-map']) ?>
