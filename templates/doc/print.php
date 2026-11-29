<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<meta name="robots" content="noindex, nofollow">
	<title><?= e($title) ?> · Team doc</title>
	<link rel="stylesheet" href="<?= e(asset('css/rw.css')) ?>">
</head>
<body class="doc-body">
	<div class="doc-print-bar no-print">
		<button type="button" class="btn btn-primary" onclick="window.print()">Print / Save as PDF</button>
		<span class="hint">In the print dialog choose "Save as PDF" to make a file.</span>
	</div>
	<?= $doc ?>
</body>
</html>
