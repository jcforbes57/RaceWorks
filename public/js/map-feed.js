/*
 * One poll of a /strategy/{id}/map.json for every script that wants it (the
 * track map panel, the lap clock's sector bar). subscribe() gives a consumer a
 * callback for each answer; the page asks the server once a second while at
 * least one consumer wants data and the tab is visible, not once per consumer.
 *
 *   RWMapFeed.subscribe(url, { want: () => bool, onData: (data, skewMs) => {}, onError: () => {} })
 *   RWMapFeed.poll()   // ask now (a consumer's want() just became true)
 *   RWMapFeed.speedProfile(url, (speeds) => {})   // our logged speeds round the lap (url: the map.json), now and every PROFILE_MS
 */
(function () {
	'use strict';
	if (window.RWMapFeed) { return; }
	var POLL_MS = 1000;
	var feeds = {};   // url -> { subs: [], busy: bool }

	function wanted(f) { return f.subs.some(function (s) { return s.want(); }); }

	function fetchOne(url, f) {
		if (f.busy || document.hidden || !wanted(f)) { return; }
		f.busy = true;
		var asked = Date.now();
		RW.getJSON(url).then(function (d) {
			var skew = d.now_ms ? d.now_ms - Math.round((asked + Date.now()) / 2) : null;
			f.subs.forEach(function (s) { if (s.want()) { s.onData(d, skew); } });
		}).catch(function () {
			f.subs.forEach(function (s) { if (s.want() && s.onError) { s.onError(); } });
		}).then(function () { f.busy = false; });
	}

	function poll() { Object.keys(feeds).forEach(function (u) { fetchOne(u, feeds[u]); }); }

	var PROFILE_MS = 600000;
	var profiles = {};   // speed-profile url -> { speeds, subs }
	function fetchProfile(u) {
		RW.getJSON(u).then(function (d) {
			var p = profiles[u];
			p.speeds = d && d.speeds && d.speeds.length ? d.speeds : null;
			p.subs.forEach(function (fn) { fn(p.speeds); });
		}).catch(function () {});
	}

	window.RWMapFeed = {
		speedProfile: function (url, fn) {
			if (!url) { return; }
			var u = url.replace(/map\.json(\?.*)?$/, 'speed-profile.json');
			var p = profiles[u];
			if (!p) {
				p = profiles[u] = { speeds: null, subs: [] };
				fetchProfile(u);
				setInterval(function () { if (!document.hidden) { fetchProfile(u); } }, PROFILE_MS);
			} else if (p.speeds) { fn(p.speeds); }
			p.subs.push(fn);
		},
		subscribe: function (url, sub) {
			if (!url) { return; }
			(feeds[url] = feeds[url] || { subs: [], busy: false }).subs.push(sub);
		},
		poll: poll
	};
	setInterval(poll, POLL_MS);
	document.addEventListener('visibilitychange', function () { if (!document.hidden) { poll(); } });
}());
