/* Purple Turtle — a simple, private daily weight tracker.
   Everything is stored on this device only (localStorage). No accounts, no server. */
(function () {
  'use strict';

  var KEY = 'purpleturtle.v1';
  var VERSION = '1.0';
  var LB = 0.45359237;          // kg per lb
  var KCAL_PER_KG = 7700;       // approx. energy in 1 kg of body-weight change
  var ALPHA = 0.1;              // trend smoothing: how much say each new weigh-in gets
  var PACES = [['Gentle', 0.25], ['Steady', 0.5], ['Faster', 0.75]]; // kg per week

  // ======================================================================
  // State
  // ======================================================================
  function defaults() {
    return { v: 1, profile: null, theme: 'auto', weights: [], skipped: '', ui: { range: '1m' } };
  }
  var S = load();
  function load() {
    try {
      var raw = localStorage.getItem(KEY);
      if (raw) {
        var s = JSON.parse(raw), d = defaults();
        s.weights = Array.isArray(s.weights) ? s.weights : [];
        s.ui = Object.assign(d.ui, s.ui || {});
        s.theme = s.theme || 'auto';
        return s;
      }
    } catch (e) {}
    return defaults();
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(S)); }
    catch (e) { toast('Couldn’t save on this device'); }
  }

  // ======================================================================
  // Dates & numbers
  // ======================================================================
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function pad(n) { return String(n).padStart(2, '0'); }
  function todayISO() { var t = new Date(); return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()); }
  function dn(iso) { var p = iso.split('-'); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 864e5); }
  function isoOf(n) { var t = new Date(n * 864e5); return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1) + '-' + pad(t.getUTCDate()); }
  function fmtDay(iso, dow) {
    var p = iso.split('-'), t = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
    return (dow ? DAYS[t.getUTCDay()] + ' ' : '') + t.getUTCDate() + ' ' + MONTHS[t.getUTCMonth()];
  }
  function num(v) { var x = parseFloat(String(v).replace(',', '.')); return isNaN(x) ? null : x; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function units() { return S.profile ? S.profile.units : 'kg'; }

  // ---- Units: everything is stored in kg; shown in the person's units ----
  function toLb(kg) { return kg / LB; }
  function stParts(kg) {
    var lb = toLb(kg), st = Math.floor(lb / 14), rem = Math.round((lb - st * 14) * 10) / 10;
    if (rem >= 14) { st++; rem = 0; }
    return { st: st, lb: rem };
  }
  function fmtW(kg, u) {
    u = u || units();
    if (u === 'lb') return toLb(kg).toFixed(1) + ' lb';
    if (u === 'st') { var p = stParts(kg); return p.st + ' st ' + p.lb.toFixed(1) + ' lb'; }
    return kg.toFixed(1) + ' kg';
  }
  function bigW(kg) { // hero number: big digits, small units
    var u = units();
    if (u === 'lb') return toLb(kg).toFixed(1) + '<small>lb</small>';
    if (u === 'st') { var p = stParts(kg); return '<span>' + p.st + '<small>st</small></span><span>' + p.lb.toFixed(1) + '<small>lb</small></span>'; }
    return kg.toFixed(1) + '<small>kg</small>';
  }
  function fmtDelta(kg) { // a change, always in kg or lb
    var u = units();
    return u === 'kg' ? Math.abs(kg).toFixed(1) + ' kg' : Math.abs(toLb(kg)).toFixed(1) + ' lb';
  }
  function fmtPace(kgPerWeek) {
    return units() === 'kg' ? kgPerWeek + ' kg/wk' : (Math.round(toLb(kgPerWeek) * 10) / 10) + ' lb/wk';
  }

  // ======================================================================
  // Trend maths
  // ======================================================================
  // Exponentially smoothed trend: each weigh-in moves the trend 10% of the way towards it.
  // After a gap of n days the step is 1-(0.9^n), so missed days don't make the trend lag.
  function series() {
    var ws = S.weights.slice().sort(function (a, b) { return a.d < b.d ? -1 : 1; });
    var out = [], t = null, prev = null;
    ws.forEach(function (w) {
      var d = dn(w.d);
      if (t == null) t = w.kg;
      else { var gap = Math.max(1, d - prev); t += (1 - Math.pow(1 - ALPHA, gap)) * (w.kg - t); }
      prev = d;
      out.push({ d: w.d, n: d, kg: w.kg, t: t });
    });
    return out;
  }
  function trendAt(sr, day) { var v = null; for (var i = 0; i < sr.length && sr[i].n <= day; i++) v = sr[i].t; return v; }
  function model() {
    var sr = series(); if (!sr.length) return null;
    var today = dn(todayISO()), first = sr[0].n, last = sr[sr.length - 1];
    var now = last.t;
    var wkAgo = trendAt(sr, today - 7);
    var weekChange = wkAgo != null && today - first >= 7 ? now - wkAgo : null;
    // Calorie estimate: needs two weeks of data; skips the first week (early water loss).
    var kcal = null, ratePerDay = null;
    if (today - first >= 14 && sr.length >= 8) {
      var start = Math.max(first + 7, today - 14), span = today - start;
      var t0 = trendAt(sr, start);
      if (t0 != null && span >= 7) { ratePerDay = (now - t0) / span; kcal = Math.round(-ratePerDay * KCAL_PER_KG / 50) * 50; }
    } else if (weekChange != null) ratePerDay = weekChange / 7;
    return { sr: sr, today: today, first: first, now: now, weekChange: weekChange, kcal: kcal, ratePerDay: ratePerDay, todayEntry: sr.filter(function (x) { return x.n === today; })[0] };
  }

  // ======================================================================
  // UI helpers
  // ======================================================================
  var TURTLE_PATHS =
    '<path d="M5.5 21 L2.8 22.6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" fill="none"/>' +
    '<rect x="8" y="19" width="4.4" height="6.5" rx="2.2" fill="currentColor"/>' +
    '<rect x="19.6" y="19" width="4.4" height="6.5" rx="2.2" fill="currentColor"/>' +
    '<path d="M25 18.5 C25 15.8 27.2 14.4 29 15.6 C30.6 16.7 30.2 19.6 27.8 20.6 L25 21 Z" fill="currentColor"/>' +
    '<circle cx="28" cy="17.3" r="0.95" style="fill:var(--bg)"/>' +
    '<path d="M4.5 21.5 C4.5 13 9.6 8.5 16 8.5 C22.4 8.5 27.5 13 27.5 21.5 Z" fill="currentColor"/>' +
    '<path d="M4.5 21.5 H27.5" style="stroke:var(--bg)" stroke-width="1.6"/>';
  function turtle(size) { return '<svg class="turtle" width="' + size + '" height="' + size + '" viewBox="0 0 32 32" aria-hidden="true">' + TURTLE_PATHS + '</svg>'; }
  var I = {
    gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>',
    x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>'
  };
  // Weight input in the person's units (two boxes for stones & pounds)
  function wInput(id, kg, opts) {
    opts = opts || {};
    var u = opts.units || units(), cls = 'wbox' + (opts.size ? ' ' + opts.size : ''), strong = opts.strong ? ' strong' : '';
    var ph = opts.placeholder;
    if (u === 'st') {
      var p = kg != null ? stParts(kg) : null, pp = ph != null ? stParts(ph) : null;
      return '<div class="wrow">' +
        '<div class="' + cls + ' pair"><input id="' + id + '-st" class="' + strong + '" type="number" inputmode="numeric" step="1" aria-label="Stones" value="' + (p ? p.st : '') + '" placeholder="' + (pp ? pp.st : '') + '"><span class="u">st</span></div>' +
        '<div class="' + cls + ' pair"><input id="' + id + '-lb" class="' + strong + '" type="number" inputmode="decimal" step="0.1" aria-label="Pounds" value="' + (p ? p.lb : '') + '" placeholder="' + (pp ? pp.lb : '') + '"><span class="u">lb</span></div></div>';
    }
    var v = kg != null ? (u === 'lb' ? toLb(kg).toFixed(1) : kg.toFixed(1)) : '';
    var pv = ph != null ? (u === 'lb' ? toLb(ph).toFixed(1) : ph.toFixed(1)) : '0.0';
    return '<div class="' + cls + '"><input id="' + id + '" class="' + strong + '" type="number" inputmode="decimal" step="0.1" aria-label="' + (opts.label || 'Weight') + ' in ' + (u === 'lb' ? 'pounds' : 'kilograms') + '" value="' + v + '" placeholder="' + pv + '"><span class="u">' + u + '</span></div>';
  }
  function readW(id, u) {
    u = u || units();
    if (u === 'st') {
      var a = document.getElementById(id + '-st'), b = document.getElementById(id + '-lb');
      if (!a) return null;
      var st = num(a.value), lb = num(b.value);
      if (st == null && lb == null) return null;
      return ((st || 0) * 14 + (lb || 0)) * LB;
    }
    var el = document.getElementById(id); if (!el) return null;
    var v = num(el.value); if (v == null) return null;
    return u === 'lb' ? v * LB : v;
  }
  function seg(act, opts, cur, big) {
    return '<div class="seg' + (big ? ' big' : '') + '" role="group">' + opts.map(function (o) {
      return '<button type="button" data-act="' + act + '" data-v="' + o[0] + '" aria-pressed="' + (String(cur) === String(o[0])) + '">' + o[1] + '</button>';
    }).join('') + '</div>';
  }
  var toastT;
  function toast(m) { var t = document.getElementById('toast'); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(function () { t.hidden = true; }, 2400); }
  function validKg(kg) { return kg != null && kg >= 25 && kg <= 320; }
  function upsert(iso, kg) {
    kg = Math.round(kg * 100) / 100;
    var e = S.weights.filter(function (w) { return w.d === iso; })[0];
    if (e) e.kg = kg; else S.weights.push({ d: iso, kg: kg });
  }

  // ======================================================================
  // Screens
  // ======================================================================
  var app = document.getElementById('app');
  var screen = 'home', promptMode = 'daily', form = null;

  // ---------------- Setup ----------------
  function setupForm() { return { name: '', units: 'kg', kg: null, goal: 'lose', target: null, pace: 0.5 }; }
  function viewSetup() {
    var f = form;
    var h = '<div style="display:flex;flex-direction:column;gap:6px;padding-top:12px">' + turtle(44) +
      '<h1 style="margin:8px 0 0;font-size:30px;font-weight:600;letter-spacing:-0.02em;line-height:1.1">Let’s get you set up</h1>' +
      '<p class="hint" style="font-size:15px">Takes 20 seconds. Everything stays on this phone.</p></div>';
    h += '<div class="field"><label class="lbl" for="nm">Your first name <span class="opt">(optional)</span></label><input id="nm" class="text" type="text" autocomplete="given-name" maxlength="30" value="' + esc(f.name) + '"></div>';
    h += '<div class="field"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span class="lbl">Weight today</span>' + seg('setUnits', [['kg', 'kg'], ['st', 'st &amp; lb'], ['lb', 'lb']], f.units) + '</div>' + wInput('cw', f.kg, { units: f.units, strong: true, label: 'Weight today' }) + '</div>';
    h += '<div class="field"><span class="lbl">I want to</span>' + seg('setGoal', [['lose', 'Lose'], ['maintain', 'Maintain'], ['gain', 'Gain']], f.goal, true) + '</div>';
    if (f.goal !== 'maintain') {
      h += '<div class="field"><label class="lbl" for="gw">Goal weight <span class="opt">(optional)</span></label>' + wInput('gw', f.target, { units: f.units, size: 'small', label: 'Goal weight' }) + '</div>';
      h += '<div class="field"><span class="lbl">Pace</span><div class="chips">' + PACES.map(function (p) {
        return '<button type="button" class="chip" data-act="setPace" data-v="' + p[1] + '" aria-pressed="' + (f.pace === p[1]) + '"><b>' + p[0] + '</b><span class="num">' + paceLabel(p[1], f.units) + '</span></button>';
      }).join('') + '</div><p class="hint">' + paceHint(f.goal, f.kg) + '</p></div>';
    }
    h += '<div style="flex:1;min-height:8px"></div><button type="button" class="btn" data-act="start">Start</button>';
    return h;
  }
  function paceLabel(kg, u) { return (u || units()) === 'kg' ? kg + ' kg/wk' : (Math.round(toLb(kg) * 10) / 10) + ' lb/wk'; }
  function paceHint(goal, kg) {
    if (goal === 'gain') return 'A slower pace keeps more of what you gain as muscle rather than fat.';
    var base = 'Losing 0.5–1% of your bodyweight a week is a sensible pace.';
    if (kg) { var u = form ? form.units : units(); var a = kg * 0.005, b = kg * 0.01; base += ' For you that’s about ' + (u === 'kg' ? a.toFixed(1) + '–' + b.toFixed(1) + ' kg' : toLb(a).toFixed(1) + '–' + toLb(b).toFixed(1) + ' lb') + '.'; }
    return base;
  }
  function captureSetup() {
    if (!form) return;
    var n = document.getElementById('nm'); if (n) form.name = n.value.trim();
    var k = readW('cw', form.units); if (k != null) form.kg = k;
    if (document.getElementById(form.units === 'st' ? 'gw-st' : 'gw')) form.target = readW('gw', form.units);
  }

  // ---------------- Daily prompt ----------------
  function viewPrompt() {
    var m = model(), name = S.profile && S.profile.name;
    var edit = promptMode === 'edit', existing = m && m.todayEntry ? m.todayEntry.kg : null;
    var last = m ? m.sr[m.sr.length - 1].kg : null;
    var h = '<div class="prompt"><div style="display:flex;flex-direction:column;gap:16px">' + turtle(64) +
      '<h1>' + (name ? 'Hi ' + esc(name) + ',' : 'Hi there,') + '<br><span>what’s your weight today?</span></h1></div>';
    h += '<div style="display:flex;flex-direction:column;gap:12px">' + wInput('tw', edit ? existing : null, { size: 'huge', strong: true, placeholder: last, label: 'Today’s weight' }) +
      '<button type="button" class="btn" data-act="saveToday">Save</button>' +
      (edit ? '<button type="button" class="textbtn" data-act="cancelPrompt">Cancel</button>' : '<button type="button" class="textbtn" data-act="skip">I forgot to weigh today</button>') + '</div></div>';
    h += '<p class="foot" style="text-align:center">Tip: weigh yourself first thing in the morning, after the loo and before breakfast.</p>';
    return h;
  }

  // ---------------- Home ----------------
  function viewHome() {
    var m = model(), p = S.profile;
    var h = '<header class="head"><div style="display:flex;flex-direction:column;gap:2px"><span class="eyebrow">' + fmtDay(todayISO(), true) + '</span>' +
      '<h1 class="brand">' + turtle(30) + 'Purple Turtle</h1></div>' +
      '<button type="button" class="iconbtn" data-act="settings" aria-label="Settings">' + I.gear + '</button></header>';

    if (m && m.todayEntry) h += '<div class="today"><span class="tick">' + I.check + '</span><span class="t">Today <b class="num">' + fmtW(m.todayEntry.kg) + '</b></span><button type="button" class="linkbtn" data-act="editToday">Edit</button></div>';
    else h += '<div class="today"><span class="ring" aria-hidden="true"></span><span class="t" style="color:var(--soft)">No weigh-in today</span><button type="button" class="tintbtn" data-act="editToday">Add weight</button></div>';

    if (!m) return h + '<section class="card"><p class="empty">Add your first weigh-in to start your trend.</p></section>';

    // Hero + chart
    var wc = m.weekChange, flat = wc != null && Math.abs(wc) < 0.05;
    var change = wc == null ? 'Weekly change appears after 7 days' : flat ? 'Steady this week' : (wc < 0 ? '↓ ' : '↑ ') + fmtDelta(wc) + ' this week';
    h += '<section class="card" style="padding:18px 16px 14px"><div class="hero-top"><div><div class="hero-label">Your trend</div><div class="hero-num num' + (units() === 'st' ? ' st' : '') + '">' + bigW(m.now) + '</div>' +
      '<div class="hero-change' + (wc == null || flat ? ' flat' : '') + '">' + change + '</div></div>' +
      seg('range', [['1m', '1M'], ['3m', '3M'], ['all', 'All']], S.ui.range) + '</div>';
    h += chartHTML(m);
    h += '<div class="legend"><span><i style="height:3px;border-radius:2px;background:var(--accent)"></i>Trend</span><span><i style="height:2px;background:var(--daily)"></i>Daily weigh-ins</span>' +
      (p.goal === 'maintain' ? '<span><i style="border-top:2px dashed var(--goal)"></i>Steady</span>' : '<span><i style="border-top:2px dashed var(--goal)"></i>Your pace</span>') + '</div></section>';

    // Insights
    h += '<div class="grid2">';
    if (m.kcal == null) h += '<div class="tile"><span class="k">Your eating</span><span class="v" style="font-size:17px;line-height:1.3;margin-top:2px">Estimate appears after 2 weeks</span><span class="s">of weigh-ins</span></div>';
    else if (Math.abs(m.kcal) < 50) h += '<div class="tile"><span class="k">Your eating</span><span class="v num">≈ maintenance</span><span class="s">about what you burn</span></div>';
    else h += '<div class="tile"><span class="k">Your eating</span><span class="v num">≈ ' + Math.abs(m.kcal).toLocaleString('en-GB') + ' kcal</span><span class="s">a day ' + (m.kcal > 0 ? 'below' : 'above') + ' maintenance</span></div>';
    h += goalTile(m, p);
    h += '</div>';
    h += '<p class="foot"><b>Trend</b> is your estimated true weight: a smoothed average that gives recent weigh-ins more say. Daily weight bounces around with water, salt and food.</p>';
    return h;
  }
  function goalTile(m, p) {
    var dir = p.goal === 'lose' ? -1 : p.goal === 'gain' ? 1 : 0;
    if (!dir) {
      var t28 = trendAt(m.sr, m.today - 28);
      return '<div class="tile"><span class="k">4-week change</span><span class="v num">' + (t28 == null ? '–' : (m.now - t28 >= 0 ? '+' : '−') + fmtDelta(m.now - t28)) + '</span><span class="s">' + (t28 == null ? 'after 4 weeks' : 'keeping steady') + '</span></div>';
    }
    if (p.target == null) {
      var r = m.ratePerDay != null ? m.ratePerDay * 7 : null;
      return '<div class="tile"><span class="k">Your pace</span><span class="v num">' + (r == null ? '–' : (r >= 0 ? '+' : '−') + fmtDelta(r) + '/wk') + '</span><span class="s">aiming for ' + fmtPace(p.pace) + '</span></div>';
    }
    var label = 'Goal ' + fmtW(p.target).replace('.0 ', ' ').replace(/\.0$/, '');
    var remaining = p.target - m.now;
    if (remaining * dir <= 0) return '<div class="tile"><span class="k">' + label + '</span><span class="v">Reached</span><span class="s">set a new goal in settings</span></div>';
    var rate = m.ratePerDay, days, how;
    if (rate != null && rate * dir > 0.02 / 7) { days = remaining / rate; how = 'at your current pace'; }
    else { days = Math.abs(remaining) / (p.pace / 7); how = 'at your chosen pace'; }
    var when = days > 3650 ? 'A long way off' : '≈ ' + fmtDay(isoOf(m.today + Math.ceil(days)));
    return '<div class="tile"><span class="k">' + label + '</span><span class="v num">' + when + '</span><span class="s">' + how + '</span></div>';
  }

  // ---------------- Chart ----------------
  function dispNum(kg) { return units() === 'kg' ? kg : toLb(kg); }
  function axisLabel(v) {
    if (units() === 'st') { var st = Math.floor(v / 14), lb = Math.round(v - st * 14); if (lb === 14) { st++; lb = 0; } return st + 'st ' + lb; }
    return String(Math.round(v * 10) / 10);
  }
  function niceStep(range, target) {
    var steps = [0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50];
    for (var i = 0; i < steps.length; i++) if (range / steps[i] <= target) return steps[i];
    return 100;
  }
  function chartData(m, rangeKey) {
    var span = { '1m': 30, '3m': 91, 'all': 100000 }[rangeKey];
    var xMax = m.today, xMin = Math.max(m.first, m.today - span);
    if (xMax - xMin < 6) xMin = xMax - 6;
    var pts = m.sr.filter(function (x) { return x.n >= xMin; });
    var p = S.profile, dir = p.goal === 'lose' ? -1 : p.goal === 'gain' ? 1 : 0;
    var startT = trendAt(m.sr, xMin); if (startT == null) startT = m.sr[0].t;
    var paceStartX = Math.max(xMin, m.first);
    var pace = [[paceStartX, startT], [xMax, startT + dir * p.pace / 7 * (xMax - paceStartX)]];
    return { xMin: xMin, xMax: xMax, pts: pts, pace: pace };
  }
  function chartHTML(m) {
    if (m.sr.length < 2) return '<p class="empty">Your chart appears after a couple of weigh-ins.</p>';
    var c = chartData(m, S.ui.range), W = 350, H = 196, PL = units() === 'st' ? 44 : 36, PR = 8, PT = 12, PB = 22;
    var ys = [];
    c.pts.forEach(function (x) { ys.push(dispNum(x.kg), dispNum(x.t)); });
    c.pace.forEach(function (q) { ys.push(dispNum(q[1])); });
    var lo = Math.min.apply(null, ys), hi = Math.max.apply(null, ys);
    var padY = Math.max((hi - lo) * 0.1, units() === 'kg' ? 0.3 : 0.6);
    lo -= padY; hi += padY;
    var step = niceStep(hi - lo, 5); lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
    function X(n) { return PL + (n - c.xMin) / (c.xMax - c.xMin) * (W - PL - PR); }
    function Y(v) { return PT + (hi - v) / (hi - lo) * (H - PT - PB); }
    var s = '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Chart of daily weigh-ins and your trend">';
    for (var y = lo; y <= hi + 1e-9; y += step) {
      s += '<path d="M' + PL + ' ' + Y(y).toFixed(1) + 'H' + (W - PR) + '" stroke="var(--line)" stroke-width="1"/>';
      s += '<text x="0" y="' + (Y(y) + 3.5).toFixed(1) + '">' + axisLabel(y) + '</text>';
    }
    [c.xMin, Math.round((c.xMin + c.xMax) / 2), c.xMax].forEach(function (n, i) {
      s += '<text x="' + X(n).toFixed(1) + '" y="' + (H - 4) + '" text-anchor="' + ['start', 'middle', 'end'][i] + '">' + fmtDay(isoOf(n)) + '</text>';
    });
    s += '<path d="M' + X(c.pace[0][0]).toFixed(1) + ' ' + Y(dispNum(c.pace[0][1])).toFixed(1) + 'L' + X(c.pace[1][0]).toFixed(1) + ' ' + Y(dispNum(c.pace[1][1])).toFixed(1) + '" stroke="var(--goal)" stroke-width="1.5" stroke-dasharray="4 4" fill="none"/>';
    function path(key) { return c.pts.map(function (x, i) { return (i ? 'L' : 'M') + X(x.n).toFixed(1) + ' ' + Y(dispNum(x[key])).toFixed(1); }).join(''); }
    s += '<path d="' + path('kg') + '" stroke="var(--daily)" stroke-width="1.5" fill="none" stroke-linejoin="round"/>';
    s += '<path d="' + path('t') + '" stroke="var(--accent)" stroke-width="3" fill="none" stroke-linejoin="round" stroke-linecap="round"/>';
    var lp = c.pts[c.pts.length - 1], lx = X(lp.n), ly = Y(dispNum(lp.t));
    s += '<circle cx="' + lx.toFixed(1) + '" cy="' + ly.toFixed(1) + '" r="5" fill="var(--accent)" stroke="var(--surface)" stroke-width="2.5"/>';
    s += '<text x="' + (lx - 9).toFixed(1) + '" y="' + (ly < PT + 18 ? ly + 22 : ly - 11).toFixed(1) + '" text-anchor="end" style="font-size:13px;font-weight:600;fill:var(--accent);stroke:var(--surface);stroke-width:4px;stroke-linejoin:round;paint-order:stroke">' + fmtW(lp.t) + '</text>';
    return s + '</svg>';
  }

  // ---------------- Settings ----------------
  function viewSettings() {
    var p = S.profile;
    var h = '<header class="head"><button type="button" class="iconbtn" data-act="home" aria-label="Back">' + I.back + '</button><h1 class="brand" style="flex:1;font-size:22px">Settings</h1></header>';
    h += '<section class="card"><h2 class="section-title">You</h2>' +
      '<div class="field"><label class="lbl" for="s-name">First name</label><input id="s-name" class="text" type="text" maxlength="30" value="' + esc(p.name) + '" data-change="name"></div>' +
      '<div class="field"><span class="lbl">Units</span>' + seg('units', [['kg', 'kg'], ['st', 'st &amp; lb'], ['lb', 'lb']], p.units, true) + '</div></section>';
    h += '<section class="card"><h2 class="section-title">Goal</h2>' + seg('goal', [['lose', 'Lose'], ['maintain', 'Maintain'], ['gain', 'Gain']], p.goal, true);
    if (p.goal !== 'maintain') {
      h += '<div class="field"><span class="lbl">Goal weight <span class="opt">(optional)</span></span><div class="wrow"><div style="flex:1;min-width:0">' + wInput('s-goal', p.target, { size: 'small', label: 'Goal weight' }) + '</div><button type="button" class="btn small" data-act="saveGoal">Save</button></div></div>';
      h += '<div class="field"><span class="lbl">Pace</span><div class="chips">' + PACES.map(function (q) {
        return '<button type="button" class="chip" data-act="pace" data-v="' + q[1] + '" aria-pressed="' + (p.pace === q[1]) + '"><b>' + q[0] + '</b><span class="num">' + paceLabel(q[1]) + '</span></button>';
      }).join('') + '</div></div>';
    }
    h += '</section>';
    h += '<section class="card"><h2 class="section-title">Appearance</h2>' + seg('theme', [['auto', 'Match phone'], ['dark', 'Dark'], ['light', 'Light']], S.theme, true) + '</section>';

    // weigh-ins
    var ws = S.weights.slice().sort(function (a, b) { return a.d < b.d ? 1 : -1; });
    h += '<section class="card"><h2 class="section-title">Weigh-ins</h2>' +
      '<div class="field"><span class="lbl">Add or change a past day</span><input id="s-date" class="date" type="date" max="' + todayISO() + '" value="' + todayISO() + '" aria-label="Date">' +
      '<div class="wrow"><div style="flex:1;min-width:0">' + wInput('s-past', null, { size: 'small', label: 'Weight' }) + '</div><button type="button" class="btn small" data-act="addPast">Add</button></div></div>';
    if (ws.length) {
      h += '<div class="list">' + ws.slice(0, S.ui.showAll ? ws.length : 14).map(function (w) {
        return '<div class="row"><span class="d">' + fmtDay(w.d, true) + '</span><span class="w num">' + fmtW(w.kg) + '</span><button type="button" class="iconbtn" data-act="delW" data-d="' + w.d + '" aria-label="Delete weigh-in on ' + fmtDay(w.d) + '">' + I.x + '</button></div>';
      }).join('') + '</div>';
      if (ws.length > 14 && !S.ui.showAll) h += '<button type="button" class="textbtn" data-act="showAll">Show all ' + ws.length + '</button>';
    }
    h += '</section>';

    h += '<section class="card"><h2 class="section-title">Share &amp; back up</h2>' +
      '<button type="button" class="btn secondary" data-act="share">Share my chart as an image</button>' +
      '<button type="button" class="btn secondary" data-act="export">Export backup</button>' +
      '<label class="btn secondary" style="display:flex;align-items:center;justify-content:center;cursor:pointer">Import backup<input type="file" accept="application/json,.json" data-change="import" class="hidden"></label>' +
      '<p class="hint">Your weigh-ins live only on this phone, in this browser. Export a backup now and then (to iCloud or Google Drive, say) so a new phone doesn’t mean starting again.</p></section>';
    h += '<button type="button" class="textbtn danger" style="align-self:flex-start" data-act="reset">Delete everything and start again</button>';
    h += '<p class="hint" style="font-size:12px">Purple Turtle ' + VERSION + ' · No accounts, no tracking, nothing uploaded.</p>';
    return h;
  }

  // ======================================================================
  // Render
  // ======================================================================
  function render() {
    if (screen === 'setup') app.innerHTML = viewSetup();
    else if (screen === 'prompt') app.innerHTML = viewPrompt();
    else if (screen === 'settings') app.innerHTML = viewSettings();
    else app.innerHTML = viewHome();
    if (screen === 'prompt') setTimeout(function () { var i = document.getElementById(units() === 'st' ? 'tw-st' : 'tw'); if (i) i.focus(); }, 60);
  }
  function go(s) { screen = s; render(); window.scrollTo(0, 0); }
  function applyTheme() {
    var r = document.documentElement;
    if (S.theme === 'dark' || S.theme === 'light') r.setAttribute('data-theme', S.theme); else r.removeAttribute('data-theme');
    var bg = getComputedStyle(r).getPropertyValue('--bg').trim();
    var m = document.querySelector('meta[name="theme-color"]'); if (m && bg) m.setAttribute('content', bg);
  }
  function chooseScreen() {
    if (!S.profile) { form = setupForm(); return 'setup'; }
    var m = model(), today = todayISO();
    if ((!m || !m.todayEntry) && S.skipped !== today) { promptMode = 'daily'; return 'prompt'; }
    return 'home';
  }

  // ======================================================================
  // Actions
  // ======================================================================
  var A = {
    setUnits: function (el) { captureSetup(); form.units = el.dataset.v; render(); },
    setGoal: function (el) { captureSetup(); form.goal = el.dataset.v; render(); },
    setPace: function (el) { captureSetup(); form.pace = +el.dataset.v; render(); },
    start: function () {
      captureSetup();
      if (!validKg(form.kg)) { toast('Enter your weight today'); return; }
      if (form.target != null && !validKg(form.target)) { toast('That goal weight doesn’t look right'); return; }
      S.profile = { name: form.name, units: form.units, goal: form.goal, target: form.goal === 'maintain' ? null : form.target, pace: form.pace };
      upsert(todayISO(), form.kg); form = null; save(); go('home');
    },
    saveToday: function () {
      var kg = readW('tw');
      if (!validKg(kg)) { toast('Enter your weight'); return; }
      upsert(todayISO(), kg); save(); go('home');
    },
    skip: function () { S.skipped = todayISO(); save(); go('home'); },
    cancelPrompt: function () { go('home'); },
    editToday: function () { promptMode = 'edit'; go('prompt'); },
    settings: function () { go('settings'); },
    home: function () { go('home'); },
    range: function (el) { S.ui.range = el.dataset.v; save(); render(); },
    units: function (el) { S.profile.units = el.dataset.v; save(); render(); },
    goal: function (el) { S.profile.goal = el.dataset.v; if (el.dataset.v === 'maintain') S.profile.target = null; save(); render(); },
    pace: function (el) { S.profile.pace = +el.dataset.v; save(); render(); },
    saveGoal: function () {
      var kg = readW('s-goal');
      if (kg != null && !validKg(kg)) { toast('That goal weight doesn’t look right'); return; }
      S.profile.target = kg; save(); render(); toast(kg == null ? 'Goal weight cleared' : 'Goal saved');
    },
    theme: function (el) { S.theme = el.dataset.v; save(); applyTheme(); render(); },
    addPast: function () {
      var d = document.getElementById('s-date').value, kg = readW('s-past');
      if (!d || d > todayISO()) { toast('Pick a date'); return; }
      if (!validKg(kg)) { toast('Enter a weight'); return; }
      upsert(d, kg); save(); render(); toast('Saved ' + fmtW(kg) + ' for ' + fmtDay(d));
    },
    delW: function (el) {
      if (!confirm('Delete the weigh-in for ' + fmtDay(el.dataset.d) + '?')) return;
      S.weights = S.weights.filter(function (w) { return w.d !== el.dataset.d; }); save(); render();
    },
    showAll: function () { S.ui.showAll = true; render(); },
    export: function () {
      var blob = new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' });
      var url = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = url; a.download = 'purple-turtle-backup-' + todayISO() + '.json';
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    },
    share: function () { shareImage(); },
    reset: function () {
      if (!confirm('Delete all your weigh-ins and settings from this phone?')) return;
      if (!confirm('Are you sure? This can’t be undone unless you have a backup.')) return;
      try { localStorage.removeItem(KEY); } catch (e) {}
      S = defaults(); applyTheme(); go(chooseScreen());
    }
  };
  app.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]'); if (!el) return;
    var fn = A[el.dataset.act]; if (fn) { e.preventDefault(); fn(el); }
  });
  app.addEventListener('change', function (e) {
    var el = e.target, k = el.dataset.change; if (!k) return;
    if (k === 'name') { S.profile.name = el.value.trim().slice(0, 30); save(); toast('Saved'); }
    else if (k === 'import' && el.files[0]) {
      var fr = new FileReader();
      fr.onload = function () {
        try {
          var s = JSON.parse(fr.result);
          if (!s || !Array.isArray(s.weights) || !s.profile) throw new Error('bad');
          if (!confirm('Replace everything on this phone with this backup (' + s.weights.length + ' weigh-ins)?')) return;
          localStorage.setItem(KEY, JSON.stringify(s)); S = load(); applyTheme(); go('home'); toast('Backup restored');
        } catch (err) { toast('That file isn’t a Purple Turtle backup'); }
      };
      fr.readAsText(el.files[0]);
    }
  });
  app.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    var id = e.target.id || '';
    if (screen === 'prompt' && id.indexOf('tw') === 0) { e.preventDefault(); A.saveToday(); }
  });

  // ======================================================================
  // Share image (drawn on a canvas, shared via the phone's share sheet)
  // ======================================================================
  function shareImage() {
    var m = model(); if (!m || m.sr.length < 2) { toast('Add a few weigh-ins first'); return; }
    var cs = getComputedStyle(document.documentElement);
    function v(n) { return cs.getPropertyValue(n).trim(); }
    var W = 1080, H = 1350, P = 90, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    var x = cv.getContext('2d');
    x.fillStyle = v('--bg'); x.fillRect(0, 0, W, H);
    // turtle
    x.save(); x.translate(P, P); x.scale(3, 3); x.fillStyle = v('--accent'); x.strokeStyle = v('--accent');
    x.lineWidth = 2.2; x.lineCap = 'round'; x.stroke(new Path2D('M5.5 21 L2.8 22.6'));
    ['M8 21.2a2.2 2.2 0 0 1 4.4 0v2.1a2.2 2.2 0 0 1-4.4 0z', 'M19.6 21.2a2.2 2.2 0 0 1 4.4 0v2.1a2.2 2.2 0 0 1-4.4 0z',
      'M25 18.5 C25 15.8 27.2 14.4 29 15.6 C30.6 16.7 30.2 19.6 27.8 20.6 L25 21 Z', 'M4.5 21.5 C4.5 13 9.6 8.5 16 8.5 C22.4 8.5 27.5 13 27.5 21.5 Z'].forEach(function (d) { x.fill(new Path2D(d)); });
    x.fillStyle = v('--bg'); x.beginPath(); x.arc(28, 17.3, 0.95, 0, Math.PI * 2); x.fill();
    x.strokeStyle = v('--bg'); x.lineWidth = 1.6; x.beginPath(); x.moveTo(4.5, 21.5); x.lineTo(27.5, 21.5); x.stroke();
    x.restore();
    var F = "'DM Sans', system-ui, sans-serif";
    x.fillStyle = v('--text'); x.font = '600 52px ' + F; x.textBaseline = 'middle';
    x.fillText('Purple Turtle', P + 112, P + 48);
    x.fillStyle = v('--muted'); x.font = '500 38px ' + F; x.textBaseline = 'alphabetic';
    x.fillText((S.profile.name ? S.profile.name + '’s trend' : 'My trend') + ' · ' + fmtDay(todayISO()), P, 330);
    x.fillStyle = v('--text'); x.font = '600 150px ' + F; x.fillText(fmtW(m.now).replace(/ (kg|lb)$/, ''), P - 6, 480);
    var tw = x.measureText(fmtW(m.now).replace(/ (kg|lb)$/, '')).width;
    x.fillStyle = v('--muted'); x.font = '500 54px ' + F; x.fillText(units() === 'kg' ? 'kg' : 'lb', P + tw + 10, 480);
    var wc = m.weekChange;
    x.fillStyle = v('--accent'); x.font = '600 44px ' + F;
    x.fillText(wc == null ? '' : Math.abs(wc) < 0.05 ? 'Steady this week' : (wc < 0 ? '↓ ' : '↑ ') + fmtDelta(wc) + ' this week', P, 560);
    // chart (last month)
    var c = chartData(m, '1m'), CX = P, CY = 640, CW = W - 2 * P, CH = 520;
    var ys = []; c.pts.forEach(function (q) { ys.push(q.kg, q.t); });
    var lo = Math.min.apply(null, ys) - 0.3, hi = Math.max.apply(null, ys) + 0.3;
    function X(n) { return CX + (n - c.xMin) / (c.xMax - c.xMin) * CW; }
    function Y(val) { return CY + (hi - val) / (hi - lo) * CH; }
    x.fillStyle = v('--surface'); roundRect(x, CX - 30, CY - 40, CW + 60, CH + 80, 40); x.fill();
    x.lineJoin = 'round'; x.lineCap = 'round';
    x.strokeStyle = v('--daily'); x.lineWidth = 4; x.beginPath(); c.pts.forEach(function (q, i) { i ? x.lineTo(X(q.n), Y(q.kg)) : x.moveTo(X(q.n), Y(q.kg)); }); x.stroke();
    x.strokeStyle = v('--accent'); x.lineWidth = 9; x.beginPath(); c.pts.forEach(function (q, i) { i ? x.lineTo(X(q.n), Y(q.t)) : x.moveTo(X(q.n), Y(q.t)); }); x.stroke();
    var lp = c.pts[c.pts.length - 1]; x.fillStyle = v('--accent'); x.beginPath(); x.arc(X(lp.n), Y(lp.t), 14, 0, Math.PI * 2); x.fill();
    x.fillStyle = v('--muted'); x.font = '500 30px ' + F;
    x.fillText('Faint line: daily weigh-ins. Purple line: the trend.', P, H - 70);
    cv.toBlob(function (blob) {
      if (!blob) { toast('Couldn’t make the image'); return; }
      var file = new File([blob], 'purple-turtle-trend.png', { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        navigator.share({ files: [file], title: 'My Purple Turtle trend' }).catch(function () {});
      } else {
        var url = URL.createObjectURL(blob), a = document.createElement('a');
        a.href = url; a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      }
    }, 'image/png');
  }
  function roundRect(x, a, b, w, h, r) { x.beginPath(); x.moveTo(a + r, b); x.arcTo(a + w, b, a + w, b + h, r); x.arcTo(a + w, b + h, a, b + h, r); x.arcTo(a, b + h, a, b, r); x.arcTo(a, b, a + w, b, r); x.closePath(); }

  // ======================================================================
  // Boot
  // ======================================================================
  applyTheme();
  if (window.matchMedia) { var mq = window.matchMedia('(prefers-color-scheme: light)'); if (mq.addEventListener) mq.addEventListener('change', applyTheme); }
  go(chooseScreen());
  // A new day while the app is left open: show the prompt when it comes back into view
  var lastDay = todayISO();
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') return;
    if (todayISO() !== lastDay) { lastDay = todayISO(); if (screen !== 'setup' && screen !== 'settings') go(chooseScreen()); }
  });
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(function () {});
})();
