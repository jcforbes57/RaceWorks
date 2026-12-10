/*
 * strategy-fuel-plan.js: the run sheet's fuel plan box, for the strategy engine (strategy-engine.js re-exports it as
 * RWStrategy.fuelPlan). Pure: node tests/strategy-engine.test.js.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory(require('./strategy-util.js'));
	} else {
		root.RWStrategyFuelPlan = factory(root.RWStrategyUtil);
	}
})(typeof self !== 'undefined' ? self : this, function (Util) {
	'use strict';
	var num = Util.num;

	/**
	 * Fuel for a session without fuel stops (sprint race, practice,
	 * qualifying): the team workbook's Fuel tab.
	 *
	 * Before the session:
	 *   est. max laps   = session length ÷ regular lap time
	 *   max required    = L/lap × max laps + reserve + transit/warm-up
	 *   required        = L/lap × intended laps + reserve + transit/warm-up
	 *   intended laps left blank → the most the session allows: max laps
	 *     rounded up, as the lap under way when time runs out is still run
	 * After it (laps from the lap log, pace laps not counted):
	 *   pump used = installed − pumped out          → ÷ laps = pump L/lap
	 *   dash used = dash level start − dash level end → ÷ laps = dash L/lap
	 * All litres; the page shows kg with the event's fuel density.
	 *
	 * inp: { sessionMs, lapMs, rate, reserve, transit, intendedLaps, capacity,
	 *        installed, pumpout, dashStart, dashEnd, lapsRun }
	 */
	function fuelPlan(inp) {
		var rate = num(inp.rate);
		var extra = (num(inp.reserve) || 0) + (num(inp.transit) || 0);
		var out = { maxLaps: null, maxReq: null, req: null, overCapacity: false, intendedOver: false,
			pumpUsed: null, pumpRate: null, dashUsed: null, dashRate: null };
		var lapMs = num(inp.lapMs);
		if (num(inp.sessionMs) > 0 && lapMs > 0) {
			out.maxLaps = num(inp.sessionMs) / lapMs;
			if (rate !== null) { out.maxReq = rate * out.maxLaps + extra; }
		}
		var intended = num(inp.intendedLaps);
		out.intendedDefault = false;
		if (intended === null && out.maxLaps !== null) {
			intended = Math.ceil(out.maxLaps - 1e-9);
			out.intendedDefault = true;
		}
		out.intended = intended;
		if (rate !== null && intended !== null) {
			out.req = rate * intended + extra;
			out.intendedOver = out.maxLaps !== null && intended > out.maxLaps + 1e-9;
		}
		var cap = num(inp.capacity);
		if (cap) {
			out.overCapacity = out.req !== null && out.req > cap + 1e-9;
			out.maxOverCapacity = out.maxReq !== null && out.maxReq > cap + 1e-9;
		}
		var laps = num(inp.lapsRun);
		if (num(inp.installed) !== null && num(inp.pumpout) !== null) {
			out.pumpUsed = num(inp.installed) - num(inp.pumpout);
			out.pumpRate = laps ? out.pumpUsed / laps : null;
		}
		if (num(inp.dashStart) !== null && num(inp.dashEnd) !== null) {
			out.dashUsed = num(inp.dashStart) - num(inp.dashEnd);
			out.dashRate = laps ? out.dashUsed / laps : null;
		}
		return out;
	}

	return {
		fuelPlan: fuelPlan
	};
});
