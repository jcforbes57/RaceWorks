/*
 * timing-source.js — which live timing source the run sheet reads: Red Mist
 * first, Race Monitor as the backup. The one place that decides; field-timing.js
 * acts on it and the Live timing light shows its reason.
 *
 *   Red Mist is the source when the sheet's event has a Red Mist event that
 *   is live, and its feed is delivering.
 *   Race Monitor takes over when Red Mist has no event, its event isn't
 *   live, or its feed has been failing (can't connect, no live session, or
 *   no update) for FAILOVER_MS while Race Monitor is live.
 *   Red Mist takes back over once it has delivered for RECOVER_MS straight
 *   and the backup has been on for MIN_DWELL_MS: a feed that flickers can't
 *   make the sheet flap between sources.
 *
 * Sockets: Race Monitor's opens only while it is the source, or in the
 * PREWARM_MS before a failover (so it has data at the switch); it closes as
 * soon as Red Mist takes back over. Red Mist's stays wanted while its event
 * is live; on the backup its feed runs as a slow probe (field-timing.js),
 * so the two are never both open for long.
 *
 * step(prev, input, now) is pure: tests/timing-source.test.js drives it.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.TimingSource = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var STALE_MS = 20000;       // Red Mist with no update for this long isn't delivering (a live session sends its clock every second)
	var FAILOVER_MS = 20000;    // failing this long, with Race Monitor live: switch to it
	var PREWARM_MS = 10000;     // failing this long: open Race Monitor so it's ready
	var RECOVER_MS = 60000;     // Red Mist delivering this long straight: switch back
	var MIN_DWELL_MS = 60000;   // and never sooner than this after the last switch

	var WHY = {
		none: 'has no event for this race',
		notlive: 'isn’t live for this event',
		unreachable: 'can’t be reached',
		nosession: 'has no live session',
		quiet: 'has gone quiet'
	};

	/** Red Mist's feed right now: null when delivering, else what's wrong (a WHY key). */
	function trouble(rm, now) {
		if (!rm.configured) { return 'none'; }
		if (rm.live === false) { return 'notlive'; }
		if (rm.state === 'live') { return rm.lastData && now - rm.lastData <= STALE_MS ? null : 'quiet'; }
		if (rm.state === 'nosession') { return 'nosession'; }
		return 'unreachable';
	}

	/**
	 * One decision.
	 * prev: the last step's result (or null at the start).
	 * input: {
	 *   redmist: { configured, live (true, false, or null: not known yet), state (Feed status), lastData },
	 *   racemonitor: { configured, live (a session is receiving data) }
	 * }
	 * Returns { source ('redmist', 'racemonitor' or null), since (when it became
	 * the source), problem (a WHY key while Red Mist isn't delivering), badSince,
	 * okSince, reason (words for the light), wantRedMist, wantRaceMonitor,
	 * probe (Red Mist's feed runs as a slow probe) }.
	 */
	function step(prev, input, now) {
		var rm = input.redmist || {};
		var rmon = input.racemonitor || {};
		prev = prev || { source: null, since: now, badSince: null, okSince: null };
		var problem = trouble(rm, now);
		var badSince = problem ? (prev.badSince !== null && prev.badSince !== undefined ? prev.badSince : now) : null;
		var okSince = problem ? null : (prev.okSince !== null && prev.okSince !== undefined ? prev.okSince : now);
		var wanted = !!rm.configured && rm.live !== false;
		var backupReady = !!rmon.configured && rmon.live !== false;
		var backupLive = !!rmon.configured && rmon.live === true;
		var source = prev.source;

		if (source === null) {
			source = wanted ? 'redmist' : (rmon.configured ? 'racemonitor' : null);
		} else if (source === 'redmist') {
			if (!wanted) {
				source = rmon.configured ? 'racemonitor' : (rm.configured ? 'redmist' : null);
			} else if (problem && now - badSince >= FAILOVER_MS && backupLive) {
				source = 'racemonitor';
			}
		} else if (source === 'racemonitor') {
			if (!rmon.configured) {
				source = wanted ? 'redmist' : null;
			} else if (wanted && !problem && now - okSince >= RECOVER_MS && now - prev.since >= MIN_DWELL_MS) {
				source = 'redmist';
			} else if (wanted && rmon.live === false) {
				// The backup has nothing either: show the primary's own state.
				source = 'redmist';
			}
		}

		var since = source === prev.source ? prev.since : now;
		var onBackup = source === 'racemonitor';
		var reason = '';
		if (source === 'redmist') {
			reason = 'Red Mist';
		} else if (onBackup) {
			reason = 'Race Monitor (backup: Red Mist ' + (problem ? WHY[problem] : 'is back, switching shortly') + ')';
		}
		return {
			source: source,
			since: since,
			problem: problem,
			badSince: badSince,
			okSince: okSince,
			reason: reason,
			why: problem ? WHY[problem] : '',
			wantRedMist: wanted,
			probe: wanted && onBackup,
			wantRaceMonitor: backupReady && (onBackup || (source === 'redmist' && !!problem && now - badSince >= PREWARM_MS && backupLive))
		};
	}

	return { step: step, trouble: trouble, WHY: WHY, STALE_MS: STALE_MS, FAILOVER_MS: FAILOVER_MS, PREWARM_MS: PREWARM_MS, RECOVER_MS: RECOVER_MS, MIN_DWELL_MS: MIN_DWELL_MS };
}));
