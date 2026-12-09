/*
 * plan-inputs-core.js: which plan settings decide each figure of the Plan
 * numbers window (RWStrategy.planSummary), so the window can link each figure
 * to the fields that set it. Every input here is a field of the plan's
 * settings form (/plans/<id>/edit#f_<field>).
 *
 *   PlanInputs.inputsFor('fuelStops', { fueling: 'rig' }) -> [{ key, field, label }]
 *
 * Tested by `node tests/plan-inputs.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.PlanInputs = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	/** input key -> the plan field and its short name in a "set by" line. */
	var INPUTS = {
		capacity: { field: 'tank_capacity_l', label: 'tank', from: { links: 'car', name: 'car' } },
		reserve: { field: 'reserve_l', label: 'reserve' },
		rate: { field: 'fuel_per_lap_l', label: 'fuel/lap' },
		length: { field: 'race_length_ms', label: 'race length' },
		target: { field: 'target_lap_ms', label: 'target lap', from: { links: 'event', name: 'event' } },
		track: { field: 'track_length_km', label: 'track length' },
		fill: { field: 'full_fill_seconds', label: 'fill time' },
		start: { field: 'start_fuel_l', label: 'start fuel' },
		required: { field: 'required_stops', label: 'required stops' },
		jug: { field: 'jug_fill_l', label: 'jug size' }
	};

	// The keys of planSummary's figures (and the jug figure), and the inputs behind each, as the engine computes them:
	// laps per tank = (capacity - reserve) / fuel per lap; total laps = race length / target lap; and so on.
	var FUEL_STOPS = ['length', 'target', 'rate', 'start', 'capacity', 'reserve'];
	var FIGURES = {
		lapsPerTank: ['capacity', 'reserve', 'rate'],
		timePerTank: ['capacity', 'reserve', 'rate', 'target'],
		totalLaps: ['length', 'target'],
		totalFuel: ['length', 'target', 'rate'],
		distance: ['length', 'target', 'track'],
		refuelRate: ['capacity', 'fill'],
		fuelStops: FUEL_STOPS,
		plannedStops: ['required'].concat(FUEL_STOPS),
		fullFill: ['fill'],   // capacity / (capacity / fill): the tank size cancels
		jug: ['jug']
	};

	function inputsFor(figure) {
		return (FIGURES[figure] || []).map(function (key) { return { key: key, field: INPUTS[key].field, label: INPUTS[key].label }; });
	}

	/**
	 * The links for a figure's "set by" line: [{ label, href }]. An input is edited on the plan's settings form
	 * (links.plan); one the plan leaves blank (tank, target lap) is the car's or the event's, edited on that form
	 * (links.car, links.event), and says so: "tank (car)". A link with no address (no right to edit) is left out.
	 * `fieldIds` are the form fields' ids: the plan's, the car's and the event's all use f_<field>.
	 */
	function linksFor(figure, plan, links) {
		var out = [];
		(FIGURES[figure] || []).forEach(function (key) {
			var input = INPUTS[key];
			var blank = !plan || plan[input.field] === null || plan[input.field] === undefined || plan[input.field] === '';
			var from = blank && input.from && links && links[input.from.links] ? input.from : null;
			var base = from ? links[from.links] : (links ? links.plan : null);
			if (base) { out.push({ label: input.label + (from ? ' (' + from.name + ')' : ''), href: base + '#f_' + input.field, key: key }); }
		});
		return out;
	}

	return { inputsFor: inputsFor, linksFor: linksFor, FIGURES: FIGURES };
});
