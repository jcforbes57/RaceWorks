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
if (can('strategy.edit')) {
	$tabs['reports'] = ['/settings/reports', 'Reports'];
}
if (can('garage.edit')) {
	$tabs['types'] = ['/parts/types', 'Part types'];
}
$tabs['history'] = ['/settings/history', 'Change log'];
if (can('import.run')) {
	$tabs['import'] = ['/import', 'Import'];
}
?>
<?= page_head($title, [], ['eyebrow' => 'Settings']) ?>
<?= section_tabs($tabs, $active, 'Settings') ?>
