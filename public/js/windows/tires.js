/*
 * windows/tires.js: the Tires window: the set on the car, its laps, and fitting another set. A part of the run sheet
 * (strategy.js builds it with the page context P; tests/lint/sheet-parts.test.js).
 */
window.RWSheetParts = window.RWSheetParts || {};
window.RWSheetParts.tires = function (P) {
	'use strict';
	var RWSave = P.RWSave;
	var boot = P.boot;
	var planId = P.planId;
	var CF = P.CF;
	var sheetPost = P.sheetPost;
	var TI = P.TI;
	var setById = P.setById;
	var serialOf = P.serialOf;
	var setLabel = P.setLabel;
	var tireSelect = P.tireSelect;
	var cell = P.cell;
	var $ = P.$;
	var state = P.state;
	var adoptRevision = P.adoptRevision;
	var render = P.render;
	var redrawBlocked = P.redrawBlocked;
	var holdFields = P.holdFields;

	// Tires panel: what's on the car now; starting tires can be set here.
	function renderTires(s) {
		var box = $('tires-panel');
		if (!box || redrawBlocked(box)) { return; }   // don't redraw under someone choosing
		holdFields(box);
		box.textContent = '';
		var head = document.createElement('div');
		head.className = 'tires-now';
		head.appendChild(cell('span', 'Tires', 'lbl'));
		if (s.tires && Object.keys(s.tires).length) {
			head.appendChild(cell('strong', setLabel(s.tireSetId, s.tires)));
			TI.positions.forEach(function (pos) { head.appendChild(cell('span', pos + ' ' + serialOf(s.tires[pos]), 'tire-serial')); });
			head.appendChild(cell('span', s.lapsOnTires + (s.lapsOnTires === 1 ? ' lap' : ' laps') + ' on these', 'muted'));
		} else {
			if (TI.tires.length) { head.appendChild(cell('span', 'None chosen: set the starting tires to count laps against them.', 'muted')); }
		}
		box.appendChild(head);
		if (!TI.tires.length) {
			// Nothing to choose from yet: say where tires come from, and go there.
			var none = document.createElement('p');
			none.className = 'muted small';
			none.appendChild(document.createTextNode('No tires in Parts yet: add tires there to record laps against them. '));
			var gl = cell('a', 'Open Parts', 'btn btn-small');
			gl.href = '/parts';
			none.appendChild(gl);
			box.appendChild(none);
		}
		if (TI.tires.length && !boot.canEdit) { box.appendChild(cell('p', 'View only: someone who can edit sets the starting tires.', 'muted small')); }
		if (!boot.canEdit || !TI.tires.length) { return; }

		var start = state.plan.start_tires || { set_id: null, tires: {} };
		var det = document.createElement('details');
		det.className = 'tires-start';
		if (state.tiresOpen) { det.open = true; }
		det.addEventListener('toggle', function () { state.tiresOpen = det.open; });
		det.appendChild(cell('summary', 'Starting tires'));
		var row = document.createElement('div');
		row.className = 'tire-pick';
		var setSel = document.createElement('select');
		setSel.appendChild(cell('option', 'Choose a set…'));
		setSel.lastChild.value = '';
		TI.sets.forEach(function (st) { var o = cell('option', st.name); o.value = st.id; setSel.appendChild(o); });
		setSel.value = start.set_id || '';
		row.appendChild(labelled('Set', setSel));
		var corners = {};
		TI.positions.forEach(function (pos) {
			corners[pos] = tireSelect(start.tires[pos]);
			row.appendChild(labelled(pos, corners[pos]));
		});
		// Choosing a set fills the four corners; any corner can then be changed.
		setSel.addEventListener('change', function () {
			var st = setById[setSel.value];
			if (st) { TI.positions.forEach(function (pos) { corners[pos].value = st.tires[pos] || ''; }); }
		});
		var save = cell('button', 'Save starting tires', 'btn rw-save');
		save.type = 'button';
		det.appendChild(row);
		det.appendChild(RWSave.row(document, save));
		// The starting tires as this form was drawn: the base its save is merged from.
		var tiresBase = { start_tires: CF.baseOf(state.plan, ['start_tires']).start_tires };
		var tiresSave = RWSave.wire(save, {
			key: 'starting-tires', watch: row,
			save: function () {
				var tires = {};
				TI.positions.forEach(function (pos) { if (corners[pos].value) { tires[pos] = corners[pos].value; } });
				return RWConflictUI.saving(sheetPost, box, '/strategy/' + planId + '/tires', { set_id: setSel.value || null, tires: tires, base: tiresBase }, {
					format: function (path, v) { return v && v.set_id && setById[v.set_id] ? setById[v.set_id].name : (v ? 'Other tires' : 'None'); },
					theirs: function (c) { if (c.current) { state.plan = c.current; render(); } },
					retry: function (send) { tiresSave.run(send); }
				});
			},
			done: function (res) {
				state.plan = res.plan;
				adoptRevision(res.revision);
				state.tiresOpen = false;
				render();
			},
			error: function (err) { return CF.heldText(err) || 'Could not save the tires. Check the connection.'; }
		});
		box.appendChild(det);
	}
	function labelled(text, control) {
		var wrap = document.createElement('label');
		wrap.className = 'tire-corner';
		wrap.appendChild(cell('span', text));
		wrap.appendChild(control);
		return wrap;
	}

	return {
		renderTires: renderTires,
		labelled: labelled
	};
};
