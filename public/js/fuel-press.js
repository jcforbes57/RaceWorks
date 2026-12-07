/*
 * fuel-press.js: the run sheet's "Refuelled now" and "Undo last refuel"
 * presses (strategy.js wires the buttons).
 *
 *   var presser = RWFuelPress.create({ post, uuid, now, setBusy(kind, busy), say(text), onReply(res), timeText(ms) });
 *   presser.press(kind, url);               // after the crew confirms
 *   presser.seen(fuelCommands, askedAtMs);  // each poll's telemetry.fuel_commands, and when it was asked
 *
 * Each press carries a client id (a UUID) the server folds repeats into
 * (FuelCommands::create), so a press sent twice is one command. A press that
 * times out may still have been stored: the button stays disabled and the
 * crew is told to look at the fuel command line, until a poll asked after the
 * timeout answers. If that poll shows the command, its id is spent; if not,
 * the button frees and a press of that kind within REUSE_MS of the first
 * resends the same id, so a late arrival is still one command. Later than
 * that a press is a new intention (the next stop) and gets a new id. A
 * dropped connection keeps the id the same way; a refusal from the server
 * spends it, and so does any later poll that shows it. A reply that found
 * the command already stored (existing) says when it was sent and what
 * became of it, and spends the id, so pressing again makes a new one.
 *
 * Tested by `node tests/fuel-press.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWFuelPress = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var TIMED_OUT = 'No answer: it may have gone through. Check the fuel command line before pressing again.';
	var NAMES = { refuel: 'Refuelled now', undo: 'Undo last refuel' };
	/** How long a press that may have reached the server is resent under the same id. */
	var REUSE_MS = 2 * 60 * 1000;

	function hhmm(ms) {
		var d = new Date(ms);
		return (d.getHours() < 10 ? '0' : '') + d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes();
	}
	var NOT_SENT = 'Couldn’t send that. Check the connection.';

	function create(o) {
		var now = o.now || function () { return Date.now(); };
		var timeText = o.timeText || hhmm;
		var unsent = {};    // kind -> { id, at }: a press that may have reached the server, and when it was first sent
		var waiting = {};   // kind -> { id, since }: timed out, button held until a poll answers
		var out = {};       // kind -> a request is in flight

		function press(kind, url) {
			if (out[kind] || waiting[kind]) { return; }
			if (unsent[kind] && now() - unsent[kind].at > REUSE_MS) { delete unsent[kind]; }
			unsent[kind] = unsent[kind] || { id: o.uuid(), at: now() };
			var id = unsent[kind].id;
			out[kind] = true;
			o.setBusy(kind, true);
			o.post(url, { kind: kind, client_id: id }).then(function (res) {
				out[kind] = false;
				delete unsent[kind];
				o.setBusy(kind, false);
				if (res && res.existing) {
					o.say((NAMES[kind] || kind) + ' was already sent' + (res.created_ms ? ' at ' + timeText(res.created_ms) : '') + (res.status ? ' (' + res.status + ')' : '') + '. Press again for a new one.');
				}
				o.onReply(res);
			}, function (err) {
				out[kind] = false;
				if (err && err.timeout) {
					waiting[kind] = { id: id, since: now() };
					o.say(TIMED_OUT);
					return;
				}
				if (err && err.status) { delete unsent[kind]; }
				o.setBusy(kind, false);
				o.say((err && err.data && err.data.error) || NOT_SENT);
			});
		}

		function shows(commands, id) {
			return (commands || []).some(function (c) { return c && c.client_id === id; });
		}

		function seen(commands, askedAt) {
			Object.keys(unsent).forEach(function (kind) {
				if (!waiting[kind] && !out[kind] && shows(commands, unsent[kind].id)) { delete unsent[kind]; }
			});
			Object.keys(waiting).forEach(function (kind) {
				var w = waiting[kind];
				if (askedAt < w.since) { return; }
				if (shows(commands, w.id)) { delete unsent[kind]; }
				delete waiting[kind];
				o.setBusy(kind, false);
			});
		}

		return { press: press, seen: seen };
	}

	return { create: create, TIMED_OUT: TIMED_OUT, REUSE_MS: REUSE_MS };
});
