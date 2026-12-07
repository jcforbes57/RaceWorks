<?php
/**
 * Race control: the series' race control messages (public/js/race-control.js).
 */
?>
<section class="race-control" id="race-control" data-url="<?= e(url('/strategy/' . $plan['id'] . '/race-control')) ?>" hidden data-window="race-control">
	<div class="rc-head">
		<h2>Race control</h2>
		<span class="rc-source muted small" id="rc-source"></span>
		<span class="rc-filter" role="group" aria-label="Show">
			<button type="button" class="btn btn-small" data-rc-filter="all" aria-pressed="true">All</button>
			<button type="button" class="btn btn-small" data-rc-filter="ours" aria-pressed="false">Our cars</button>
			<button type="button" class="btn btn-small" data-rc-filter="calls" aria-pressed="false">Warnings &amp; penalties</button>
		</span>
	</div>
	<div class="table-scroll">
		<table class="grid rc-table">
			<thead><tr><th>Time</th><th>Turn</th><th>Car</th><th>What</th><th>Action</th></tr></thead>
			<tbody id="rc-rows"></tbody>
		</table>
	</div>
	<p class="empty" id="rc-empty" hidden></p>
</section>
