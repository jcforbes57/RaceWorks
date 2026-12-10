<?php
/**
 * The debrief: the event on one page. Event-wide notes first (notes not tied
 * to a session), then each session in order: who drove, their laps and best
 * lap, our best against the class best, the run sheet's own notes (its
 * settings' Notes box) and lap notes, and the
 * notes written about that session. Printable.
 */
$base = '/events/' . $event['id'];
$zone = $event['zone'];
$next = $base . '/debrief';
$eventNotes = array_values(array_filter($notes, fn ($n) => $n['plan_id'] === null));
$byPlan = [];
foreach ($notes as $n) {
	if ($n['plan_id'] !== null) {
		$byPlan[$n['plan_id']][] = $n;
	}
}
$open = count(array_filter($notes, fn ($n) => $n['reviewed_at'] === null));
$totalLaps = array_sum(array_map(fn ($s) => $s['figures']['overall']['laps'] ?? 0, $sessions));
$modes = ['practice' => 'Practice', 'qualifying' => 'Qualifying', 'race' => 'Race'];
$t = fn (?int $ms) => $ms === null ? '—' : fmt_ms($ms);
?>
<h1 class="print-only"><?= e($event['name']) ?> · Debrief</h1>
<div class="section-head">
	<h2>Debrief</h2>
	<div class="actions no-print">
		<?php if (can('notes.add')): ?><a href="<?= e(url($base . '/notes')) ?>">+ Add a note</a> · <?php endif; ?>
		<a href="#" onclick="window.print(); return false;">Print</a>
	</div>
</div>
<p class="debrief-summary">
	<?= e(plural(count($sessions), 'session')) ?> · <?= e(plural($totalLaps, 'lap')) ?> ·
	<?= e(plural(count($notes), 'note')) ?><?= $open ? ', <strong>' . e($open) . ' not reviewed</strong>' : '' ?>
</p>

<section class="debrief-block">
	<h3>Event notes</h3>
	<?php if (!$eventNotes): ?>
		<p class="empty">No event-wide notes<?= $notes ? ' (session notes are under each session)' : '' ?>.</p>
	<?php else: ?>
		<?= partial('events/_note_list', ['notes' => $eventNotes, 'event' => $event, 'next' => $next]) ?>
	<?php endif; ?>
</section>

<?php if (!$sessions): ?>
	<p class="empty">No run sheets for this event, so no sessions to sum up.</p>
<?php endif; ?>

<?php foreach ($sessions as $s):
	$p = $s['plan'];
	// The sheet's own figures (PlanSummary): none until someone with edit rights opens the sheet.
	$f = $s['figures'];
	$o = $f['overall'] ?? ['laps' => null, 'best_ms' => null, 'avg_green_ms' => null];
	$drivers = $f['drivers'] ?? [];
	$cb = $s['class_best'];
	$gap = $cb && $o['best_ms'] !== null ? $o['best_ms'] - $cb['ms'] : null;
	?>
	<section class="debrief-block debrief-session" id="s-<?= e($p['id']) ?>">
		<div class="debrief-session-head">
			<h3><a href="<?= e(url('/strategy/' . $p['id'])) ?>"><?= e($p['name']) ?></a></h3>
			<span class="mode-tag mode-<?= e($p['mode'] ?? 'race') ?>"><?= e($modes[$p['mode'] ?? 'race'] ?? '') ?></span>
			<span class="muted">
				<?= $p['nickname'] ? e(($p['race_number'] ? '#' . $p['race_number'] . ' ' : '') . $p['nickname']) . ' · ' : '' ?>
				<?= e($p['race_start_at'] ? fmt_dt($p['race_start_at'], $zone, 'D M j g:i A') : 'no start time') ?>
			</span>
		</div>

		<dl class="debrief-stats">
			<div><dt>Laps</dt><dd><?= e($o['laps'] ?? '—') ?></dd></div>
			<div><dt>Our best</dt><dd><?= e($t($o['best_ms'])) ?><?php if ($o['best_ms'] !== null): ?> <span class="muted small">lap <?= e($o['best_lap']) ?><?= count($drivers) > 1 ? ', ' . e($o['best_driver'] ?? '') : '' ?></span><?php endif; ?></dd></div>
			<div><dt>Avg green</dt><dd><?= e($t($o['avg_green_ms'])) ?></dd></div>
			<div>
				<dt>Class best<?= $cb && ($cb['class'] ?? '') !== '' ? ' (' . e($cb['class']) . ')' : '' ?></dt>
				<dd>
					<?php if ($cb): ?>
						<?= e($t($cb['ms'])) ?> <span class="muted small"><?= e($cb['by'] ?: '') ?><?= $cb['source'] === 'typed' ? ' · typed' : ' · official' ?></span>
					<?php else: ?>
						<span class="muted">—</span>
					<?php endif; ?>
				</dd>
			</div>
			<?php if ($gap !== null): ?>
				<div><dt>Off class best</dt><dd class="<?= $gap <= 0 ? 'good' : '' ?>"><?= $gap <= 0 ? 'class best' : '+' . e(number_format($gap / 1000, 3)) ?></dd></div>
			<?php endif; ?>
		</dl>

		<?php if ($f === null): ?>
			<p class="debrief-figures-note">No figures yet: open the run sheet once to work them out.</p>
		<?php elseif (!$f['current']): ?>
			<p class="debrief-figures-note">These figures are from before the sheet's last change. Open it to update them.</p>
		<?php endif; ?>
		<?php if ($drivers): ?>
			<div class="table-scroll">
			<table class="grid debrief-drivers">
				<thead><tr><th>Driver</th><th class="num">Laps</th><th class="num">Best</th><th class="num">Best lap</th><th class="num">Avg green</th><th class="num">Drive time</th></tr></thead>
				<tbody>
				<?php foreach ($drivers as $d): ?>
					<tr>
						<td><?= e($d['name']) ?></td>
						<td class="num"><?= e($d['laps']) ?></td>
						<td class="num mono<?= $d['best_ms'] !== null && $d['best_ms'] === $o['best_ms'] && count($drivers) > 1 ? ' best-lap' : '' ?>"><?= e($t($d['best_ms'])) ?></td>
						<td class="num"><?= e($d['best_lap'] ?? '') ?></td>
						<td class="num mono"><?= e($t($d['avg_green_ms'])) ?></td>
						<td class="num"><?= e($d['drive_ms'] ? fmt_ms($d['drive_ms'], true, 0) : '—') ?></td>
					</tr>
				<?php endforeach; ?>
				</tbody>
			</table>
			</div>
		<?php elseif ($f !== null): ?>
			<p class="empty">No laps logged.</p>
		<?php endif; ?>

		<?php if (trim((string) ($p['notes'] ?? '')) !== ''): ?>
			<h4>Run sheet notes</h4>
			<p class="debrief-sheet-notes"><?= nl2br(e(trim((string) $p['notes']))) ?></p>
		<?php endif; ?>

		<?php if ($s['lap_notes']): ?>
			<h4>Lap notes</h4>
			<div class="table-scroll">
			<table class="grid debrief-lapnotes">
				<thead><tr><th class="num">Lap</th><th>Driver</th><th class="num">Time</th><th>Note</th></tr></thead>
				<tbody>
				<?php foreach ($s['lap_notes'] as $ln): ?>
					<tr>
						<td class="num"><?= e($ln['lap']) ?><?= $ln['is_pit'] ? ' <span class="muted small">pit</span>' : '' ?></td>
						<td><?= e($ln['driver']) ?></td>
						<td class="num mono"><?= e($t($ln['lap_ms'])) ?></td>
						<td><?= e($ln['notes']) ?></td>
					</tr>
				<?php endforeach; ?>
				</tbody>
			</table>
			</div>
		<?php endif; ?>

		<?php if (!empty($byPlan[$p['id']])): ?>
			<h4>Session notes</h4>
			<?= partial('events/_note_list', ['notes' => $byPlan[$p['id']], 'event' => $event, 'next' => $next]) ?>
		<?php endif; ?>

		<div class="debrief-session-foot no-print small">
			<a href="<?= e(url('/strategy/' . $p['id'] . '/export')) ?>">Timing CSV</a>
			<?php if (can('notes.add')): ?><a href="<?= e(url($base . '/notes', ['plan' => $p['id']])) ?>">+ Note about this session</a><?php endif; ?>
			<?php if (can('strategy.edit')): ?>
				<details class="class-best-form">
					<summary><?= $cb && $cb['source'] === 'typed' ? 'Change typed class best' : 'Type class best' ?></summary>
					<form method="post" action="<?= e(url($base . '/debrief/' . $p['id'])) ?>" class="filters">
						<?= csrf_field() ?>
						<input type="text" name="class_best" inputmode="decimal" placeholder="1:35.500" value="<?= e($p['class_best_ms'] !== null ? fmt_ms((int) $p['class_best_ms']) : '') ?>" aria-label="Class best lap time">
						<input type="text" name="class_best_by" placeholder="#44 Team name" value="<?= e($p['class_best_by'] ?? '') ?>" aria-label="Set by">
						<button type="submit" class="btn btn-small">Save</button>
						<span class="help muted">Overrides official timing's. Leave the time blank to clear it.</span>
					</form>
				</details>
			<?php endif; ?>
		</div>
	</section>
<?php endforeach; ?>
