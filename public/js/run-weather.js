/*
 * Run sheet header forecast: condition icon and text, chance of rain,
 * temperature, wind (an arrow pointing where the wind blows, the compass
 * point it comes from, and speed) and rain spells during the session.
 * The server works it all out (StrategyController::weather); this only
 * draws it, and asks again every 10 minutes.
 */
(function () {
	'use strict';
	var box = document.getElementById('strat-weather');
	if (!box) { return; }

	function el(tag, cls, text) {
		var e = document.createElement(tag);
		if (cls) { e.className = cls; }
		if (text !== undefined && text !== null) { e.textContent = text; }
		return e;
	}

	function draw(w) {
		box.textContent = '';
		box.hidden = false;
		if (w.unavailable) {
			box.appendChild(el('span', 'wx-none', w.unavailable));
			return;
		}
		var img = el('img', 'wx-icon');
		img.src = w.icon;
		img.alt = '';
		box.appendChild(img);
		// One compact line: temperature, wind (arrow = where it blows, S13 g26) and
		// the chance of rain. The condition, full wind text, rain spells and
		// when the forecast is for are in the hover title. A phone shows the
		// rain only at 30% or more (CSS, .wx-rain.lo).
		box.appendChild(el('b', 'wx-temp', w.temp));
		var arrow = el('span', 'wx-arrow', '↑');
		arrow.style.transform = 'rotate(' + ((Number(w.wind_deg) || 0) + 180) + 'deg)';
		box.appendChild(arrow);
		box.appendChild(el('span', 'wx-wind', w.wind.replace(/\s+/g, '') + (w.gust ? ' g' + String(w.gust).replace(/\D+/g, '') : '')));
		box.appendChild(el('span', 'wx-rain' + (w.rain_pct >= 40 ? ' wet' : '') + (w.rain_pct < 30 ? ' lo' : ''), w.rain_pct + '% rain'));
		box.title = [w.label, w.temp, w.rain_pct + '% rain', 'wind ' + w.wind + (w.gust ? ', gusts ' + w.gust : ''),
			w.rain && w.rain.length ? 'rain ' + w.rain.join(', then ') : '', 'forecast: ' + w.when, 'Open-Meteo, ' + w.track].filter(Boolean).join(' · ');
	}

	function load() {
		fetch(box.dataset.url, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
			.then(function (r) { if (!r.ok) { throw new Error(r.status); } return r.json(); })
			.then(draw)
			.catch(function () { /* keep what's shown; try again next time */ });
	}
	load();
	setInterval(load, 600000);
})();
