/* The stream overlay: poll the car's JSON every second and bind it. A dropped
   fetch leaves the last data up; the overlay hides itself when the link is off. */
(function () {
	'use strict';
	var boot = JSON.parse(document.getElementById('overlay-boot').textContent);
	var ov = document.getElementById('ov');
	var lastOk = 0;
	RWLive.poll(boot.dataUrl, boot.everyMs, function (d) {
		RWLive.bind(ov, d);
		lastOk = Date.now();
		ov.hidden = false;
	}, function () {
		// Hide a stale overlay rather than show timing that stopped moving.
		if (Date.now() - lastOk > 20000) { ov.hidden = true; }
	});
})();
