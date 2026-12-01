<?php
$tabs = [];
if (can('team.manage')) {
	$tabs['team'] = ['/settings', 'Team'];
	$tabs['members'] = ['/settings/members', 'Members'];
	$tabs['telemetry'] = ['/settings/telemetry', 'Telemetry'];
}
if (can('logistics.edit')) {
	$tabs['blocks'] = ['/settings/blocks', 'Doc text'];
}
if (can('garage.edit')) {
	$tabs['types'] = ['/garage/types', 'Part types'];
}
$tabs['history'] = ['/settings/history', 'Change log'];
if (can('import.run')) {
	$tabs['import'] = ['/import', 'Import'];
}
?>
<div class="page-head"><div><div class="eyebrow">Settings</div><h1><?= e($title) ?></h1></div></div>
<nav class="tabs" aria-label="Settings">
	<?php foreach ($tabs as $key => [$href, $label]): ?>
		<a href="<?= e(url($href)) ?>"<?= $active === $key ? ' class="active"' : '' ?>><?= e($label) ?></a>
	<?php endforeach; ?>
</nav>
