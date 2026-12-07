/*
 * sheet-hub.js: one live data hub per run sheet per browser.
 *
 * The run sheet's windows (the old long page, the control screen, its
 * pop-outs) read their data from named topics here instead of each polling
 * or opening sockets of its own:
 *
 *   var hub = RWHub.create({ key: planId, shared: ['sheet.state', 'field'] });
 *   hub.publish('sheet', view);        // store, then call every subscriber
 *   var off = hub.on('sheet', fn);     // fn(last value) at once, then each publish
 *   hub.get('sheet');                  // the last value
 *   hub.isLeader(); hub.onLeader(fn);  // this tab holds the polls and sockets
 *
 * Several tabs of one sheet: the tab holding the Web Lock "rw-hub-<key>"
 * leads (it runs the polls and the timing socket). Topics named in `shared`
 * travel between the tabs over a BroadcastChannel; a tab that joins says
 * hello and the leader answers with the shared values it has. When the
 * leader's tab closes its lock frees and the next tab takes over. Without
 * Web Locks (or BroadcastChannel) every tab leads on its own, as before the
 * hub. Dockview pop-outs run in the opener's script, so they share the
 * opener's hub with no messaging at all.
 *
 * The pure parts are tested by `node tests/sheet-hub.test.js` with stand-ins
 * for the channel and the locks.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWHub = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	function log(msg) {
		if (typeof console !== 'undefined' && console.warn) { console.warn(new Date().toISOString() + ' RWHub: ' + msg); }
	}

	/**
	 * opts.key     the sheet (plan id): hubs of other sheets ignore each other
	 * opts.shared  topics that travel between tabs (their values must survive structured clone)
	 * opts.channel a BroadcastChannel (or stand-in); none: this tab is on its own
	 * opts.locks   navigator.locks (or stand-in); none: this tab leads
	 */
	function create(opts) {
		opts = opts || {};
		var key = String(opts.key || '');
		var shared = {};
		(opts.shared || []).forEach(function (t) { shared[t] = true; });
		var channel = opts.channel || null;
		var topics = {};
		var leader = false;
		var leaderFns = [];
		var release = null;
		var closed = false;

		function topic(name) {
			return topics[name] || (topics[name] = { has: false, value: undefined, subs: [] });
		}

		function deliver(name, value) {
			var t = topic(name);
			t.has = true;
			t.value = value;
			t.subs.slice().forEach(function (fn) {
				try { fn(value); } catch (e) { log('subscriber of "' + name + '" failed: ' + (e && e.message ? e.message : e)); }
			});
		}

		function post(msg) {
			if (!channel || closed) { return; }
			msg.key = key;
			try { channel.postMessage(msg); } catch (e) { log('could not share "' + msg.topic + '": ' + (e && e.message ? e.message : e)); }
		}

		function publish(name, value) {
			deliver(name, value);
			if (shared[name]) { post({ t: 'pub', topic: name, value: value }); }
		}

		function on(name, fn) {
			var t = topic(name);
			t.subs.push(fn);
			if (t.has) {
				try { fn(t.value); } catch (e) { log('subscriber of "' + name + '" failed: ' + (e && e.message ? e.message : e)); }
			}
			return function () {
				var i = t.subs.indexOf(fn);
				if (i >= 0) { t.subs.splice(i, 1); }
			};
		}

		function becomeLeader() {
			if (leader || closed) { return; }
			leader = true;
			leaderFns.slice().forEach(function (fn) {
				try { fn(); } catch (e) { log('leader start failed: ' + (e && e.message ? e.message : e)); }
			});
		}

		function onLeader(fn) {
			leaderFns.push(fn);
			if (leader) { fn(); }
		}

		if (channel) {
			channel.onmessage = function (e) {
				var m = e && e.data;
				if (!m || m.key !== key || closed) { return; }
				if (m.t === 'pub' && shared[m.topic]) {
					deliver(m.topic, m.value);
				} else if (m.t === 'hello' && leader) {
					Object.keys(shared).forEach(function (name) {
						if (topics[name] && topics[name].has) { post({ t: 'pub', topic: name, value: topics[name].value }); }
					});
				}
			};
		}

		if (opts.locks && channel) {
			opts.locks.request('rw-hub-' + key, function () {
				if (closed) { return null; }
				becomeLeader();
				return new Promise(function (resolve) { release = resolve; });
			});
			post({ t: 'hello' });
		} else {
			becomeLeader();
		}

		return {
			publish: publish,
			on: on,
			get: function (name) { return topics[name] ? topics[name].value : undefined; },
			isLeader: function () { return leader; },
			onLeader: onLeader,
			/** Leave: give up the lead (the next tab takes it) and stop listening. */
			close: function () {
				closed = true;
				leader = false;
				if (release) { release(); release = null; }
				if (channel && channel.close) { channel.close(); }
			}
		};
	}

	// The run sheet's topics that travel between tabs: the /state answers, the live field, the focus car.
	var SHEET_SHARED = ['sheet.state', 'field', 'focus'];

	/** The page's hub for a sheet: one per window, made on first use. The browser frees the lock when the page goes. */
	var made = {};
	function forSheet(key, shared) {
		shared = shared || SHEET_SHARED;
		if (made[key]) { return made[key]; }
		var w = typeof window !== 'undefined' ? window : null;
		var channel = null;
		try { channel = w && w.BroadcastChannel ? new w.BroadcastChannel('rw-sheet-hub') : null; } catch (e) { channel = null; }
		var locks = w && w.navigator && w.navigator.locks ? w.navigator.locks : null;
		made[key] = create({ key: key, shared: shared, channel: channel, locks: locks });
		return made[key];
	}

	return { create: create, forSheet: forSheet, SHEET_SHARED: SHEET_SHARED };
});
