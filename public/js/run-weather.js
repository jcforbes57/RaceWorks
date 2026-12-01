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
		var text = el('div', 'wx-text');
		var top = el('div', 'wx-top');
		top.appendChild(el('strong', '', w.label));
		top.appendChild(el('span', 'wx-temp', w.temp));
		top.appendChild(el('span', 'wx-rain' + (w.rain_pct >= 40 ? ' wet' : ''), w.rain_pct + '% rain'));
		text.appendChild(top);
		var line = el('div', 'wx-line');
		// The arrow points where the wind is going (from + 180°).
		var arrow = el('span', 'wx-arrow', '↑');
		arrow.style.transform = 'rotate(' + ((Number(w.wind_deg) || 0) + 180) + 'deg)';
		arrow.title = 'Wind from ' + w.wind;
		line.appendChild(arrow);
		line.appendChild(el('span', '', w.wind + (w.gust ? ', gusts ' + w.gust : '')));
		line.appendChild(el('span', 'wx-when', w.when));
		text.appendChild(line);
		if (w.rain && w.rain.length) {
			text.appendChild(el('div', 'wx-spell', 'Rain ' + w.rain.join(', then ')));
		}
		box.appendChild(text);
		box.title = 'Forecast for ' + w.track + ' (Open-Meteo)';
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
