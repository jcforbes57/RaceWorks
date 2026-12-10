<?php
/**
 * Tabs shared by the Tracks and Series lists. Both are reference data that
 * events point at, so they live side by side under the Tracks menu item.
 * Pass $active: 'tracks' or 'series'.
 */
?>
<?= section_tabs([
	'tracks' => ['/tracks', 'Tracks'],
	'series' => ['/series', 'Series'],
], $active, 'Tracks and series') ?>
