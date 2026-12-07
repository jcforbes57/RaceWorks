<?= partial('settings/_tabs', ['title' => 'Import', 'active' => 'import']) ?>
<p class="lead">Bring in the team spreadsheets. In Google Sheets choose File → Download → Comma-separated values (.csv) on each tab, then upload it here. You'll see a preview before anything is saved.</p>

<form method="post" action="<?= e(url('/import')) ?>" data-rw-native enctype="multipart/form-data" class="resource-form">
	<?= csrf_field() ?>
	<div class="form-grid">
		<div class="field">
			<label for="type">What's in the file</label>
			<select id="type" name="type">
				<?php foreach ($labels as $key => $label): ?><option value="<?= e($key) ?>"<?= $type === $key ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?>
			</select>
		</div>
		<div class="field">
			<label for="csv">CSV file</label>
			<input type="file" id="csv" name="csv" accept=".csv,text/csv">
		</div>
		<div class="field wide">
			<label for="csv_text">…or paste the CSV text</label>
			<textarea id="csv_text" name="csv_text" rows="6" placeholder="Track Name,City,State,Length (Miles)&#10;CMP,Kershaw,SC,2.279"></textarea>
		</div>
	</div>
	<div class="form-actions"><button type="submit" class="btn btn-primary">Preview</button></div>
</form>

<h2>Column headings recognised</h2>
<p class="hint">The first row of the file must be headings. Any order works, and columns that aren't listed are ignored.</p>
<div class="cols-3">
	<?php foreach ($columns as $key => $fields): ?>
		<div>
			<h3><?= e($labels[$key]) ?></h3>
			<ul class="plain small">
				<?php foreach ($fields as $field => $aliases): ?>
					<li><span class="muted"><?= e(str_starts_with($field, 'loyalty:') ? substr($field, 8) : str_replace('_', ' ', $field)) ?>:</span> <?= e(implode(', ', array_slice($aliases, 0, 3))) ?></li>
				<?php endforeach; ?>
			</ul>
		</div>
	<?php endforeach; ?>
</div>
