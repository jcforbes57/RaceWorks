/*
 * redmist.js — the field's live timing from Red Mist (redmist.racing), the
 * run sheet's primary source (Race Monitor is the backup: timing-source.js).
 * The protocol, with what is verified and what is a guess: docs/redmist.md.
 *
 * Four parts, each usable on its own:
 *
 *   Session   the same car model as RMonitor.Session (rmonitor.js), so the
 *             gaps box, Rivals, the track map and strategy read it unchanged.
 *             Fed by Red Mist's snapshot and its session and car patches.
 *             Red Mist's extras (driver, pit state, GPS, penalties) are
 *             additional fields on each car.
 *   Hub       a minimal SignalR client: WebSocket, MessagePack hub protocol,
 *             no negotiate request, the way Red Mist's web app connects.
 *   Feed      one event's live feed: snapshot, hub, subscribe, merge, ping,
 *             reconnect with exponential backoff, and a stale watchdog.
 *   events    the event list: which event is live, and which could be a
 *             RaceWorks event (for the event form's suggestion).
 *
 * Session, the framing and the event helpers are pure (no page, no network),
 * so tests/redmist.test.js runs them in Node. Needs rmonitor.js and
 * msgpack.js loaded first (or require()d).
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory(require('./rmonitor.js'), require('./msgpack.js'));
	} else {
		root.RedMist = factory(root.RMonitor, root.MsgPack);
	}
}(typeof self !== 'undefined' ? self : this, function (RMonitor, MsgPack) {
	'use strict';

	// Red Mist's REST base. In a page, the server's choice (config 'redmist.base_url', in <meta name="rw-redmist-api">)
	// wins, so a demo or a test can point every reader at a stand-in; the hub is the same host over ws(s).
	var OFFICIAL_API = 'https://api.redmist.racing/status';
	var API = pageApi() || OFFICIAL_API;
	var HUB = hubOf(API);
	function pageApi() {
		var m = typeof document !== 'undefined' && document.querySelector ? document.querySelector('meta[name="rw-redmist-api"]') : null;
		return m && m.getAttribute('content') ? m.getAttribute('content').replace(/\/+$/, '') : null;
	}
	/** The live hub's URL for a REST base: https → wss, http → ws, then /event-status. */
	function hubOf(api) {
		return String(api).replace(/^http/, 'ws').replace(/\/+$/, '') + '/event-status';
	}

	// Positions in Red Mist's MessagePack arrays (docs/redmist.md, "Shapes").
	var S = { eventId: 0, sessionId: 2, sessionName: 3, lapsToGo: 4, timeToGo: 5, localTimeOfDay: 6, runningRaceTime: 7,
		isPracticeQualifying: 8, isLive: 12, eventEntries: 13, carPositions: 14, currentFlag: 15, lastUpdated: 28 };
	var C = { number: 2, cls: 4, bestTime: 5, bestLap: 6, classGap: 9, classDiff: 10, gap: 11, diff: 12, totalTime: 13,
		lastLapTime: 14, lastLapCompleted: 15, pitStopCount: 16, lastLapPitted: 17, overallPosition: 20, classPosition: 21,
		penaltyLaps: 28, penaltyWarnings: 29, blackFlags: 30, isInPit: 34, lapIncludedPit: 35, isStale: 37, trackFlag: 38,
		projectedLapTimeMs: 42, driverName: 44, driverId: 45, latitude: 47, longitude: 48, speedMph: 54, pitEntryTime: 55,
		pitDurationMs: 56, lapPositionPercent: 66, pitPhase: 69, pitStopStartTime: 70, lastPitStopDurationMs: 71, sectors: 72 };

	/** Red Mist's flags in Race Monitor's words, so the flag chip and strategy.js read them unchanged. */
	var FLAGS = { 1: 'Green', 2: 'Yellow', 3: 'Red', 4: 'White', 5: 'Finish', 6: 'Black', 7: 'Code 35', 8: 'Code 60',
		9: 'Blue', 10: 'Meatball', 11: 'Debris', 12: 'Yellow' };
	var PIT_PHASES = { 0: '', 1: 'entered', 2: 'in box', 3: 'exiting', 4: 'exited', 5: 'in pit' };

	/** A date Red Mist sent (ms, a Date or ISO text) as ms; placeholders before 2000 → null. */
	function dateMs(v) {
		if (v === null || v === undefined || v === '') { return null; }
		var ms = typeof v === 'number' ? v : (v instanceof Date ? v.getTime() : Date.parse(String(v)));
		return isFinite(ms) && ms >= 946684800000 ? ms : null;
	}
	function has(a, i) { return a.length > i && a[i] !== null && a[i] !== undefined; }

	// The stored laps (LoadSessionLaps) are CarPosition models under their JSON names, in this order (docs/redmist.md, "Shapes").
	var CAR_KEYS = ['eid', 'sid', 'n', 'tp', 'class', 'bt', 'bl', 'ibt', 'btc', 'cg', 'cd', 'og', 'od', 'ttm', 'ltm', 'llp', 'psc',
		'lastLapPitted', 'llo', 'llic', 'ovp', 'clp', 'osp', 'opg', 'icsp', 'cpg', 'ompg', 'cmpg', 'pl', 'pw', 'bf', 'enp', 'psf', 'exp',
		'ip', 'lip', 'ln', 'st', 'flg', 'lflg', 'lhlf', 'csec', 'plt', 'lstt', 'dn', 'did', 'vid', 'lat', 'lon', 'mcs', 'iw', 'faic', 'temp',
		'precip', 'spd', 'pet', 'pdm', 'sv', 'pse', 'fz', 'ds', 'hg', 'cgft', 'cdft', 'ogft', 'odft', 'lapposp', 'sb', 'gh', 'pph', 'pst',
		'lpsd', 'sec'];
	/** A stored lap row as the CarPosition array the hub sends. */
	function carFromJson(row) {
		return CAR_KEYS.map(function (k) { return row[k] === undefined ? null : row[k]; });
	}

	// ── Session ─────────────────────────────────────────────────────────────

	function Session() {
		RMonitor.Session.call(this);
	}
	Session.prototype = Object.create(RMonitor.Session.prototype);
	Session.prototype.constructor = Session;

	Session.prototype.reset = function () {
		RMonitor.Session.prototype.reset.call(this);
		this.source = 'redmist';
		this.eventId = null;
		this.flagCode = 0;
		this.isLive = null;
		this.lastUpdated = null;
		// Which patch last set each field (patch count, this.seq): a snapshot
		// asked for before then is older than that field and leaves it alone.
		if (this.seq === undefined) { this.seq = 0; }
		this.fieldSeq = {};       // session field index → seq
		this.patchSession = null; // { id, seq, misses }: a session id a patch named that the snapshot hasn't confirmed
		this.givenUp = null;      // a patch-named id no snapshot confirmed: not waited for again in this session
	};

	/** The car with this number (Red Mist keys cars by number), made if new. */
	Session.prototype.carNo = function (number) {
		var c = this.car(String(number));
		if (!c.number) {
			c.number = String(number);
			// Red Mist's extras; null until it says.
			c.driver = ''; c.driverId = ''; c.classPosition = null; c.gapText = ''; c.diffText = ''; c.classGapText = ''; c.classDiffText = '';
			c.inPit = false; c.pitCount = null; c.pitPhase = ''; c.pitEntryMs = null; c.pitDurationMs = null; c.pitStopStartMs = null;
			c.lastPitMs = null; c.lastLapPitted = null; c.lapIncludedPit = false; c.lat = null; c.lon = null; c.speedMph = null;
			c.lapPercent = null; c.projectedMs = null; c.penaltyLaps = 0; c.penaltyWarnings = 0; c.blackFlags = 0; c.stale = false;
			c.trackFlag = 0; c.sectors = [];
			c.fieldSeq = {};      // car field index → the patch that last set it
		}
		return c;
	};

	/**
	 * A snapshot (GetCurrentSessionState): every field, merged like a patch,
	 * so a reconnect keeps each car's history and crossings. It is the only
	 * place the session id is taken from: a different id is a new session,
	 * started afresh as Race Monitor's $B does; an id of 0 names no session
	 * and changes nothing.
	 *
	 * since: this.seq when the snapshot was asked for (omitted: when the
	 * last snapshot was applied, so a patch since then is taken as newer).
	 * A snapshot is older than any patch after that, so:
	 *  - a field such a patch set (session or car) keeps the patch's value;
	 *  - it is dropped whole when such a patch named another session id
	 *    (until PENDING_TRIES snapshots in a row haven't confirmed that id);
	 *  - a car's completed-lap count never goes down (nor its race and lap time with it).
	 * Returns false when dropped.
	 */
	Session.prototype.applyState = function (a, now, since) {
		if (!Array.isArray(a)) { return false; }
		if (since === undefined) { since = this.stateSeq || 0; }
		var id = has(a, S.sessionId) && Number(a[S.sessionId]) > 0 ? String(a[S.sessionId]) : null;
		var ps = this.patchSession;
		if (ps && id === ps.id) {
			this.patchSession = null;
		} else if (ps) {
			// A snapshot that doesn't confirm the patch's id: PENDING_TRIES of them and it is given up.
			ps.misses = (ps.misses || 0) + 1;
			if (ps.misses >= PENDING_TRIES) {
				this.patchSession = null;
				this.givenUp = ps.id;
			} else if (ps.seq > since) {
				return false;
			}
		}
		if (id !== null) {
			if (this.sessionId !== '' && id !== this.sessionId) { this.reset(); }
			if (id !== this.sessionId) { this.startedAt = null; }
			this.sessionId = id;
		}
		var self = this;
		var b = a.slice();
		for (var i = 0; i < b.length; i++) {
			if ((this.fieldSeq[i] || 0) > since) { b[i] = null; }
		}
		if (has(b, S.carPositions) && Array.isArray(b[S.carPositions])) {
			b[S.carPositions] = b[S.carPositions].map(function (p) {
				if (!Array.isArray(p) || !has(p, C.number)) { return p; }
				var c = self.byNumber(String(p[C.number]));
				if (!c) { return p; }
				var q = p.slice();
				for (var k = 0; k < q.length; k++) {
					if ((c.fieldSeq && c.fieldSeq[k] || 0) > since) { q[k] = null; }
				}
				if (has(q, C.lastLapCompleted) && c.laps !== null && Number(q[C.lastLapCompleted]) < c.laps) {
					q[C.lastLapCompleted] = null; q[C.totalTime] = null; q[C.lastLapTime] = null;
				}
				return q;
			});
		}
		this.merge(b, now);
		this.stateSeq = this.seq;
		return true;
	};

	/** Red Mist names a session: an id and a name, both from the snapshot. */
	Session.prototype.named = function () {
		return this.sessionId !== '' && this.sessionId !== '0' && String(this.name || '') !== '';
	};

	/**
	 * A session patch (ReceiveSessionPatch): each field that isn't nil is
	 * merged, as Red Mist's web client does, entries and full car positions
	 * included. Its session id is held back: a patch never switches the
	 * session. A different id is only noted (patchSession), so the feed
	 * reads the snapshot and a snapshot from before it is dropped; the
	 * session changes when a snapshot names it (applyState).
	 */
	Session.prototype.applySessionPatch = function (a, now) {
		if (!Array.isArray(a)) { return false; }
		var seq = ++this.seq;
		for (var i = 0; i < a.length; i++) {
			if (has(a, i)) { this.fieldSeq[i] = seq; }
		}
		// A patch naming another session id: remembered (a snapshot from before it is stale), never applied.
		// One given up on (PENDING_TRIES snapshots never confirmed it) isn't taken up again.
		var named = has(a, S.sessionId) && Number(a[S.sessionId]) > 0 ? String(a[S.sessionId]) : null;
		if (named !== null && named !== this.sessionId && named !== this.givenUp) {
			if (this.patchSession && this.patchSession.id === named) {
				this.patchSession.seq = seq;
			} else {
				this.patchSession = { id: named, seq: seq, misses: 0 };
			}
		}
		if (has(a, S.carPositions)) { this.markCars(a[S.carPositions], seq); }
		return this.merge(a, now);
	};

	/** A session newer than the one held, named by a patch and not yet confirmed by a snapshot. */
	Session.prototype.newSessionPending = function () {
		return !!this.patchSession && this.patchSession.id !== this.sessionId;
	};

	/** Each field of each car patch, marked with the patch that set it. */
	Session.prototype.markCars = function (list, seq) {
		if (!Array.isArray(list)) { return; }
		for (var i = 0; i < list.length; i++) {
			var p = list[i];
			if (!Array.isArray(p) || !has(p, C.number) || p[C.number] === '') { continue; }
			var c = this.carNo(p[C.number]);
			for (var k = 0; k < p.length; k++) {
				if (has(p, k)) { c.fieldSeq[k] = seq; }
			}
		}
	};

	/** The fields of a session array that aren't nil, taken over the held ones (patch and snapshot alike). */
	Session.prototype.merge = function (a, now) {
		now = now || Date.now();
		if (has(a, S.eventId)) { this.eventId = a[S.eventId]; }
		if (has(a, S.sessionName)) { this.name = String(a[S.sessionName]); }
		if (has(a, S.lapsToGo)) { this.lapsToGo = String(a[S.lapsToGo]); }
		if (has(a, S.timeToGo)) { this.timeToGo = String(a[S.timeToGo]); }
		if (has(a, S.localTimeOfDay)) { this.timeOfDay = String(a[S.localTimeOfDay]); }
		if (has(a, S.runningRaceTime)) { this.noteRaceTime(RMonitor.toMs(a[S.runningRaceTime]), now); }
		if (has(a, S.isPracticeQualifying)) { this.sortMode = a[S.isPracticeQualifying] ? 'qualifying' : 'race'; }
		if (has(a, S.isLive)) { this.isLive = !!a[S.isLive]; }
		if (has(a, S.currentFlag)) { this.flagCode = Number(a[S.currentFlag]) || 0; this.flag = FLAGS[this.flagCode] || ''; }
		if (has(a, S.lastUpdated)) { this.lastUpdated = dateMs(a[S.lastUpdated]); }
		var self = this;
		if (has(a, S.eventEntries)) {
			a[S.eventEntries].forEach(function (e) {
				if (!Array.isArray(e) || e[0] === null || e[0] === undefined || e[0] === '') { return; }
				var c = self.carNo(e[0]);
				c.name = String(e[1] || e[2] || '');
				if (e[3]) { self.setClass(c, e[3]); }
			});
		}
		if (has(a, S.carPositions)) { this.applyCars(a[S.carPositions], now); }
		this.updatedAt = now;
		return true;
	};

	/** Red Mist's stand-in for a car with no class ("0", or empty): not a class to group by. */
	function isClassName(name) {
		var t = String(name === null || name === undefined ? '' : name).trim();
		return t !== '' && t !== '0';
	}

	// A car sent as "0" after it had a class keeps the class: "0" is no information, not a move to no class.
	Session.prototype.setClass = function (c, name) {
		if (!isClassName(name)) { return; }
		c.classId = String(name);
		this.classes[c.classId] = c.classId;
	};

	/**
	 * Car patches (ReceiveCarPatches, or the snapshot's full positions): each
	 * field that isn't nil. A car not seen yet is made. A raised lap count is
	 * a completed lap: its race time and lap time make a crossing and a
	 * history point, as Race Monitor's $G and $J do.
	 */
	Session.prototype.applyCarPatches = function (list, now) {
		if (!Array.isArray(list)) { return false; }
		this.markCars(list, ++this.seq);
		return this.applyCars(list, now);
	};

	Session.prototype.applyCars = function (list, now) {
		now = now || Date.now();
		if (!Array.isArray(list)) { return false; }
		var changed = false;
		for (var i = 0; i < list.length; i++) {
			var p = list[i];
			if (!Array.isArray(p) || !has(p, C.number) || p[C.number] === '') { continue; }
			this.applyCar(this.carNo(p[C.number]), p);
			changed = true;
		}
		if (changed) { this.rankBest(); this.updatedAt = now; }
		return changed;
	};

	Session.prototype.applyCar = function (c, p) {
		var toMs = RMonitor.toMs;
		if (has(p, C.cls) && p[C.cls] !== '') { this.setClass(c, p[C.cls]); }
		if (has(p, C.overallPosition)) { c.position = Number(p[C.overallPosition]) > 0 ? Number(p[C.overallPosition]) : null; }
		if (has(p, C.classPosition)) { c.classPosition = Number(p[C.classPosition]) > 0 ? Number(p[C.classPosition]) : null; }
		if (has(p, C.bestTime)) { c.bestMs = toMs(p[C.bestTime]); }
		if (has(p, C.bestLap)) { c.bestLap = String(p[C.bestLap]); }
		var total = has(p, C.totalTime) ? toMs(p[C.totalTime]) : null;
		var noted = false;
		if (has(p, C.lastLapCompleted)) {
			var laps = Number(p[C.lastLapCompleted]);
			var at = total !== null ? total : c.totalMs;
			// A lap the car already had keeps its crossing: only a new count (or the first seen) makes one.
			if (laps !== c.laps || c.history.length === 0) { RMonitor.noteLaps(c, laps, at); noted = true; } else if (total !== null) { c.totalMs = total; }
		} else if (total !== null) {
			c.totalMs = total;
		}
		if (has(p, C.lastLapTime)) { RMonitor.noteLapTime(c, toMs(p[C.lastLapTime]), c.totalMs); }
		if (has(p, C.gap)) { c.gapText = String(p[C.gap]); }
		if (has(p, C.diff)) { c.diffText = String(p[C.diff]); }
		if (has(p, C.classGap)) { c.classGapText = String(p[C.classGap]); }
		if (has(p, C.classDiff)) { c.classDiffText = String(p[C.classDiff]); }
		if (has(p, C.driverName)) { c.driver = String(p[C.driverName]); }
		if (has(p, C.driverId)) { c.driverId = String(p[C.driverId]); }
		if (has(p, C.isInPit)) { c.inPit = !!p[C.isInPit]; }
		if (has(p, C.pitStopCount)) { c.pitCount = Number(p[C.pitStopCount]); }
		if (has(p, C.lastLapPitted)) { c.lastLapPitted = Number(p[C.lastLapPitted]); }
		if (has(p, C.lapIncludedPit)) { c.lapIncludedPit = !!p[C.lapIncludedPit]; }
		if (has(p, C.pitPhase)) { c.pitPhase = PIT_PHASES[p[C.pitPhase]] || ''; }
		if (has(p, C.pitEntryTime)) { c.pitEntryMs = dateMs(p[C.pitEntryTime]); }
		if (has(p, C.pitDurationMs)) { c.pitDurationMs = Number(p[C.pitDurationMs]); }
		if (has(p, C.pitStopStartTime)) { c.pitStopStartMs = dateMs(p[C.pitStopStartTime]); }
		if (has(p, C.lastPitStopDurationMs)) { c.lastPitMs = Number(p[C.lastPitStopDurationMs]); }
		if (has(p, C.latitude)) { c.lat = Number(p[C.latitude]); }
		if (has(p, C.longitude)) { c.lon = Number(p[C.longitude]); }
		if (has(p, C.speedMph)) { c.speedMph = Number(p[C.speedMph]); }
		if (has(p, C.lapPositionPercent)) { c.lapPercent = Number(p[C.lapPositionPercent]); }
		if (has(p, C.projectedLapTimeMs)) { c.projectedMs = Number(p[C.projectedLapTimeMs]) || null; }
		if (has(p, C.penaltyLaps)) { c.penaltyLaps = Number(p[C.penaltyLaps]) || 0; }
		if (has(p, C.penaltyWarnings)) { c.penaltyWarnings = Number(p[C.penaltyWarnings]) || 0; }
		if (has(p, C.blackFlags)) { c.blackFlags = Number(p[C.blackFlags]) || 0; }
		if (has(p, C.isStale)) { c.stale = !!p[C.isStale]; }
		if (has(p, C.trackFlag)) { c.trackFlag = Number(p[C.trackFlag]) || 0; }
		if (has(p, C.sectors) && Array.isArray(p[C.sectors])) {
			c.sectors = p[C.sectors].filter(Array.isArray).map(function (x) {
				return { index: x[0], lap: x[1], ms: x[2], invalid: !!x[3], personalBest: !!x[4], overallBest: !!x[5], classBest: !!x[6] };
			});
		}
		// The lap just completed, marked as it stood at the line: the track
		// flag (Red Mist's number), the driver, and whether it took in a stop
		// (lapIncludedPit describes the last completed lap, so a later change
		// to it before the next lap still belongs to this one).
		var x = c.crossings.length ? c.crossings[c.crossings.length - 1] : null;
		if (x && x.lap !== null && x.lap === c.laps) {
			if (noted) { x.flag = c.trackFlag; x.driver = c.driver; x.pit = c.lapIncludedPit; } else if (has(p, C.lapIncludedPit)) { x.pit = c.lapIncludedPit; }
		}
	};

	/**
	 * Laps from before this page connected: stored rows (LoadSessionLaps, any order) are played through a session of their
	 * own, the same code as live patches, and what that makes of each car (a history point and a crossing per lap, with its
	 * lap time, flag, driver and pit mark) fills in the laps this car doesn't have. What the live feed already set stays.
	 * Cars this session doesn't know are skipped. Returns whether anything was added.
	 */
	Session.prototype.seedLaps = function (rows) {
		var scratch = new Session();
		var list = (rows || []).filter(function (r) { return r && r.n !== undefined && r.n !== null && RMonitor.toMs(r.ttm) !== null; })
			.sort(function (a, b) { return RMonitor.toMs(a.ttm) - RMonitor.toMs(b.ttm); }).map(carFromJson);
		scratch.applyCars(list, 0);
		var added = false;
		for (var id in scratch.cars) {
			var from = scratch.cars[id];
			var c = this.byNumber(String(from.number));
			if (!c) { continue; }
			var haveLap = {}, haveAt = {};
			c.history.forEach(function (h) { haveLap[h.laps] = true; });
			c.crossings.forEach(function (x) { haveAt[x.totalMs] = true; });
			from.history.forEach(function (h) { if (!haveLap[h.laps]) { c.history.push(h); added = true; } });
			from.crossings.forEach(function (x) { if (!haveAt[x.totalMs]) { c.crossings.push(x); added = true; } });
			c.history.sort(function (a, b) { return a.laps - b.laps; });
			c.crossings.sort(function (a, b) { return a.totalMs - b.totalMs; });
			// The same keep-the-latest limit as live (rmonitor.js).
			while (c.history.length > 400) { c.history.shift(); }
			while (c.crossings.length > 400) { c.crossings.shift(); }
		}
		return added;
	};

	/** Best-lap positions (Race Monitor sends them as $H; Red Mist doesn't): the order in practice and qualifying. */
	Session.prototype.rankBest = function () {
		var list = [];
		for (var id in this.cars) {
			if (Object.prototype.hasOwnProperty.call(this.cars, id)) { list.push(this.cars[id]); }
		}
		list.sort(function (a, b) { return (a.bestMs || Infinity) - (b.bestMs || Infinity) || String(a.number).localeCompare(String(b.number)); });
		list.forEach(function (c, i) { c.bestPosition = c.bestMs ? i + 1 : null; });
	};

	// ── SignalR framing (MessagePack hub protocol) ──────────────────────────

	var RS = 0x1e;
	var HANDSHAKE = '{"protocol":"messagepack","version":1}\u001e';

	/** One hub message → its frame: VarInt length, then the MessagePack array. */
	function frame(message) {
		var body = MsgPack.encode(message);
		var len = [];
		var n = body.length;
		do { var b = n & 0x7f; n = Math.floor(n / 128); len.push(n > 0 ? b | 0x80 : b); } while (n > 0);
		var out = new Uint8Array(len.length + body.length);
		out.set(len, 0);
		out.set(body, len.length);
		return out;
	}

	/** A binary frame → the hub messages in it (each an array). */
	function unframe(bytes) {
		var out = [];
		var pos = 0;
		while (pos < bytes.length) {
			var size = 0;
			var shift = 1;
			var b;
			var n = 0;
			do {
				if (pos >= bytes.length || n >= 5) { throw new Error('SignalR: bad length prefix'); }
				b = bytes[pos++];
				size += (b & 0x7f) * shift;
				shift *= 128;
				n++;
			} while (b & 0x80);
			if (pos + size > bytes.length) { throw new Error('SignalR: message runs past its frame'); }
			out.push(MsgPack.decode(bytes.subarray(pos, pos + size)));
			pos += size;
		}
		return out;
	}

	/**
	 * The handshake reply, which ends at the first 0x1E: { error, rest },
	 * rest being the bytes after it (already hub messages). null while the
	 * separator hasn't come.
	 */
	function handshakeReply(bytes) {
		var i = bytes.indexOf(RS);
		if (i < 0) { return null; }
		var text = '';
		for (var k = 0; k < i; k++) { text += String.fromCharCode(bytes[k]); }
		var reply;
		try { reply = JSON.parse(text || '{}'); } catch (e) { return { error: 'bad handshake reply', rest: bytes.subarray(i + 1) }; }
		return { error: reply && reply.error ? String(reply.error) : null, rest: bytes.subarray(i + 1) };
	}

	function bytesOf(data) {
		if (typeof data === 'string') {
			var b = new Uint8Array(data.length);
			for (var i = 0; i < data.length; i++) { b[i] = data.charCodeAt(i) & 0xff; }
			return b;
		}
		return data instanceof Uint8Array ? data : new Uint8Array(data);
	}

	// ── Hub ─────────────────────────────────────────────────────────────────

	var PING_MS = 15000;          // SignalR's client keep-alive; the server drops a client silent for 60 s
	var SERVER_TIMEOUT_MS = 30000; // SignalR's client default: no frame for this long means the socket is dead

	/**
	 * A SignalR connection. opts: { WebSocket, setTimeout, clearTimeout, now }
	 * (the page's own by default). on(target, fn) before start(); start()
	 * resolves once the handshake is accepted; onclose(fn) hears every end,
	 * with the reason.
	 */
	function Hub(url, opts) {
		opts = opts || {};
		this.url = url;
		this.WS = opts.WebSocket || (typeof WebSocket !== 'undefined' ? WebSocket : null);
		this.setTimeout = opts.setTimeout || setTimeout.bind(null);
		this.clearTimeout = opts.clearTimeout || clearTimeout.bind(null);
		this.handlers = {};
		this.pending = {};
		this.nextId = 1;
		this.ws = null;
		this.closed = false;
		this.closeHandlers = [];
		this.now = opts.now || Date.now;
	}
	Hub.prototype.on = function (target, fn) { this.handlers[target] = fn; };
	Hub.prototype.onclose = function (fn) { this.closeHandlers.push(fn); };

	Hub.prototype.start = function () {
		var self = this;
		return new Promise(function (resolve, reject) {
			var ws;
			try { ws = self.ws = new self.WS(self.url); } catch (e) { reject(new Error(scrub(e && e.message ? e.message : 'could not connect'))); return; }
			ws.binaryType = 'arraybuffer';
			var shook = false;
			var buffer = new Uint8Array(0);
			ws.onopen = function () { ws.send(HANDSHAKE); };
			ws.onmessage = function (e) {
				var bytes = bytesOf(e.data);
				if (!shook) {
					var joined = new Uint8Array(buffer.length + bytes.length);
					joined.set(buffer, 0); joined.set(bytes, buffer.length);
					var reply = handshakeReply(joined);
					if (!reply) { buffer = joined; return; }
					shook = true;
					if (reply.error) { reject(new Error('Red Mist refused the connection: ' + reply.error)); self.stop(reply.error); return; }
					self.armTimers();
					resolve();
					bytes = reply.rest;
					if (!bytes.length) { return; }
				}
				self.heard();
				var messages;
				try { messages = unframe(bytes); } catch (err) { self.stop(err.message); return; }
				messages.forEach(function (m) { self.dispatch(m); });
			};
			ws.onclose = function (e) {
				if (!shook) { reject(new Error('Red Mist closed the connection' + (e && e.code ? ' (' + e.code + ')' : ''))); }
				self.ended(e && e.reason ? e.reason : 'closed');
			};
			ws.onerror = function () { /* onclose follows */ };
		});
	};

	/** Ping the server every PING_MS; a frame from it re-arms the SERVER_TIMEOUT_MS watchdog (heard()). */
	Hub.prototype.armTimers = function () {
		var self = this;
		var ping = function () {
			if (self.closed) { return; }
			self.send([6]);
			self.timer = self.setTimeout(ping, PING_MS);
		};
		this.timer = this.setTimeout(ping, PING_MS);
		this.heard();
	};

	Hub.prototype.heard = function () {
		var self = this;
		if (this.closed) { return; }
		if (this.deadline) { this.clearTimeout(this.deadline); }
		this.deadline = this.setTimeout(function () {
			self.stop('no reply from Red Mist for ' + Math.round(SERVER_TIMEOUT_MS / 1000) + ' s');
		}, SERVER_TIMEOUT_MS);
	};

	Hub.prototype.send = function (message) {
		if (!this.ws || this.closed) { return false; }
		try { this.ws.send(frame(message)); return true; } catch (e) { return false; }
	};

	Hub.prototype.dispatch = function (m) {
		if (!Array.isArray(m)) { return; }
		var type = m[0];
		if (type === 1) {
			var fn = this.handlers[m[3]];
			if (fn) { try { fn.apply(null, Array.isArray(m[4]) ? m[4] : []); } catch (e) { /* a handler's error isn't the connection's */ } }
		} else if (type === 3) {
			var p = this.pending[m[2]];
			if (!p) { return; }
			delete this.pending[m[2]];
			if (m[3] === 1) { p.reject(new Error(String(m[4]))); } else { p.resolve(m[3] === 3 ? m[4] : undefined); }
		} else if (type === 7) {
			this.stop(m[1] ? String(m[1]) : 'Red Mist closed the connection');
		}
	};

	/** Call a hub method; resolves with its result, rejects with the server's error. */
	Hub.prototype.invoke = function (target, args) {
		var self = this;
		var id = String(this.nextId++);
		return new Promise(function (resolve, reject) {
			self.pending[id] = { resolve: resolve, reject: reject };
			if (!self.send([1, {}, id, target, args || [], []])) { delete self.pending[id]; reject(new Error('not connected')); }
		});
	};

	Hub.prototype.stop = function (reason) {
		if (this.ws) { try { this.ws.close(); } catch (e) { /* already closed */ } }
		this.ended(reason || 'stopped');
	};

	Hub.prototype.ended = function (reason) {
		if (this.closed) { return; }
		reason = scrub(reason);
		this.closed = true;
		if (this.timer) { this.clearTimeout(this.timer); }
		if (this.deadline) { this.clearTimeout(this.deadline); }
		var pending = this.pending;
		this.pending = {};
		Object.keys(pending).forEach(function (id) { pending[id].reject(new Error(reason)); });
		this.closeHandlers.forEach(function (fn) { try { fn(reason); } catch (e) { /* ignore */ } });
	};

	/** Text safe to show or log: an access token in a URL is cut out. */
	function scrub(text) {
		return String(text).replace(/access_token=[^&\s'"]*/g, 'access_token=…');
	}

	// ── Feed ────────────────────────────────────────────────────────────────

	var BACKOFF_MS = [1000, 2000, 4000, 8000, 15000, 30000, 60000];
	var QUIET_CLOSE_MS = 45000;   // connected but nothing for this long: close and retry (on the backoff)
	var PROBE_EVERY_MS = 120000;
	var PROBE_QUIET_MS = 15000;
	var SNAPSHOT_FIRST_MS = 5000;   // re-read the snapshot this often until it names the session
	var BACKFILL_TRIES = 3;          // reads of the stored laps for one session before giving up on them
	var SNAPSHOT_EVERY_MS = 15000;  // then this often (Red Mist's web app: 5 s; every tab here polls on its own)
	var SNAPSHOT_MAX_MS = 60000;    // a 429 doubles the wait, up to this
	var PENDING_TRIES = 3;          // snapshots that don't confirm a patch-named session id before it is given up
	var NAMED_WITHIN_MS = 30000;  // connected this long without a named session: close and retry

	/**
	 * One event's live feed. opts: { eventId, api, hub, fetch, WebSocket,
	 * token, now, setTimeout, clearTimeout, onChange(session), onStatus(status) }.
	 * token() (optional) resolves to a Red Mist access token or null
	 * (anonymous); it goes on the snapshot as a Bearer header and on the hub
	 * as access_token, as Red Mist's web client sends it.
	 * status: { state, text, attempt }, state one of 'connecting', 'live',
	 * 'nosession' (the event has no live session), 'retrying', 'stopped'.
	 * 'live' only once the snapshot has named the session (id and name).
	 * lastData is when the last patch or snapshot arrived (0: never).
	 */
	function Feed(opts) {
		this.opts = opts;
		this.eventId = opts.eventId;
		this.api = opts.api || API;
		this.hubUrl = opts.hub || (opts.api ? hubOf(opts.api) : HUB);
		this.fetch = opts.fetch || (typeof fetch !== 'undefined' ? fetch.bind(null) : null);
		this.token = opts.token || function () { return Promise.resolve(null); };
		this.now = opts.now || Date.now;
		this.setTimeout = opts.setTimeout || setTimeout.bind(null);
		this.clearTimeout = opts.clearTimeout || clearTimeout.bind(null);
		this.session = new Session();
		this.lastData = 0;
		this.connectedAt = 0;
		this.attempt = 0;
		this.running = false;
		this.hub = null;
		this.retryTimer = null;
		this.watch = null;
		this.pollTimer = null;
		this.lastSnap = '';
		this.status = { state: 'stopped', text: '', attempt: 0 };
		this.probe = false;
		this.backfilled = '';        // the session id whose stored laps are in
		this.backfilling = false;
		this.backfillTries = {};
	}

	Feed.prototype.setStatus = function (state, text) {
		this.status = { state: state, text: text, attempt: this.attempt };
		if (this.opts.onStatus) { this.opts.onStatus(this.status); }
	};
	Feed.prototype.changed = function () {
		this.lastData = this.now();
		if (this.opts.onChange) { this.opts.onChange(this.session); }
	};
	/**
	 * Probe mode, while Race Monitor stands in (timing-source.js): look for
	 * Red Mist at most every PROBE_EVERY_MS, and let a quiet connection go
	 * after PROBE_QUIET_MS, so the two sources are never both open for long.
	 */
	Feed.prototype.setProbe = function (on) { this.probe = !!on; };

	Feed.prototype.connected = function () { return !!this.hub && !this.hub.closed && this.status.state === 'live'; };

	Feed.prototype.start = function () {
		if (this.running) { return; }
		this.running = true;
		this.attempt = 0;
		this.connect();
	};

	Feed.prototype.stop = function () {
		this.running = false;
		if (this.retryTimer) { this.clearTimeout(this.retryTimer); this.retryTimer = null; }
		if (this.watch) { this.clearTimeout(this.watch); this.watch = null; }
		if (this.pollTimer) { this.clearTimeout(this.pollTimer); this.pollTimer = null; }
		var hub = this.hub;
		this.hub = null;
		if (hub) { hub.stop('stopped'); }
		this.lastData = 0;
		this.setStatus('stopped', '');
	};

	/** The snapshot as a SessionState array; null when the event has no live session (404). */
	Feed.prototype.snapshot = function () {
		var self = this;
		var url = this.api + '/v2/Events/GetCurrentSessionState?eventId=' + encodeURIComponent(this.eventId);
		return this.token().then(function (token) {
			var headers = { Accept: 'application/x-msgpack' };
			if (token) { headers.Authorization = 'Bearer ' + token; }
			return self.fetch(url, { headers: headers });
		}).then(function (r) {
			if (r.status === 404) { return null; }
			if (!r.ok) { var err = new Error('Red Mist answered ' + r.status); err.status = r.status; throw err; }
			return r.arrayBuffer().then(function (b) { return MsgPack.decode(new Uint8Array(b)); });
		});
	};

	/**
	 * The laps run before this page connected, for the session just named: Red Mist's stored laps (anonymous, one big
	 * JSON), played into the session's histories by Session.seedLaps so a car's stints and stops are known from lap 1,
	 * not only from now. Once per session; a failed read is tried again on a later snapshot, up to BACKFILL_TRIES times.
	 * The live feed carries on regardless.
	 */
	Feed.prototype.backfill = function () {
		var self = this;
		var id = this.session.sessionId;
		if (!id || this.backfilled === id || this.backfilling || (this.backfillTries[id] || 0) >= BACKFILL_TRIES) { return; }
		this.backfilling = true;
		this.backfillTries[id] = (this.backfillTries[id] || 0) + 1;
		var url = this.api + '/Events/LoadSessionLaps?eventId=' + encodeURIComponent(this.eventId) + '&sessionId=' + encodeURIComponent(id);
		this.fetch(url, { headers: { Accept: 'application/json' } }).then(function (r) {
			if (!r.ok) { throw new Error('Red Mist answered ' + r.status); }
			return r.json();
		}).then(function (j) {
			if (self.session.sessionId !== id) { return; }
			self.backfilled = id;
			if (self.session.seedLaps(Array.isArray(j) ? j : (j && j.rows) || []) && self.opts.onChange) { self.opts.onChange(self.session); }
		}).catch(function () { /* the live feed stands; the next snapshot tries again */ }).then(function () { self.backfilling = false; });
	};

	Feed.prototype.connect = function () {
		var self = this;
		if (!this.running) { return; }
		this.setStatus('connecting', this.attempt ? 'Reconnecting to Red Mist…' : 'Connecting to Red Mist…');
		var hub = null;
		// Patches that arrive before the first snapshot wait for it, then go on top.
		var queue = [];
		var ready = false;
		var take = function (kind, arg) {
			if (self.hub !== hub) { return; }
			if (!ready) { if (queue.length < 500) { queue.push([kind, arg]); } return; }
			self.apply(kind, arg);
		};
		var opened = this.now();
		// Re-read the snapshot while connected, as Red Mist's web app does:
		// it alone names the session, and it covers patches lost or never
		// sent. Every SNAPSHOT_FIRST_MS until the session is named, then
		// every SNAPSHOT_EVERY_MS; a 429 doubles the wait (up to
		// SNAPSHOT_MAX_MS) until a read succeeds. A failed read waits for the
		// next; no live session at the first read closes the hub (the backoff
		// paces the next look); later, the state so far stands. A patch that
		// names another session id reads it at once.
		// A snapshot the same as the last one (on this connection or the one
		// before) is no news: Red Mist answering with a frozen state has gone
		// quiet as surely as silence.
		var slow = 0;
		// One read at a time. A reset or a newly named session asks for a
		// read at once (readNow); with one out, the ask waits for it and
		// goes as soon as it returns. Each read is numbered, and a reply
		// older than one already applied is dropped, so a slow read can't
		// bring back an old session.
		var asked = 0;
		var applied = 0;
		var reading = false;
		var again = false;
		var askedFor = null;      // the patch-named session id already read for
		var readNow = function () {
			if (reading) { again = true; return; }
			if (self.pollTimer) { self.clearTimeout(self.pollTimer); self.pollTimer = null; }
			poll();
		};
		var poll = function () {
			self.pollTimer = null;
			if (self.hub !== hub || hub.closed) { return; }
			if (reading) { again = true; return; }
			reading = true;
			var since = self.session.seq;
			var n = ++asked;
			self.snapshot().then(function (state) {
				slow = 0;
				if (n < applied) { return; }
				applied = n;
				if (self.hub !== hub || hub.closed) { return; }
				if (state === null) {
					if (!ready) { hub.stop('no live session'); }
					return;
				}
				var text = JSON.stringify(state);
				// Unchanged is no news (no update to lastData). It is still applied
				// while a patch-named session waits, since each read counts against that.
				var news = text !== self.lastSnap;
				self.lastSnap = text;
				if ((news || self.session.newSessionPending()) && !self.session.applyState(state, self.now(), since)) {
					// Older than a patch that named a new session: dropped; the next read (at the unnamed pace) tries again.
					self.lastSnap = '';
					news = false;
				}
				if (!ready) {
					ready = true;
					queue.splice(0).forEach(function (q) { self.apply(q[0], q[1]); });
				}
				if (news) { self.changed(); }
				if (self.session.named()) { self.backfill(); }
				if (self.status.state !== 'live' && self.session.named()) {
					self.connectedAt = self.now();
					self.setStatus('live', 'Red Mist');
					self.watchQuiet(hub);
				}
			}, function (err) {
				if (err && err.status === 429) { slow = Math.min(Math.max(slow * 2, SNAPSHOT_EVERY_MS), SNAPSHOT_MAX_MS); }
			}).then(function () {
				reading = false;
				if (self.hub !== hub || hub.closed) { return; }
				if (self.status.state !== 'live' && self.now() - opened >= NAMED_WITHIN_MS) {
					hub.stop('no session from Red Mist in ' + Math.round(NAMED_WITHIN_MS / 1000) + ' s');
					return;
				}
				var wait = self.session.named() && !self.session.newSessionPending() ? SNAPSHOT_EVERY_MS : SNAPSHOT_FIRST_MS;
				if (again) { again = false; wait = 0; }
				if (self.pollTimer) { self.clearTimeout(self.pollTimer); }
				self.pollTimer = self.setTimeout(poll, Math.max(wait, slow));
			});
		};
		this.token().then(null, function () { return null; }).then(function (token) {
			if (!self.running) { return; }
			hub = self.hub = new Hub(token ? self.hubUrl + (self.hubUrl.indexOf('?') < 0 ? '?' : '&') + 'access_token=' + encodeURIComponent(token) : self.hubUrl,
				{ WebSocket: self.opts.WebSocket, setTimeout: self.setTimeout, clearTimeout: self.clearTimeout, now: self.now });
			// A newly named session id gets one read at once; after that the unnamed pace.
			hub.on('ReceiveSessionPatch', function (p) {
				take('session', p);
				var ps = self.session.patchSession;
				if (self.hub === hub && ready && ps && self.session.newSessionPending() && ps.id !== askedFor) {
					askedFor = ps.id;
					readNow();
				}
			});
			hub.on('ReceiveCarPatches', function (p) { take('cars', p); });
			// A reset keeps what we have until the snapshot says otherwise: a
			// new session id there starts afresh (applyState), the same id
			// carries on.
			hub.on('ReceiveReset', function () {
				if (self.hub !== hub) { return; }
				readNow();
			});
			hub.onclose(function (reason) {
				if (self.hub !== hub) { return; }
				self.hub = null;
				if (self.pollTimer) { self.clearTimeout(self.pollTimer); self.pollTimer = null; }
				self.retry(reason);
			});
			return hub.start().then(function () {
				return hub.invoke('SubscribeToEventV2', [Number(self.eventId)]);
			}).then(function () {
				poll();
			}).catch(function (err) {
				if (self.hub === hub) { hub.stop(err && err.message ? err.message : 'failed'); }
			});
		});
	};

	Feed.prototype.apply = function (kind, arg) {
		var now = this.now();
		var ok = kind === 'session' ? this.session.applySessionPatch(arg, now) : this.session.applyCarPatches(arg, now);
		if (ok) { this.changed(); }
	};

	/** Connected but quiet past QUIET_CLOSE_MS: close it; retry() comes back on the backoff. */
	Feed.prototype.watchQuiet = function (hub) {
		var self = this;
		if (this.watch) { this.clearTimeout(this.watch); }
		this.watch = this.setTimeout(function check() {
			if (self.hub !== hub || hub.closed) { return; }
			var quiet = self.probe ? PROBE_QUIET_MS : QUIET_CLOSE_MS;
			if (self.now() - self.lastData > quiet) { hub.stop('no update from Red Mist for ' + Math.round(quiet / 1000) + ' s'); return; }
			self.watch = self.setTimeout(check, 5000);
		}, 5000);
	};

	/** Exponential backoff: 1 s, 2 s, 4 s … 60 s; back to the start after a minute live. */
	Feed.prototype.retry = function (reason) {
		if (!this.running) { return; }
		if (this.connectedAt && this.now() - this.connectedAt > 60000) { this.attempt = 0; }
		this.connectedAt = 0;
		var wait = BACKOFF_MS[Math.min(this.attempt, BACKOFF_MS.length - 1)];
		if (this.probe) { wait = Math.max(wait, PROBE_EVERY_MS); }
		this.attempt++;
		var nosession = reason === 'no live session';
		this.setStatus(nosession ? 'nosession' : 'retrying', nosession ? 'Red Mist has no live session for this event' : 'Red Mist: ' + reason + '; trying again in ' + Math.round(wait / 1000) + ' s');
		var self = this;
		this.retryTimer = this.setTimeout(function () { self.retryTimer = null; self.connect(); }, wait);
	};

	// ── Events ──────────────────────────────────────────────────────────────

	/** LoadLiveAndRecentEvents (JSON). */
	function loadEvents(fetchFn, api) {
		return fetchFn((api || API) + '/v2/Events/LoadLiveAndRecentEvents', { headers: { Accept: 'application/json' } })
			.then(function (r) { if (!r.ok) { throw new Error('Red Mist answered ' + r.status); } return r.json(); })
			.then(function (list) { return Array.isArray(list) ? list : []; });
	}

	/** The listed event with this id: { id, live, name, ... } or null. */
	function findEvent(list, eventId) {
		for (var i = 0; i < (list || []).length; i++) {
			if (String(list[i].eid) === String(eventId)) { return summary(list[i]); }
		}
		return null;
	}

	function summary(e) {
		return { id: e.eid, orgId: e.oid === undefined ? null : e.oid, live: !!e.l, name: String(e.en || ''), org: String(e.on || ''), date: String(e.ed || ''), track: String(e.t || ''), private: !!e.priv };
	}

	function words(s) {
		return String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(function (w) { return w.length > 2 && ['the', 'and', 'raceway', 'circuit', 'international', 'park', 'motorsports', 'speedway'].indexOf(w) < 0; });
	}
	function overlap(a, b) {
		var bw = words(b);
		return words(a).filter(function (w) { return bw.indexOf(w) >= 0; }).length;
	}

	/**
	 * Red Mist events that could be this RaceWorks event, best first: its
	 * date inside our days (or within 3 days of them), then the track's name,
	 * then the series' (Red Mist's organization). want: { start, end
	 * (YYYY-MM-DD), track, series }. Each: summary + { score, why }.
	 */
	function suggest(list, want) {
		var start = Date.parse(want.start || '');
		var end = Date.parse(want.end || want.start || '');
		var out = [];
		(list || []).forEach(function (e) {
			var s = summary(e);
			var d = Date.parse(s.date);
			if (!isFinite(d) || !isFinite(start)) { return; }
			var day = 86400000;
			var off = d < start ? (start - d) / day : (d > end ? (d - end) / day : 0);
			if (off > 3) { return; }
			var why = [];
			var score = 0;
			if (off === 0) { score += 4; why.push('date'); } else { score += 1; }
			if (want.track && overlap(want.track, s.track) > 0) { score += 3; why.push('track'); }
			if (want.series && (overlap(want.series, s.org) > 0 || overlap(want.series, s.name) > 0)) { score += 2; why.push('series'); }
			out.push(Object.assign(s, { score: score, why: why }));
		});
		out.sort(function (a, b) { return b.score - a.score || (a.live === b.live ? 0 : a.live ? -1 : 1) || b.id - a.id; });
		return out;
	}

	/** The organizations with events in the list, the one with the newest event first: [{ name, count }]. */
	function orgs(list) {
		var seen = {};
		var out = [];
		(list || []).slice().sort(function (a, b) { return Date.parse(b.ed) - Date.parse(a.ed) || b.eid - a.eid; }).forEach(function (e) {
			var name = String(e.on || '');
			if (name === '') { return; }
			if (!seen[name]) { seen[name] = { name: name, count: 0 }; out.push(seen[name]); }
			seen[name].count++;
		});
		return out;
	}

	/** The listed events, newest first, of one organization by name (empty: every organization): summaries. */
	function browse(list, org) {
		return (list || []).filter(function (e) { return !org || String(e.on || '') === org; })
			.map(summary)
			.sort(function (a, b) { return Date.parse(b.date) - Date.parse(a.date) || b.id - a.id; });
	}

	/**
	 * Events that share a date and a track with an event of another organization (ChampCar runs two
	 * organizations per weekend, each with its own timing feed): the set of their ids, as { id: true }.
	 */
	function twins(list) {
		var by = {};
		(list || []).forEach(function (e) {
			var k = String(e.ed || '') + '|' + String(e.t || '').toLowerCase();
			(by[k] = by[k] || []).push(e);
		});
		var out = {};
		Object.keys(by).forEach(function (k) {
			var group = by[k];
			var orgIds = {};
			group.forEach(function (e) { orgIds[e.oid] = true; });
			if (Object.keys(orgIds).length > 1) { group.forEach(function (e) { out[e.eid] = true; }); }
		});
		return out;
	}

	/** What a feed's stored laps (one car's LoadCarLaps rows, or a session's) carry: { drivers, gps, pitStats }. */
	function featuresOf(rows) {
		var f = { drivers: false, gps: false, pitStats: false };
		(rows || []).forEach(function (r) {
			if (r.dn) { f.drivers = true; }
			if (r.lat || r.lon) { f.gps = true; }
			if (r.pdm || r.psc || r.lpsd) { f.pitStats = true; }
		});
		return f;
	}

	/**
	 * An event's feed, read from what Red Mist stores: its sessions, the one with the most cars (of the
	 * latest PROBE_SESSIONS), and one of its cars' laps for the features. Resolves { sessions, session:
	 * { id, name }, cars, lapData, pitReport, features } or null when the event has no session. A few
	 * small requests; a session's laps are never read.
	 */
	var PROBE_SESSIONS = 4;
	var PROBE_CARS = 3;
	var PROBE_TRIES = 9;
	function probe(fetchFn, eventId, api) {
		var base = api || API;
		var ev = encodeURIComponent(eventId);
		function json(path) {
			return fetchFn(base + path, { headers: { Accept: 'application/json' } }).then(function (r) { if (!r.ok) { throw new Error('Red Mist answered ' + r.status); } return r.json(); });
		}
		return json('/Events/LoadSessions?eventId=' + ev).then(function (list) {
			list = Array.isArray(list) ? list : [];
			var recent = list.slice().sort(function (a, b) { return Date.parse(b.st) - Date.parse(a.st); }).slice(0, PROBE_SESSIONS);
			if (!recent.length) { return null; }
			return Promise.all(recent.map(function (x) {
				return json('/Exports/GetAvailability?eventId=' + ev + '&sessionId=' + x.sid).then(function (a) { return { x: x, a: a || {} }; });
			})).then(function (got) {
				var best = got[0];
				got.forEach(function (g) { if ((g.a.carNumbers || []).length > (best.a.carNumbers || []).length) { best = g; } });
				var cars = best.a.carNumbers || [];
				var out = { sessions: list.length, session: { id: best.x.sid, name: String(best.x.n || '') }, cars: cars.length, lapRows: 0, lapData: !!best.a.lapDataAvailable, pitReport: !!best.a.pitReportAvailable, features: featuresOf([]) };
				if (!cars.length) { return out; }
				// A car that never ran, or never pitted, says little: the laps of the first cars that have any (PROBE_CARS of them, asked PROBE_CARS at a time, at most PROBE_TRIES cars), together.
				var withLaps = 0;
				var rows = [];
				function next(from) {
					if (withLaps >= PROBE_CARS || from >= Math.min(cars.length, PROBE_TRIES)) { return Promise.resolve(); }
					var batch = cars.slice(from, Math.min(from + PROBE_CARS - withLaps, PROBE_TRIES));
					return Promise.all(batch.map(function (n) {
						return json('/Events/LoadCarLaps?eventId=' + ev + '&sessionId=' + best.x.sid + '&carNumber=' + encodeURIComponent(n));
					})).then(function (lists) {
						lists.forEach(function (l) { if (Array.isArray(l) && l.length) { withLaps++; rows = rows.concat(l); } });
						return next(from + batch.length);
					});
				}
				return next(0).then(function () {
					out.lapRows = rows.length;
					out.features = featuresOf(rows);
					return out;
				});
			});
		});
	}

	/** probe()'s answer as help text: { lead, lacks: [short sentences] }; what the feed lacks, so the sheet isn't blamed. */
	function capability(info) {
		if (!info) { return { lead: 'Red Mist has no session for this event yet.', lacks: [] }; }
		var f = info.features || {};
		// No laps read: what the feed carries is unknown, so nothing is said to be missing.
		if (!info.lapRows) { return { lead: info.lapData ? 'Couldn’t read this feed’s laps.' : 'No stored laps yet; the sheet fills when the race runs.', lacks: [] }; }
		var lacks = [];
		if (!f.drivers) { lacks.push('No driver names: laps show the team only.'); }
		if (!f.gps) { lacks.push('No GPS: the track map can’t place rivals.'); }
		if (!f.pitStats) { lacks.push('No pit durations: stops show their lap only.'); }
		if (!info.pitReport) { lacks.push('No pit report: stop totals show —.'); }
		var has = [];
		if (f.drivers) { has.push('driver names'); }
		if (f.gps) { has.push('GPS'); }
		if (f.pitStats) { has.push('pit durations'); }
		return { lead: 'This feed: laps, gaps, classes and flags' + (has.length ? ', ' + has.join(', ') : '') + '.', lacks: lacks };
	}

	/**
	 * Answers that arrive late must not overwrite newer ones: take() makes a ticket for each request, current(ticket)
	 * is true only for the newest, and drop() (the field was edited) makes every ticket out stale.
	 */
	function latest() {
		var n = 0;
		return { take: function () { return ++n; }, current: function (t) { return t === n; }, drop: function () { n++; } };
	}

	/** A pasted Red Mist link (redmist.racing/event/540) or a bare number → the event id; null if neither. */
	function eventIdFrom(text) {
		var t = String(text || '').trim();
		var m = /\/event\/(\d+)/i.exec(t) || /^(\d+)$/.exec(t) || /eventId=(\d+)/i.exec(t);
		return m ? Number(m[1]) : null;
	}

	return {
		API: API, HUB: HUB, hubOf: hubOf, FLAGS: FLAGS, Session: Session, Hub: Hub, Feed: Feed,
		frame: frame, unframe: unframe, handshakeReply: handshakeReply, HANDSHAKE: HANDSHAKE,
		loadEvents: loadEvents, findEvent: findEvent, suggest: suggest, orgs: orgs, browse: browse, twins: twins, featuresOf: featuresOf, probe: probe, capability: capability, latest: latest, eventIdFrom: eventIdFrom,
		CAR_INDEX: C, SESSION_INDEX: S, CAR_KEYS: CAR_KEYS, carFromJson: carFromJson
	};
}));
