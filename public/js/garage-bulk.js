/*
 * garage-bulk.js — the Add parts page suggests the next set in the series.
 *
 * Picking a part type fills "Also make a set named" with the next name in
 * that type's series (979-T24 → 979-T25, from src/PartNaming.php) and the
 * serial numbers with that name plus each corner, joined the way the type's
 * newest set is (979-T25-FL… or 979-T25FL…). Changing the set name rewrites
 * the serials to match.
 *
 * A suggestion only goes in a box that is empty or still holds the last
 * suggestion: anything typed by hand is left alone.
 */
(function () {
	'use strict';

	var bootEl = document.getElementById('naming-boot');
	var form = document.querySelector('form.resource-form');
	if (!bootEl || !form) { return; }
	var types = JSON.parse(bootEl.textContent || '{}') || {};
	var typeSel = form.elements.part_type_id;
	var axleSel = form.elements.axle;
	var setBox = form.elements.set_name;
	var serialBox = form.elements.serials;
	if (!typeSel || !setBox || !serialBox) { return; }

	// The value each box got from the last suggestion; a box still holding it may be replaced.
	var suggested = { set: null, serials: null };

	function untouched(box, last) {
		return box.value.trim() === '' || box.value === last;
	}

	function current() {
		return types[typeSel.value] || null;
	}

	// The positions a set of this type covers: an axle set only that axle's (FL, FR or RL, RR).
	function positions(t) {
		if (!t.axleSets) { return t.positions; }
		var axle = axleSel ? axleSel.value : '';
		if (axle !== 'front' && axle !== 'rear') { return []; }
		var first = axle === 'front' ? 'F' : 'R';
		return t.positions.filter(function (p) { return p.charAt(0).toUpperCase() === first; });
	}

	function nextSetName(t) {
		var axle = t.axleSets && axleSel ? axleSel.value : '';
		return t.sets[axle] || t.sets[''] || null;
	}

	function serialsFor(t, name) {
		return positions(t).map(function (p) { return name + t.joiner + p; }).join('\n');
	}

	// Fill the set name (when it's free) and the serials (when they're free) for the chosen type.
	function suggest() {
		var t = current();
		if (!t) { return; }
		var name = nextSetName(t);
		if (name && untouched(setBox, suggested.set)) {
			setBox.value = name;
			suggested.set = name;
		}
		followName();
	}

	// The serials follow the set name, as long as nobody has typed their own.
	function followName() {
		var t = current();
		var name = setBox.value.trim();
		if (!t || !name || !untouched(serialBox, suggested.serials)) { return; }
		var list = serialsFor(t, name);
		if (list) {
			serialBox.value = list;
			suggested.serials = list;
		}
	}

	typeSel.addEventListener('change', suggest);
	if (axleSel) { axleSel.addEventListener('change', suggest); }
	setBox.addEventListener('input', followName);
	suggest();
})();
