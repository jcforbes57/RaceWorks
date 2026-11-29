<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<title><?= e($setup['nickname'] . ' · ' . $setup['name']) ?> · Setup</title>
	<link rel="stylesheet" href="<?= e(asset('css/rw.css')) ?>">
</head>
<body class="doc-body">
	<div class="doc-print-bar no-print">
		<button type="button" class="btn btn-primary" onclick="window.print()">Print / Save as PDF</button>
	</div>
	<article class="doc-paper setup-paper">
		<div class="doc-banner">
			<div><strong><?= e($team['name'] ?? '') ?></strong></div>
			<div class="doc-title">
				<strong><?= e($setup['nickname']) ?> — <?= e($setup['name']) ?></strong>
				<div><?= e(trim($setup['year'] . ' ' . $setup['make'] . ' ' . $setup['model'])) ?></div>
				<div><?= e(fmt_dt($setup['created_at'], null, 'M j, Y g:i A')) ?><?= $setup['event_name'] ? ' · ' . e($setup['event_name']) : '' ?></div>
			</div>
			<div></div>
		</div>
		<?= partial('setups/_sheet', ['sections' => $sections, 'values' => $values]) ?>
		<?php if ($setup['notes']): ?><h3>Notes</h3><div class="doc-text"><?= rich($setup['notes']) ?></div><?php endif; ?>
		<p class="doc-foot">RaceWorks · <?= e($setup['template_name']) ?></p>
	</article>
</body>
</html>
