/* The public live page: poll the car's JSON every few seconds and show it. */
(function () {
	'use strict';
	var boot = JSON.parse(document.getElementById('live-boot').textContent);
	var status = document.getElementById('live-status');
	var lastOk = 0;
	function age() {
		status.textContent = lastOk ? (Date.now() - lastOk > 15000 ? 'No update for ' + Math.round((Date.now() - lastOk) / 1000) + ' s' : 'Live') : status.textContent;
	}
	RWLive.poll(boot.dataUrl, boot.everyMs, function (d) {
		RWLive.bind(document.body, d);
		lastOk = Date.now();
		age();
	}, function () {
		status.textContent = lastOk ? 'Connection lost, showing the last data' : 'This live page is off or not reachable';
	});
	setInterval(age, 1000);
})();
