<?php
$items = [
	'parts' => ['/garage', 'Parts'],
	'sets' => ['/garage/sets', 'Sets'],
	'types' => ['/garage/types', 'Part types'],
];
?>
<nav class="tabs" aria-label="Garage">
	<?php foreach ($items as $key => [$href, $label]): ?>
		<a href="<?= e(url($href)) ?>"<?= $active === $key ? ' class="active"' : '' ?>><?= e($label) ?></a>
	<?php endforeach; ?>
</nav>
