/*
 * fuel-press.js: the run sheet's "Refuelled now" and "Undo last refuel"
 * presses (strategy.js wires the buttons).
 *
 *   var presser = RWFuelPress.create({ post, uuid, now, setBusy(kind, busy), say(text), onReply(res) });
 *   presser.press(kind, url);               // after the crew confirms
 *   presser.seen(fuelCommands, askedAtMs);  // each poll's telemetry.fuel_commands, and when it was asked
 *
 * Each press carries a client id (a UUID) the server folds repeats into
 * (FuelCommands::create), so a press sent twice is one command. A press that
 * times out may still have been stored: the button stays disabled and the
 * crew is told to look at the fuel command line, until a poll asked after the
 * timeout answers. If that poll shows the command, its id is spent; if not,
 * the button frees and the next press of that kind resends the same id, so
 * a late arrival is still one command. A dropped connection keeps the id the
 * same way; a refusal from the server spends it.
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
	var NOT_SENT = 'Couldn’t send that. Check the connection.';

	function create(o) {
		var now = o.now || function () { return Date.now(); };
		var unsent = {};    // kind -> client id that may have reached the server
		var waiting = {};   // kind -> { id, since }: timed out, button held until a poll answers
		var out = {};       // kind -> a request is in flight

		function press(kind, url) {
			if (out[kind] || waiting[kind]) { return; }
			var id = unsent[kind] || o.uuid();
			unsent[kind] = id;
			out[kind] = true;
			o.setBusy(kind, true);
			o.post(url, { kind: kind, client_id: id }).then(function (res) {
				out[kind] = false;
				delete unsent[kind];
				o.setBusy(kind, false);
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

		function seen(commands, askedAt) {
			Object.keys(waiting).forEach(function (kind) {
				var w = waiting[kind];
				if (askedAt < w.since) { return; }
				var stored = (commands || []).some(function (c) { return c && c.client_id === w.id; });
				if (stored) { delete unsent[kind]; }
				delete waiting[kind];
				o.setBusy(kind, false);
			});
		}

		return { press: press, seen: seen };
	}

	return { create: create, TIMED_OUT: TIMED_OUT };
});
