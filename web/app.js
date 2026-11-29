/* Hjemskjerm: one page, sub views slide in over home. Reads data/dashboard.json, which the
   fetcher on the Pi rewrites. The one outside call is Entur, for live departures.
   Kept to what Safari 15 runs: no optional chaining on calls, no top-level await. */
(function () {
  "use strict";

  var DATA_URL = "data/dashboard.json";
  var RELOAD_MS = 60 * 1000;          // re-read the JSON
  var IDLE_HOME_MS = 90 * 1000;       // back to home after this long untouched
  var STALE_MS = 60 * 60 * 1000;      // warn if the fetcher has not run for an hour
  var TRANSIT_MS = 60 * 1000;         // ask Entur for departures (5 min at night)
  var ENTUR_URL = "https://api.entur.io/journey-planner/v3/graphql";
    var NIGHT_FROM = 22, NIGHT_TO = 6;

  var DAYS = ["søndag", "mandag", "tirsdag", "onsdag", "torsdag", "fredag", "lørdag"];
  var DAYS_SHORT = ["Søn", "Man", "Tir", "Ons", "Tor", "Fre", "Lør"];
  var MONTHS = ["januar", "februar", "mars", "april", "mai", "juni", "juli", "august", "september", "oktober", "november", "desember"];
  var CAT_NAMES = { Running: "Løping", Strength: "Styrke", Flexibility: "Bevegelighet", Cycling: "Sykkel",
    Dance: "Dans", Boxing: "Boksing", "Stress relief": "Avspenning", Mama: "Mamma", Basket: "Basket" };

  var WEEKS_BACK = 2, WEEKS_AHEAD = 5;  // how far the arrows go; the fetcher keeps this window
  var state = { data: null, stamp: null, view: "home", satsDay: null, satsCat: load("satsCat", "all"), weekOffset: 0, stripOffset: 0, showWork: false };
  var calById = {};
  var personById = {};
  var events = [];
  var transit = { calls: null, failed: false, at: 0 };

  // ---------- helpers ----------
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function load(k, d) { try { var v = localStorage.getItem("hjem." + k); return v == null ? d : v; } catch (e) { return d; } }
  function save(k, v) { try { localStorage.setItem("hjem." + k, v); } catch (e) { /* private mode: fine */ } }
  function pad(n) { return n < 10 ? "0" + n : "" + n; }
  function hm(d) { return pad(d.getHours()) + ":" + pad(d.getMinutes()); }
  function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  function addDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
  function mondayOf(d) { return addDays(startOfDay(d), -((d.getDay() + 6) % 7)); }
  function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
  function parseDate(s) { var p = s.split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); } // local midnight, not UTC
  function isoWeek(d) {
    var t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    var day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day);
    return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7);
  }
  function dayLabel(d, now) {
    if (sameDay(d, now)) return "I dag";
    if (sameDay(d, addDays(now, 1))) return "I morgen";
    return DAYS[d.getDay()].charAt(0).toUpperCase() + DAYS[d.getDay()].slice(1) + " " + d.getDate() + ".";
  }
  function fmtInt(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, "\u00a0"); }
  function fmtNum(n) { return String(Math.round(n * 10) / 10).replace(".", ","); }
  function params() { var o = {}; location.search.replace(/[?&]([^=&]+)=?([^&]*)/g, function (_, k, v) { o[k] = decodeURIComponent(v); }); return o; }
  var QS = params();

  // ---------- weather symbols (MET symbol_code → drawing + Norwegian text) ----------
  var WX_TEXT = { clearsky: "Klarvær", fair: "Lettskyet", partlycloudy: "Delvis skyet", cloudy: "Skyet", fog: "Tåke",
    lightrain: "Lett regn", rain: "Regn", heavyrain: "Kraftig regn",
    lightrainshowers: "Lette regnbyger", rainshowers: "Regnbyger", heavyrainshowers: "Kraftige regnbyger",
    lightsleet: "Lett sludd", sleet: "Sludd", heavysleet: "Kraftig sludd",
    lightsleetshowers: "Lette sluddbyger", sleetshowers: "Sluddbyger", heavysleetshowers: "Kraftige sluddbyger",
    lightsnow: "Lett snø", snow: "Snø", heavysnow: "Kraftig snø",
    lightsnowshowers: "Lette snøbyger", snowshowers: "Snøbyger", heavysnowshowers: "Kraftige snøbyger" };
  function wxBase(code) { return String(code || "").replace(/_(day|night|polartwilight)$/, ""); }
  function wxText(code) {
    var b = wxBase(code), thunder = b.indexOf("thunder") >= 0;
    var t = WX_TEXT[b.replace("andthunder", "")] || "";
    return t + (thunder ? " og torden" : "");
  }
  function icon(code) {
    var b = wxBase(code), night = /_night$/.test(code || "");
    var sun = night
      ? '<path d="M27 9a12 12 0 1 0 12 15A10 10 0 0 1 27 9z" fill="var(--muted)" opacity=".75"/>'
      : '<circle cx="24" cy="22" r="9" fill="var(--sun)"/>';
    var smallSun = night
      ? '<path d="M19 6a8 8 0 1 0 9 10 7 7 0 0 1-9-10z" fill="var(--muted)" opacity=".75"/>'
      : '<circle cx="18" cy="15" r="7" fill="var(--sun)"/>';
    var cloud = '<path d="M13 38h22a8 8 0 0 0 .6-16A11 11 0 0 0 14.4 24 7 7 0 0 0 13 38z" fill="var(--muted)" opacity=".55"/>';
    var cloudHi = '<path d="M13 31h22a8 8 0 0 0 .6-16A11 11 0 0 0 14.4 17 7 7 0 0 0 13 31z" fill="var(--muted)" opacity=".6"/>';
    function drops(n) {
      var xs = n === 1 ? [24] : n === 2 ? [19, 29] : [15, 24, 33], s = "";
      xs.forEach(function (x) { s += '<path d="M' + x + ' 35l-2 6" stroke="var(--rain)" stroke-width="2.4" stroke-linecap="round"/>'; });
      return s;
    }
    function flakes(n) {
      var xs = n === 1 ? [24] : n === 2 ? [19, 29] : [15, 24, 33], s = "";
      xs.forEach(function (x) { s += '<circle cx="' + x + '" cy="39" r="2.2" fill="var(--muted)"/>'; });
      return s;
    }
    var n = /^light/.test(b) ? 1 : /^heavy/.test(b) ? 3 : 2;
    var showers = b.indexOf("showers") >= 0;
    var body;
    if (b === "clearsky") body = sun;
    else if (b === "fair") body = sun + '<path d="M22 40h16a6 6 0 0 0 .4-12 8 8 0 0 0-15.3 1.7A5.2 5.2 0 0 0 22 40z" fill="var(--muted)" opacity=".5"/>';
    else if (b === "partlycloudy") body = smallSun + cloud;
    else if (b === "cloudy") body = cloud;
    else if (b === "fog") body = '<path d="M10 20h28M8 27h32M12 34h24" stroke="var(--muted)" stroke-width="3" stroke-linecap="round" opacity=".7"/>';
    else {
      var precip = b.indexOf("snow") >= 0 ? flakes(n) : b.indexOf("sleet") >= 0 ? drops(1) + flakes(1) : drops(n);
      body = (showers ? smallSun : "") + cloudHi + precip;
      if (b.indexOf("thunder") >= 0) body += '<path d="M25 30l-4 7h4l-2 6" stroke="var(--sun)" stroke-width="2.2" fill="none" stroke-linejoin="round"/>';
    }
    return '<svg viewBox="0 0 48 48" aria-hidden="true">' + body + "</svg>";
  }

  // ---------- data ----------
  function normalise(d) {
    calById = {};
    var cals = (d.calendars && d.calendars.calendars) || [];
    cals.forEach(function (c) { calById[c.id] = c; });
    personById = {};
    ((d.calendars && d.calendars.people) || []).forEach(function (p) { personById[p.id] = p; });
    events = ((d.calendars && d.calendars.events) || []).map(function (e) {
      var s = e.all_day ? parseDate(e.start) : new Date(e.start);
      var en = e.all_day ? parseDate(e.end) : new Date(e.end);
      return { cal: e.cal, who: e.who || [], title: e.title, location: e.location, allDay: e.all_day, start: s, end: en };
    });
    // Garmin, when it is set up, replaces the training iCal feed: it also knows what was done.
    var g = d.garmin;
    if (g && g.items) {
      var feed = cals.filter(function (c) { return c.role === "training"; })[0];
      events = events.filter(function (e) { return !isTraining(e); });
      calById.garmin = { id: "garmin", name: "Trening", role: "training", color: (feed && feed.color) || "#C25E26" };
      g.items.forEach(function (it) {
        var day = parseDate(it.date);
        events.push({ cal: "garmin", who: g.person ? [g.person] : [], title: it.title, allDay: true, start: day, end: addDays(day, 1), garmin: it });
      });
    }
  }
  function eventsOn(day, filter) {
    var a = startOfDay(day), b = addDays(a, 1);
    return events.filter(function (e) {
      if (filter && !filter(e)) return false;
      return e.allDay ? (e.start < b && e.end > a) : (e.start < b && (e.end > a || +e.start === +a));
    });
  }
  // One person on the event → that person's colour; nobody (or everyone) → the calendar's own colour ("Felles").
  function personOf(e) { return e.who.length === 1 ? personById[e.who[0]] : null; }
  function colorOf(e) { var p = personOf(e); return p ? p.color : (calById[e.cal] && calById[e.cal].color) || "var(--accent)"; }
  function ownerName(e) { var p = personOf(e); return p ? p.name : (calById[e.cal] ? calById[e.cal].name : ""); }
  // Named days (red days, merkedager, fun days) for one date; Sunday counts as red too.
  function daysOn(d) {
    var key = d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
    return ((state.data.days && state.data.days.items) || []).filter(function (x) { return x.date === key; });
  }
  function isRed(d) { return d.getDay() === 0 || daysOn(d).some(function (x) { return x.kind === "red"; }); }
  function stripDayName(d) {
    var x = daysOn(d).filter(function (x) { return x.kind !== "fun"; })[0];
    return x ? '<span class="dname">' + esc(x.name) + "</span>" : "";
  }
  function isTraining(e) { var c = calById[e.cal]; return c && c.role === "training"; }
  function isWork(e) { var c = calById[e.cal]; return c && c.role === "work"; }
  function hasWork() { return Object.keys(calById).some(function (id) { return calById[id].role === "work"; }); }
  // The home calendar leaves training out (it has its own card); the work calendar only shows when toggled on.
  function onHome(e) { return !isTraining(e) && (state.showWork || !isWork(e)); }
  function onWeek(e) { return state.showWork || !isWork(e); }
  function chip(e, withTime) {
    var g = e.garmin;
    return '<span class="chip" style="--c:' + esc(colorOf(e)) + '"><span class="tx">' + (g && g.status !== "planned" ? "✓ " : "") +
      (withTime && !e.allDay ? "<i>" + hm(e.start) + "</i> " : "") + esc(e.title) + "</span></span>";
  }

  // ---------- home ----------
  function renderClock(now) {
    $("clock").textContent = hm(now);
    var names = state.data ? daysOn(now) : [];
    var line = names.map(function (x) {
      return '<span class="' + x.kind + '">' + (x.emoji ? x.emoji + " " : "") + esc(x.name) + "</span>";
    });
    if (!line.length && now.getDay() === 5) line.push('<span class="fun">🌮 Tacofredag</span>');
    $("date").innerHTML = '<b class="' + (state.data && isRed(now) ? "red" : "") + '">' + DAYS[now.getDay()].charAt(0).toUpperCase() +
      DAYS[now.getDay()].slice(1) + " " + now.getDate() + ". " + MONTHS[now.getMonth()] + "</b>" +
      '<span class="wk">Uke ' + isoWeek(now) + "</span>" + (line.length ? '<span class="names">' + line.join(" · ") + "</span>" : "");
  }

  function renderWeatherNow(now) {
    var w = state.data && state.data.weather;
    if (!w || !w.hours || !w.hours.length) { $("weather-now").innerHTML = '<span class="wx-text">Ingen værdata ennå</span>'; return; }
    var hours = w.hours.filter(function (h) { return new Date(h.time) > addHoursAgo(now, 1); });
    if (!hours.length) hours = w.hours;
    var cur = hours[0];
    var rainAt = null;
    for (var i = 0; i < Math.min(hours.length, 12); i++) if (hours[i].precip >= 0.2) { rainAt = new Date(hours[i].time); break; }
    var note = rainAt ? (i === 0 ? "Nedbør nå" : "Nedbør fra ca. kl. " + rainAt.getHours()) : "Opphold neste 12 timer";
    var strip = "";
    [3, 6, 9].forEach(function (k) {
      var h = hours[k]; if (!h) return;
      strip += '<span class="hour">' + pad(new Date(h.time).getHours()) + icon(h.symbol) + "<b>" + Math.round(h.temp) + "°</b>" +
        (h.precip >= 0.1 ? '<span class="mm">' + fmtNum(h.precip) + " mm</span>" : "") + "</span>";
    });
    $("weather-now").innerHTML = '<span class="wx-main">' + icon(cur.symbol) + '<span class="temp">' + Math.round(cur.temp) + "°</span>" +
      '<span class="wx-text"><b>' + esc(wxText(cur.symbol)) + "</b>" + esc(note) + skyLine(now) + "</span></span>" +
      '<span class="hours">' + strip + "</span>";
  }
  // "🌅 07:58 · 🌇 18:06 · Luftkvalitet lav", with a coloured dot for the air-quality class.
  function skyLine(now) {
    var parts = [], sun = state.data.sun, air = state.data.air;
    var day = sun && sun.days && sun.days.filter(function (d) { return sameDay(parseDate(d.date), now); })[0];
    if (day && day.rise && day.set) parts.push("🌅 " + hm(new Date(day.rise)) + "  🌇 " + hm(new Date(day.set)));
    if (air && air.level) {
      var later = air.later ? ", " + air.later.level + " fra kl. " + pad(new Date(air.later.from).getHours()) : "";
      parts.push('<span class="aq aq-' + esc(air.level.replace(" ", "-")) + '"></span>Luftkvalitet ' + esc(air.level) + esc(later));
    }
    return parts.length ? '<span class="sky">' + parts.join(" · ") + "</span>" : "";
  }
  function addHoursAgo(d, h) { return new Date(d.getTime() - h * 3600e3); }

  function renderLegend() {
    var html = "", items = [];
    Object.keys(calById).forEach(function (id) {
      var r = calById[id].role;
      if (r !== "training" && (r !== "work" || state.showWork)) items.push(calById[id]);
    });
    Object.keys(personById).forEach(function (id) { items.push(personById[id]); });
    items.forEach(function (c) {
      html += '<span><span class="dot" style="background:' + esc(c.color) + '"></span>' + esc(c.name) + "</span>";
    });
    if (hasWork()) html += '<button class="toggle tap' + (state.showWork ? " on" : "") + '" id="work-toggle">' +
      (state.showWork ? "Skjul jobb" : "Vis jobb") + "</button>";
    $("legend").innerHTML = html;
  }

  function renderToday(now) {
    var list = eventsOn(now, onHome), allDay = list.filter(function (e) { return e.allDay; });
    var timed = list.filter(function (e) { return !e.allDay; }).sort(function (a, b) { return a.start - b.start; });
    var html = "";
    if (allDay.length) html += '<div class="allday">' + allDay.map(function (e) { return chip(e, false); }).join("") + "</div>";
    if (!timed.length && !allDay.length) html += '<div class="empty">Ingen avtaler i dag.</div>';
    // Show what is left of the day first; keep at most one finished item for context.
    var past = timed.filter(function (e) { return e.end <= now; });
    var rest = timed.filter(function (e) { return e.end > now; });
    var shown = past.slice(-1).concat(rest), max = allDay.length ? 6 : 7;
    shown.slice(0, max).forEach(function (e) {
      var cls = e.end <= now ? " past" : e.start <= now ? " current" : "";
      html += '<div class="ev' + cls + '" style="--c:' + esc(colorOf(e)) + '"><time>' + hm(e.start) + '</time><span class="t">' + esc(e.title) +
        '</span><span class="sub">' + esc(e.location ? ownerName(e) + " · " + e.location : ownerName(e)) + "</span></div>";
    });
    if (shown.length > max) html += '<div class="overflow">+ ' + (shown.length - max) + " til i dag</div>";
    $("today").innerHTML = html;
  }

  function weekLabel(monday) {
    var end = addDays(monday, 6);
    return "Uke " + isoWeek(monday) + " · " + monday.getDate() + ". " + MONTHS[monday.getMonth()].slice(0, 3) +
      " – " + end.getDate() + ". " + MONTHS[end.getMonth()].slice(0, 3);
  }

  // Monday to Sunday, always; the arrows page whole weeks.
  function renderWeekStrip(now) {
    var monday = addDays(mondayOf(now), state.stripOffset * 7), today = startOfDay(now), html = "";
    $("strip-title").textContent = (state.stripOffset === 0 ? "Denne uka · " : "") + weekLabel(monday);
    $("strip-prev").disabled = state.stripOffset <= -WEEKS_BACK;
    $("strip-next").disabled = state.stripOffset >= WEEKS_AHEAD;
    for (var i = 0; i < 7; i++) {
      var d = addDays(monday, i), list = eventsOn(d, onHome).sort(function (a, b) { return (b.allDay - a.allDay) || (a.start - b.start); });
      var cls = (sameDay(d, today) ? " is-today" : d < today ? " past" : "") + (isRed(d) ? " red" : "");
      html += '<span class="day-col' + cls + '"><h3>' + DAYS_SHORT[d.getDay()] + " <span>" + d.getDate() + "</span></h3>" + stripDayName(d) +
        list.slice(0, 4).map(function (e) { return chip(e, true); }).join("") +
        (list.length > 4 ? '<span class="overflow">+ ' + (list.length - 4) + "</span>" : "") + "</span>";
    }
    $("week-strip").innerHTML = html;
  }

  // ---------- departures (live from Entur) ----------
  function fetchTransit() {
    var t = state.data && state.data.transit;
    if (!t || !t.stop_place) return;
    // The whole stop in one call: the home card picks its platforms, the bus sheet shows them all.
    var q = '{ stopPlace(id: ' + JSON.stringify(t.stop_place) + ') { quays { id estimatedCalls(numberOfDepartures: 14, timeRange: 7200) {' +
      ' expectedDepartureTime aimedDepartureTime realtime cancellation destinationDisplay { frontText }' +
      ' serviceJourney { line { publicCode } } } } } }';
    var x = new XMLHttpRequest();
    x.open("POST", ENTUR_URL);
    x.setRequestHeader("Content-Type", "application/json");
    x.setRequestHeader("ET-Client-Name", t.client_name || "hjemskjerm");  // Entur asks every client to name itself
    x.timeout = 15000;
    x.onload = function () {
      try {
        var calls = [];
        JSON.parse(x.responseText).data.stopPlace.quays.forEach(function (qu) {
          calls = calls.concat(qu.estimatedCalls.map(function (c) {
            return { quay: qu.id, line: c.serviceJourney.line.publicCode, to: c.destinationDisplay.frontText,
                     at: new Date(c.expectedDepartureTime), aimed: new Date(c.aimedDepartureTime), realtime: c.realtime,
                     cancelled: c.cancellation };
          }));
        });
        transit.calls = calls.sort(function (a, b) { return a.at - b.at; });
        transit.failed = false; transit.at = Date.now();
      } catch (e) { transit.failed = true; }
      transitChanged();
    };
    x.onerror = x.ontimeout = function () { transit.failed = true; transitChanged(); };
    x.send(JSON.stringify({ query: q }));
  }
  // The departures card can change height, so the SATS card is rebuilt and refitted under it.
  function transitChanged() {
    var n = now(); renderTransit(n); renderSatsCard(n); fitSatsCard();
    if (state.view === "bus") renderBus(n);
  }
  (function pollTransit() {
    fetchTransit();
    var h = new Date().getHours();
    setTimeout(pollTransit, h >= NIGHT_FROM || h < NIGHT_TO ? 5 * TRANSIT_MS : TRANSIT_MS);
  })();

  function departs(at, now) {
    var min = Math.floor((at - now) / 60000);
    return min < 1 ? "nå" : min <= 15 ? min + " min" : hm(at);
  }
  // Live (tracked) departures get a pulsing dot; 2+ minutes late turns red with the delay;
  // timetable-only times are grey and say "ca.".
  var LATE_MS = 2 * 60000;
  function whenHtml(c, now) {
    if (c.cancelled) return '<span class="when cancelled">Innstilt</span>';
    var late = c.realtime && c.at - c.aimed >= LATE_MS;
    return '<span class="when' + (c.realtime ? " live" : " sched") + (late ? " late" : "") + '">' + (c.realtime ? '<i class="pulse"></i>' : "ca. ") +
      departs(c.at, now) + (late ? '<small>+' + Math.round((c.at - c.aimed) / 60000) + "</small>" : "") + "</span>";
  }

  function renderTransit(now) {
    var t = state.data && state.data.transit, card = $("transit-card");
    if (!t) { card.hidden = true; return; }
    card.hidden = false;
    var skip = t.exclude_lines || [], hi = t.highlight || [];
    var list = (transit.calls || []).filter(function (c) {
      return c.at > now - 30000 && (t.quays || []).indexOf(c.quay) >= 0 && skip.indexOf(c.line) < 0;
    }).slice(0, 3);
    var html = '<span class="transit-head"><span class="label">Buss · ' + esc(t.name || "") + (t.direction ? " " + esc(t.direction) : "") +
      '</span><span class="more">Alle ›</span></span>';
    if (!transit.calls) html += '<span class="empty">' + (transit.failed ? "Får ikke kontakt med Entur." : "Henter avganger …") + "</span>";
    else if (!list.length) html += '<span class="empty">Ingen avganger de neste to timene.</span>';
    // Side by side, so the card stays one row high and SATS keeps its room.
    if (list.length) html += '<div class="deps">' + list.map(function (c) {
      return '<div class="dep' + (c.cancelled ? " cancelled" : "") + '"><span class="top"><span class="line' + (hi.indexOf(c.line) >= 0 ? " hi" : "") + '">' +
        esc(c.line) + '</span><span class="to">' + esc(c.to) + "</span></span>" + whenHtml(c, now) + "</div>";
    }).join("") + "</div>";
    // Old numbers are worse than none: say so when Entur has been unreachable for a while.
    if (transit.calls && transit.failed && Date.now() - transit.at > 5 * 60000) html += '<span class="stale">Ikke oppdatert siden ' + hm(new Date(transit.at)) + "</span>";
    card.innerHTML = html;
  }

  // Every platform at the stop, every line, one column each.
  function renderBus(now) {
    var t = state.data && state.data.transit;
    if (!t) return;
    $("bus-title").textContent = "Buss fra " + (t.name || "");
    var hi = t.highlight || [], names = t.quay_names || {}, by = {}, order = [];
    (transit.calls || []).forEach(function (c) {
      if (c.at <= now - 30000) return;
      if (!by[c.quay]) { by[c.quay] = []; order.push(c.quay); }
      by[c.quay].push(c);
    });
    order.sort(function (a, b) { return (names[a] ? 0 : 1) - (names[b] ? 0 : 1) || Object.keys(names).indexOf(a) - Object.keys(names).indexOf(b); });
    $("bus-list").innerHTML = order.length ? order.map(function (id) {
      var calls = by[id], dest = [];
      calls.forEach(function (c) { if (dest.indexOf(c.to) < 0) dest.push(c.to); });
      return '<div class="bcol"><h3>' + esc(names[id] || "Mot " + dest.slice(0, 3).join(", ")) + "</h3>" + calls.slice(0, 12).map(function (c) {
        return '<div class="brow' + (c.cancelled ? " cancelled" : "") + '"><span class="line' + (hi.indexOf(c.line) >= 0 ? " hi" : "") + '">' + esc(c.line) +
          '</span><span class="to">' + esc(c.to) + "</span>" + whenHtml(c, now) + "</div>";
      }).join("") + "</div>";
    }).join("") : '<div class="empty">' + (transit.failed ? "Får ikke kontakt med Entur." : "Henter avganger …") + "</div>";
  }

  function satsClasses() {
    var s = state.data && state.data.sats;
    return (s && s.classes) || [];
  }
  function catFilter(c) { return state.satsCat === "all" || (c.categories || []).indexOf(state.satsCat) >= 0; }

  function renderSatsCard(now) {
    var s = state.data && state.data.sats;
    var next = satsClasses().filter(function (c) { return new Date(c.start) > now && catFilter(c); }).slice(0, 6);
    var html = '<span class="sats-head"><span class="label">SATS ' + esc((s && s.club) || "") + '</span><span class="more">Alle timer ›</span></span>';
    if (state.satsCat !== "all") html += '<span class="label">Viser ' + esc(CAT_NAMES[state.satsCat] || state.satsCat) + "</span>";
    if (!next.length) html += '<span class="empty">Ingen flere timer i timeplanen.</span>';
    var lastDay = null;
    next.forEach(function (c) {
      var d = new Date(c.start);
      if (!lastDay || !sameDay(d, lastDay)) { html += '<span class="daylabel">' + dayLabel(d, now) + "</span>"; lastDay = d; }
      // One line per class here; the SATS sheet has the instructors.
      html += '<span class="sats-row"><time>' + hm(d) + '</time><span class="n">' + esc(c.name) +
        (c.waitlist ? '<span class="badge">Venteliste</span>' : "") + '</span><span class="i">' + (c.duration || "") + " min</span></span>";
    });
    $("sats-card").innerHTML = html;
  }

  function fitSatsCard() {
    var card = $("sats-card");
    // Drop rows that would be cut off at the bottom (and a day label left with no rows under it).
    var bottom = card.getBoundingClientRect().bottom - parseFloat(getComputedStyle(card).paddingBottom);
    var kids = card.children;
    for (var i = kids.length - 1; i >= 0; i--) {
      var k = kids[i];
      if (k.getBoundingClientRect().bottom > bottom + 1 || (k.className === "daylabel" && i === kids.length - 1)) card.removeChild(k);
    }
  }

  function duration(min) { return min >= 60 ? Math.floor(min / 60) + " t " + pad(min % 60) : min + " min"; }

  function renderTraining(now) {
    var monday = mondayOf(now), today = startOfDay(now);
    var list = [];
    for (var i = 0; i < 7; i++) list = list.concat(eventsOn(addDays(monday, i), isTraining));
    var card = $("train-card");
    var cal = calById.garmin || calById[Object.keys(calById).filter(function (id) { return calById[id].role === "training"; })[0]];
    if (!cal) { card.hidden = true; return; }
    card.hidden = false;
    var owner = list.length ? ownerName(list[0]) : ((personById[(state.data.garmin || {}).person] || {}).name || "");
    var html = '<span class="label">Trening ' + esc(owner === cal.name ? "" : owner) + " · uke " + isoWeek(now) + "</span>";
    if (!list.length) html += '<span class="empty">Ingen økter lagt inn.</span>';
    var km = 0, done = 0, planned = 0;
    list.forEach(function (e) {
      var g = e.garmin, day = startOfDay(e.start), cls = "", right = "";
      if (g) {
        if (g.status !== "extra") planned++;
        if (g.status === "planned") {
          cls = day < today ? " missed" : sameDay(day, today) ? " today" : "";
          right = day < today ? "Ikke gjort" : sameDay(day, today) ? "I dag" : "";
        } else {
          cls = g.status === "done" ? " done" : " extra";
          if (g.status === "done") done++;
          if (g.run && g.km) km += g.km;
          right = (g.km ? fmtNum(g.km) + " km" : "") + (g.km && g.minutes ? " · " : "") + (g.minutes ? duration(g.minutes) : "");
        }
      } else if (e.end <= now) cls = " past";
      html += '<div class="w' + cls + '" style="--c:' + esc(colorOf(e)) + '"><b>' + DAYS_SHORT[e.start.getDay()] + '</b><span class="t">' +
        esc(e.title) + '</span><span class="r">' + esc(right) + "</span></div>";
    });
    if (calById.garmin && list.length) {
      html += '<div class="train-sum"><b>' + fmtNum(km) + " km</b> løpt · " + done + " av " + planned + " planlagte økter gjort</div>";
    }
    var y = (state.data.garmin || {}).year;
    if (calById.garmin && y) {
      html += '<div class="train-sum year"><b>' + y.year + ":</b> " + fmtInt(y.run_km) + " km løpt · " + y.runs + " løpeturer · " +
        fmtInt(y.hours) + " t trening</div>";
    }
    card.innerHTML = html;
  }

  function renderStatus(now) {
    var d = state.data, parts = [], err = [];
    if (d && d.generated_at) {
      var age = now - new Date(d.generated_at);
      parts.push("Oppdatert " + hm(new Date(d.generated_at)));
      if (age > STALE_MS) err.push("Dataene er " + Math.round(age / 3600e3) + " t gamle");
    }
    var names = { weather: "været", sats: "SATS", calendars: "kalenderne", garmin: "Garmin" };
    Object.keys((d && d.errors) || {}).forEach(function (k) {
      var n = k.indexOf("calendar:") === 0 ? (calById[k.slice(9)] ? calById[k.slice(9)].name : k.slice(9)) : (names[k] || k);
      err.push(n + " kunne ikke oppdateres");
    });
    var photoBtn = photoList().length ? '<button class="toggle tap" id="photo-mode">🖼️ Bildemodus</button>' : "";
    $("status").innerHTML = '<span class="status-left">' + photoBtn + "<span>" + parts.join(" · ") + "</span></span>" +
      (err.length ? '<span class="err">' + esc(err.join(" · ")) + "</span>" : "");
  }

  // ---------- SATS sheet ----------
  function renderSats(now) {
    var all = satsClasses(), s = state.data && state.data.sats;
    $("sats-title").textContent = "SATS " + ((s && s.club) || "");
    $("sats-note").textContent = "Fra timeplanen på sats.no · booking i SATS-appen";
    var days = [];
    all.forEach(function (c) {
      var d = startOfDay(new Date(c.start));
      if (d >= startOfDay(now) && !days.some(function (x) { return +x === +d; })) days.push(d);
    });
    if (!state.satsDay || !days.some(function (x) { return +x === +state.satsDay; })) state.satsDay = days[0] || startOfDay(now);
    $("sats-days").innerHTML = days.map(function (d) {
      return '<button class="tab tap' + (+d === +state.satsDay ? " on" : "") + '" data-day="' + (+d) + '"><b>' + dayLabel(d, now).replace(/ \d+\.$/, "") +
        "</b><span>" + d.getDate() + ". " + MONTHS[d.getMonth()].slice(0, 3) + "</span></button>";
    }).join("");

    var counts = {};
    all.forEach(function (c) { (c.categories || []).forEach(function (k) { counts[k] = (counts[k] || 0) + 1; }); });
    var cats = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
    $("sats-cats").innerHTML = ["all"].concat(cats).map(function (k) {
      return '<button class="fchip tap' + (state.satsCat === k ? " on" : "") + '" data-cat="' + esc(k) + '">' +
        (k === "all" ? "Alle" : esc(CAT_NAMES[k] || k)) + "</button>";
    }).join("");

    var list = all.filter(function (c) { return sameDay(new Date(c.start), state.satsDay) && catFilter(c); });
    $("sats-list").innerHTML = list.length ? list.map(function (c) {
      var d = new Date(c.start);
      return '<div class="class' + (d < now ? " past" : "") + '"><time>' + hm(d) + "<span>" + (c.duration || "") + ' min</span></time><span><span class="n">' +
        esc(c.name) + (c.waitlist ? '<span class="badge">Venteliste</span>' : "") + '</span><span class="i">' + esc(c.instructor || "") + "</span></span></div>";
    }).join("") : '<div class="empty">Ingen timer som passer filteret denne dagen.</div>';
  }

  // ---------- week sheet ----------
  function renderWeek(now) {
    var monday = addDays(startOfDay(now), -((now.getDay() + 6) % 7) + state.weekOffset * 7);
    $("week-title").textContent = weekLabel(monday);
    $("week-prev").disabled = state.weekOffset <= -WEEKS_BACK;
    $("week-next").disabled = state.weekOffset >= WEEKS_AHEAD;
    var html = "";
    for (var i = 0; i < 7; i++) {
      var d = addDays(monday, i), list = eventsOn(d, onWeek).sort(function (a, b) { return (b.allDay - a.allDay) || (a.start - b.start); });
      html += '<div class="wcol' + (sameDay(d, now) ? " is-today" : "") + (isRed(d) ? " red" : "") + '"><h3>' + DAYS_SHORT[d.getDay()] + "<span>" +
        d.getDate() + ". " + MONTHS[d.getMonth()].slice(0, 3) + "</span></h3>" + stripDayName(d) + list.map(function (e) { return chip(e, true); }).join("") + "</div>";
    }
    $("week-grid").innerHTML = html;
  }

  // ---------- weather sheet ----------
  function renderWeather(now) {
    var w = state.data && state.data.weather;
    if (!w) return;
    $("weather-title").textContent = "Været" + (w.place ? " på " + w.place : "");
    var hours = w.hours.filter(function (h) { return new Date(h.time) > addHoursAgo(now, 1); });
    var html = "";
    for (var i = 0; i < hours.length && i < 36; i += 3) {
      var h = hours[i];
      html += '<span class="hour">' + pad(new Date(h.time).getHours()) + icon(h.symbol) + "<b>" + Math.round(h.temp) + "°</b>" +
        '<span class="mm">' + (h.precip >= 0.1 ? fmtNum(h.precip) + " mm" : "&nbsp;") + "</span></span>";
    }
    $("hourly").innerHTML = html;
    var lo = Math.min.apply(null, w.days.map(function (d) { return d.min; }));
    var hi = Math.max.apply(null, w.days.map(function (d) { return d.max; }));
    var span = Math.max(hi - lo, 1);
    $("daily").innerHTML = w.days.map(function (d) {
      var date = parseDate(d.date);
      var left = (d.min - lo) / span * 100, width = Math.max((d.max - d.min) / span * 100, 3);
      return '<div class="drow"><span class="d">' + dayLabel(date, now).replace(/ \d+\.$/, "") + "<span>" + date.getDate() + ". " + MONTHS[date.getMonth()] +
        "</span></span>" + icon(d.symbol) + '<span class="lo">' + Math.round(d.min) + '°</span><span class="range"><i style="left:' + left + "%;width:" + width +
        '%"></i></span><span class="hi">' + Math.round(d.max) + '°</span><span class="p' + (d.precip < 0.1 ? " dry" : "") + '">' +
        (d.precip < 0.1 ? "Opphold" : fmtNum(d.precip) + " mm") + "</span></div>";
    }).join("");
  }

  // ---------- render + navigation ----------
  function now() { return QS.now ? new Date(QS.now) : new Date(); }

  function renderAll() {
    var n = now();
    document.body.classList.toggle("night", QS.night === "1" || (QS.night !== "0" && (n.getHours() >= NIGHT_FROM || n.getHours() < NIGHT_TO)));
    renderClock(n);
    renderSaverInfo(n);
    if (!state.data) return;
    renderWeatherNow(n); renderLegend(); renderToday(n); renderWeekStrip(n); renderTransit(n); renderSatsCard(n); renderTraining(n); renderStatus(n);
    fitSatsCard();
    if (state.view === "sats") renderSats(n);
    if (state.view === "week") renderWeek(n);
    if (state.view === "weather") renderWeather(n);
    if (state.view === "bus") renderBus(n);
  }

  function open(view) {
    if (view === state.view) return;
    state.view = view;
    var n = now();
    if (view === "sats") renderSats(n);
    if (view === "week") { state.weekOffset = state.stripOffset; renderWeek(n); }
    if (view === "weather") renderWeather(n);
    if (view === "bus") { renderBus(n); fetchTransit(); }
    ["sats", "week", "weather", "bus"].forEach(function (v) {
      var el = $("view-" + v), on = v === view;
      el.classList.toggle("open", on); el.setAttribute("aria-hidden", on ? "false" : "true");
    });
    $("app").classList.toggle("in-sheet", view !== "home");
  }

  document.addEventListener("click", function (ev) {
    var t = ev.target.closest ? ev.target.closest("[data-open],[data-back],[data-day],[data-cat],#week-prev,#week-next,#strip-prev,#strip-next,#work-toggle,#photo-mode") : null;
    if (!t) return;
    if (t.hasAttribute("data-open")) open(t.getAttribute("data-open"));
    else if (t.hasAttribute("data-back")) open("home");
    else if (t.hasAttribute("data-day")) { state.satsDay = new Date(+t.getAttribute("data-day")); renderSats(now()); }
    else if (t.hasAttribute("data-cat")) { state.satsCat = t.getAttribute("data-cat"); save("satsCat", state.satsCat); renderSats(now()); renderSatsCard(now()); fitSatsCard(); }
    else if (t.id === "week-prev" && state.weekOffset > -WEEKS_BACK) { state.weekOffset--; renderWeek(now()); }
    else if (t.id === "week-next" && state.weekOffset < WEEKS_AHEAD) { state.weekOffset++; renderWeek(now()); }
    else if (t.id === "strip-prev" && state.stripOffset > -WEEKS_BACK) { state.stripOffset--; renderWeekStrip(now()); }
    else if (t.id === "photo-mode") startSaver(true);
    else if (t.id === "work-toggle") { state.showWork = !state.showWork; renderAll(); }
    else if (t.id === "strip-next" && state.stripOffset < WEEKS_AHEAD) { state.stripOffset++; renderWeekStrip(now()); }
  });

  // Swipe right anywhere on a sheet goes back; idle goes home.
  var touchX = null, touchY = null, idleTimer = null;
  document.addEventListener("touchstart", function (e) { touchX = e.touches[0].clientX; touchY = e.touches[0].clientY; poke(); }, { passive: true });
  document.addEventListener("touchend", function (e) {
    if (touchX == null || state.view === "home") return;
    var dx = e.changedTouches[0].clientX - touchX, dy = e.changedTouches[0].clientY - touchY;
    if (dx > 90 && Math.abs(dy) < 60) open("home");
    touchX = null;
  }, { passive: true });
  document.addEventListener("mousedown", poke);
  // ---------- screensaver ----------
  var saver = { on: false, timer: null, next: null, order: [], i: 0, front: "ph-a" };
  function saverCfg() { return (state.data && state.data.photos_config) || {}; }
  function photoList() { return (state.data && state.data.photos && state.data.photos.items) || []; }
  function isNight(n) { return QS.night === "1" || (QS.night !== "0" && (n.getHours() >= NIGHT_FROM || n.getHours() < NIGHT_TO)); }
  // manual: started from the button, so it also runs at night.
  function startSaver(manual) {
    var list = photoList();
    if (saver.on || !list.length || (!manual && isNight(now()))) return;
    saver.manual = !!manual;
    saver.order = list.slice();
    for (var i = saver.order.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), t = saver.order[i]; saver.order[i] = saver.order[j]; saver.order[j] = t; }
    saver.i = 0; saver.on = true;
    $("saver").hidden = false;
    renderSaverInfo(now());
    showPhoto();
  }
  function showPhoto() {
    if (!saver.on) return;
    var p = saver.order[saver.i++ % saver.order.length];
    var back = saver.front === "ph-a" ? "ph-b" : "ph-a", img = $(back);
    img.onload = function () {
      if (!saver.on) return;
      img.className = "ph show" + (p.h > p.w ? " tall" : "");
      $(saver.front).className = $(saver.front).className.replace(" show", "");
      saver.front = back;
      saver.next = setTimeout(showPhoto, (saverCfg().seconds || 30) * 1000);
    };
    img.onerror = function () { saver.next = setTimeout(showPhoto, 1000); };
    img.src = p.file;
  }
  function stopSaver() {
    if (!saver.on) return;
    saver.on = false; clearTimeout(saver.next);
    $("saver").hidden = true;
    ["ph-a", "ph-b"].forEach(function (id) { $(id).className = "ph"; $(id).removeAttribute("src"); });  // free the memory
  }
  function renderSaverInfo(n) {
    if (!saver.on) return;
    $("saver-clock").textContent = hm(n);
    $("saver-date").textContent = DAYS[n.getDay()].charAt(0).toUpperCase() + DAYS[n.getDay()].slice(1) + " " + n.getDate() + ". " + MONTHS[n.getMonth()];
    if (isNight(n) && !saver.manual) stopSaver();
  }
  // A tap on the photos only wakes the screen; it must not also press what is underneath.
  $("saver").addEventListener("click", function (e) { e.stopPropagation(); e.preventDefault(); stopSaver(); poke(); }, true);
  $("saver").addEventListener("touchend", function (e) { e.preventDefault(); stopSaver(); poke(); });

  function poke() {
    clearTimeout(idleTimer); clearTimeout(saver.timer);
    // ?saver=0.1 starts it after 6 seconds, for testing.
    saver.timer = setTimeout(function () { startSaver(false); }, (QS.saver ? +QS.saver : saverCfg().after_minutes || 5) * 60000);
    // Idle: back home, to this week, and the work calendar hidden again.
    idleTimer = setTimeout(function () {
      open("home");
      if (state.stripOffset || state.showWork) { state.stripOffset = 0; state.showWork = false; renderAll(); }
    }, IDLE_HOME_MS);
  }

  function fetchData() {
    var x = new XMLHttpRequest();
    x.open("GET", DATA_URL + "?t=" + Date.now());
    x.onload = function () {
      if (x.status !== 200) return;
      try {
        var d = JSON.parse(x.responseText);
        if (d.generated_at === state.stamp) return;
        var first = !state.data;
        state.data = d; state.stamp = d.generated_at; normalise(d); renderAll();
        if (first) fetchTransit();  // the poller's first round ran before the stop was known
      } catch (e) { /* keep showing the last good data */ }
    };
    x.send();
  }

  // Keep the screen on where the browser allows it (Safari 16.4+, Chrome).
  var lock = null;
  function wake() {
    if (!navigator.wakeLock || document.visibilityState !== "visible") return;
    navigator.wakeLock.request("screen").then(function (l) { lock = l; }).catch(function () {});
  }
  document.addEventListener("visibilitychange", wake);

  // A page left open for weeks slowly leaks memory; reload once a night at 03:30.
  (function scheduleReload() {
    var n = new Date(), t = new Date(n.getFullYear(), n.getMonth(), n.getDate() + (n.getHours() >= 3 ? 1 : 0), 3, 30);
    setTimeout(function () { location.reload(); }, t - n);
  })();

  var lastMinute = -1, lastDay = null;
  setInterval(function () {
    var n = now();
    if (n.getMinutes() === lastMinute) return;
    lastMinute = n.getMinutes();
    if (lastDay !== n.getDate()) { lastDay = n.getDate(); state.satsDay = null; }
    renderAll();
  }, 5000);

  // Web fonts change line heights; refit once they are in.
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { if (state.data) renderAll(); });
  window.addEventListener("resize", function () { if (state.data) renderAll(); });

  renderClock(now());
  fetchData(); setInterval(fetchData, RELOAD_MS);
  wake(); poke();
})();
