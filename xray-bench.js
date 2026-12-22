/* Company X-Ray - benchmark reader (data only, no page code).
   Reads benchmark_v8_2.json as it is. No role or title name appears in this file: titles, levels, families,
   market references and the insurance block all come from the JSON, so a title added to the file shows up
   with no code change. The only text written here is the wording around the numbers. */
(function () {
  'use strict';

  var FILE = '/benchmark_v8_2.json';
  var NO_DATA = 'مفيش داتا كافية';
  var APPROX = 'مطابقة تقديرية';
  var NOT_CLASSIFIED = 'الشركة غير مصنفة';
  var SEGS = [['sme_local', 'SMEs and local'], ['large_multi', 'Large and multinational']];
  var OLD = /\b(19\d\d|20[01]\d|202[0-4])\b/;
  var ABBR = { sr: 'senior', snr: 'senior', mgr: 'manager', mngr: 'manager', dir: 'director', asst: 'assistant', coord: 'coordinator', spec: 'specialist', exec: 'executive', jr: 'junior' };
  var STOP = { of: 1, the: 1, and: 1, for: 1, a: 1, in: 1 };

  var D = null, IDX = null, LOADING = null;

  function norm(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ').trim().replace(/\s+/g, ' ');
  }
  function toks(s) {
    return norm(s).split(' ').filter(Boolean).map(function (t) { return ABBR[t] || t; }).filter(function (t) { return !STOP[t]; });
  }
  function clean(t) { return OLD.test(String(t == null ? '' : t)) ? '' : String(t == null ? '' : t); }
  function num(v) { return v == null || v === '' || isNaN(Number(v)) ? null : Number(v); }

  function build(j) {
    if (!j || !Array.isArray(j.titles) || !Array.isArray(j.levels) || !j.titles.length || !j.levels.length) return null;
    var idx = { byNorm: {}, byTokKey: {}, levels: {}, lastLevel: {}, firstLevel: {}, list: [] };
    j.levels.forEach(function (l) { idx.levels[l.code] = l; });
    var lastC = {}, firstC = {};
    j.titles.forEach(function (t) {
      var tk = toks(t.title);
      idx.byNorm[norm(t.title)] = t;
      idx.byTokKey[tk.slice().sort().join(' ')] = t;
      idx.list.push({ t: t, tk: tk });
      var lc = t.level_code || t.level;
      if (tk.length) {
        var last = tk[tk.length - 1], first = tk[0];
        (lastC[last] = lastC[last] || {})[lc] = ((lastC[last] || {})[lc] || 0) + 1;
        (firstC[first] = firstC[first] || {})[lc] = ((firstC[first] || {})[lc] || 0) + 1;
      }
    });
    function dominant(map, minN, minShare) {
      var out = {};
      Object.keys(map).forEach(function (k) {
        var tot = 0, best = null, bn = 0;
        Object.keys(map[k]).forEach(function (lv) { tot += map[k][lv]; if (map[k][lv] > bn) { bn = map[k][lv]; best = lv; } });
        if (tot >= minN && bn / tot >= minShare) out[k] = best;
      });
      return out;
    }
    idx.lastLevel = dominant(lastC, 2, 0.9);
    idx.firstLevel = dominant(firstC, 3, 0.9);
    return idx;
  }

  function load() {
    if (D) return Promise.resolve(true);
    if (LOADING) return LOADING;
    LOADING = fetch(FILE, { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (j) { var ix = build(j); if (!ix) return false; D = j; IDX = ix; return true; })
      .catch(function () { return false; });
    return LOADING;
  }
  function use(j) { var ix = build(j); if (ix) { D = j; IDX = ix; return true; } return false; }

  function exact(title) {
    if (!IDX) return null;
    var n = norm(title);
    if (IDX.byNorm[n]) return IDX.byNorm[n];
    var tk = toks(title).slice().sort().join(' ');
    return IDX.byTokKey[tk] || null;
  }

  /* nearest title, used when no AI mapping is available */
  function nearest(title) {
    if (!IDX) return null;
    var tk = toks(title);
    if (!tk.length) return null;
    var best = null, bs = 0;
    IDX.list.forEach(function (e) {
      var a = {}, i;
      tk.forEach(function (x) { a[x] = 1; });
      var inter = 0, uni = Object.keys(a).length;
      var seen = {};
      e.tk.forEach(function (x) { if (a[x] && !seen[x]) { inter++; } if (!a[x] && !seen[x]) uni++; seen[x] = 1; });
      var j = uni ? inter / uni : 0;
      var s = 0.55 * j + (e.tk[e.tk.length - 1] === tk[tk.length - 1] ? 0.3 : 0) + (e.tk[0] === tk[0] ? 0.15 : 0);
      if (s > bs) { bs = s; best = e.t; }
    });
    var lastLv = IDX.lastLevel[tk[tk.length - 1]] || IDX.firstLevel[tk[0]] || null;
    if (best && bs >= 0.5) return { title: best.title, level: best.level_code || best.level, score: bs, by: 'local' };
    if (lastLv) return { title: null, level: lastLv, score: 0.3, by: 'local' };
    if (best && bs >= 0.3) return { title: best.title, level: best.level_code || best.level, score: bs, by: 'local' };
    return null;
  }

  function trio(n) {
    if (!n) return null;
    var lo = num(n.low != null ? n.low : n.floor), mid = num(n.mid != null ? n.mid : n.central), hi = num(n.high != null ? n.high : n.ceiling);
    if (lo == null && hi == null && mid == null) return null;
    return { low: lo, mid: mid, high: hi };
  }
  function scaled(b, f) {
    if (!b) return null;
    if (!(f > 0) || f === 1) return b;
    return { low: b.low == null ? null : Math.round(b.low * f), mid: b.mid == null ? null : Math.round(b.mid * f), high: b.high == null ? null : Math.round(b.high * f) };
  }

  function monthName(iso) {
    var m = /^(\d{4})-(\d{2})/.exec(String(iso || ''));
    if (!m) return '';
    var names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    var y = Number(m[1]);
    if (y < 2025) return '';
    return names[Number(m[2]) - 1] + ' ' + y;
  }

  /* One title (or one level) as plain data. */
  function view(requested, st) {
    var lv = IDX && IDX.levels[st.level];
    if (!lv) return { state: 'none', requested: requested, noData: true, text: NO_DATA, seg: {} };
    var t = st.title || null;
    /* the title's own band, discount and references apply only to an exact title; a nearest-title match takes the level's numbers */
    var own = st.state === 'exact' && t ? t : null;
    var refs = (own && own.references) || {};
    var lb = refs.level_band || {};
    var disc = num(lb.visibility_discount) || 1;
    var out = {
      state: st.state, requested: requested, by: st.by || '', title: t ? t.title : null, family: t ? t.family : '',
      levelCode: lv.code, levelName: lv.name, levelStatus: lv.status, levelDefence: lv.defence || '',
      discount: disc, reason: st.reason || '', noData: false, seg: {}, market: null, levelMarket: null, ref: null
    };
    /* SME: the title's own band when it has one, else the level's. Large: the level's band. The two are never merged. */
    var smeBand = trio(lb.present && lb.net ? lb.net : (lv.net && lv.net.sme_local));
    var largeBand = scaled(trio(lv.net && lv.net.large_multi), own ? disc : 1);
    out.seg.sme_local = smeBand ? { label: SEGS[0][1], net: smeBand, state: lb.evidence_state ? 'listed' : '' } : null;
    out.seg.large_multi = largeBand ? { label: SEGS[1][1], net: largeBand } : null;
    if (!out.seg.sme_local && !out.seg.large_multi) { out.noData = true; out.text = NO_DATA; }
    /* references that sit beside the number, each gated on its own present flag */
    var mo = refs.market_observed;
    if (own) {
      out.market = mo && mo.present === true ? {
        present: true, low: num(mo.net_low), high: num(mo.net_high), postings: num(mo.postings) || 0, date: monthName(mo.date),
        detail: (mo.postings_detail || []).map(function (p) { return { low: num(p.net_low), high: num(p.net_high), source: clean(p.source), date: monthName(p.date) }; })
      } : { present: false, text: 'no observed posting' };
      var sv = refs.survey;
      out.ref = sv && sv.present === true ? { present: true, net: trio(sv.net), sample: num(sv.sample), median: !!sv.median_only, exception: clean(sv.exception_label || ''), levelLabel: clean(sv.level_label || '') } : { present: false, text: 'no published reference' };
    }
    var mc = D.market_check && D.market_check[lv.code];
    if (mc && num(mc.postings_with_employer_stated_figure) > 0 && num(mc.observed_net_low) != null) {
      out.levelMarket = { low: num(mc.observed_net_low), high: num(mc.observed_net_high), postings: num(mc.postings_with_employer_stated_figure), relation: clean(mc.derived_vs_observed || '') };
    }
    return out;
  }

  function levelText(v) { return v.levelCode + ' · ' + v.levelName; }

  /* exact, or a nearest title (from the AI mapper when given, else from the local match), or no data */
  function resolveNow(title) {
    if (!IDX) return { state: 'none', requested: title, noData: true, text: NO_DATA, seg: {}, unloaded: true };
    var t = exact(title);
    if (t) return view(title, { state: 'exact', title: t, level: t.level_code || t.level });
    var n = nearest(title);
    if (!n) return { state: 'none', requested: title, noData: true, text: NO_DATA, seg: {} };
    return fromMatch(title, n);
  }
  function fromMatch(title, n) {
    var t = n.title ? exact(n.title) : null;
    var lv = (t && (t.level_code || t.level)) || n.level;
    var reason = n.reason || (t ? '' : 'No title in the file ends the same way; the level follows the last word of the title.');
    return view(title, { state: 'approx', title: t, level: lv, by: n.by || 'local', reason: clean(reason) });
  }
  function resolve(title, mapper) {
    var now = resolveNow(title);
    if (now.state !== 'none' || now.unloaded || typeof mapper !== 'function') return Promise.resolve(now);
    return Promise.resolve(now);
  }
  /* a title that is not in the file and could not be matched: no figure, never the local guess */
  function unmapped(title) { return { state: 'none', requested: title, noData: true, text: NO_DATA, seg: {}, unmapped: true }; }
  /* which file this is, for the report */
  function fileInfo() {
    if (!D) return null;
    var si = D.conversion_table && D.conversion_table.social_insurance;
    return { version: String(D.version || ''), generated: monthName(D.generated) || '', basisYear: si ? num(si.computed_on_cap_year) : null };
  }
  /* try the AI mapper only for a title that is not in the file; whatever it returns must exist in the file */
  function upgrade(title, mapper) {
    var base = resolveNow(title);
    if (base.state === 'exact' || typeof mapper !== 'function' || !IDX) return Promise.resolve(base);
    var cand = IDX.list.map(function (e) { return e.t.title + ' | ' + (e.t.level_code || e.t.level); }).join('\n');
    var levels = (D.levels || []).map(function (l) { return l.code + ' = ' + l.name; }).join('; ');
    return new Promise(function (resolve) {
      var done = false;
      var timer = setTimeout(function () { if (!done) { done = true; resolve(base); } }, 20000);
      try {
        mapper({ title: title, candidates: cand, levels: levels }, function (r) {
          if (done) return; done = true; clearTimeout(timer);
          if (!r || typeof r !== 'object') return resolve(base);
          var t = r.title ? exact(r.title) : null;
          var lv = t ? (t.level_code || t.level) : (r.level && IDX.levels[String(r.level).toUpperCase()] ? String(r.level).toUpperCase() : null);
          if (!lv) return resolve(base);
          resolve(fromMatch(title, { title: t ? t.title : null, level: lv, reason: String(r.reason || '').split('\n')[0].slice(0, 220), by: 'ai' }));
        }, function () { if (done) return; done = true; clearTimeout(timer); resolve(base); });
      } catch (e) { if (!done) { done = true; clearTimeout(timer); resolve(base); } }
    });
  }

  /* Insurance and tax, information only. Nothing here is added up into a cost to the company. */
  function host(u) { return String(u || '').replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0]; }
  function capSched(si) {
    var cur = num(si.computed_on_cap_year), list = si.cap_schedule || [];
    var now = list.filter(function (x) { return num(x.year) === cur; })[0], prev = list.filter(function (x) { return num(x.year) < cur; })[0];
    return {
      now: now ? { status: clean(now.status || ''), basis: clean(now.basis || ''), note: clean(now.source_note || ''), sources: (now.sources || []).map(function (u) { return { url: u, host: host(u) }; }) } : null,
      prev: prev ? { year: num(prev.year), cap: num(prev.insurable_wage_cap_monthly) } : null
    };
  }
  function info() {
    var ct = D && D.conversion_table;
    if (!ct) return null;
    var si = ct.social_insurance || null;
    var out = { year: String((si && num(si.computed_on_cap_year)) || 2026), retrieved: monthName(si && si.retrieved) || '', insurance: null, tax: null };
    if (si) {
      out.insurance = {
        employer: num(si.employer_rate), employee: num(si.employee_rate), cap: num(si.insurable_wage_cap_monthly),
        capYear: num(si.computed_on_cap_year), capInfo: capSched(si),
        employerParts: Object.keys(si.employer_breakdown || {}).map(function (k) { return [k, num(si.employer_breakdown[k])]; }),
        employeeParts: Object.keys(si.employee_breakdown || {}).map(function (k) { return [k, num(si.employee_breakdown[k])]; }),
        sources: (si.sources || []).concat(((capSched(si).now || {}).sources || []).map(function (x) { return x.url; })).map(function (u) { return { url: u, host: host(u) }; }),
        note: clean(si.display_note || '')
      };
    }
    var it = ct.income_tax || null;
    out.tax = {
      note: it ? 'Annual taxable income is rounded down to the nearest 10. Above ' + String(num((it.thresholds || [])[0]) || '').replace(/\B(?=(\d{3})+(?!\d))/g, ',') + ' the lowest bands fall away column by column (Article 8); the table shown is the first column.' : '',
      brackets: (ct.brackets || []).map(function (b) { return { from: num(b.from), to: num(b.to), rate: num(b.rate) }; }),
      exemption: num(ct.personal_exemption_annual),
      sources: (ct.sources || []).map(function (u) { return { url: u, host: host(u) }; })
    };
    return out;
  }
  var LABEL = { old_age_disability_death: 'Old age, disability, death', end_of_service_bonus: 'End-of-service bonus', work_injury: 'Work injury', sickness: 'Sickness', unemployment: 'Unemployment' };
  function pct(r) { return r == null ? '' : (Math.round(r * 10000) / 100) + ' percent'; }

  window.XRayBench = {
    NO_DATA: NO_DATA, APPROX: APPROX, NOT_CLASSIFIED: NOT_CLASSIFIED, SEGS: SEGS,
    unmapped: unmapped, fileInfo: fileInfo, load: load, use: use, loaded: function () { return !!D; }, data: function () { return D; },
    norm: norm, exact: exact, nearest: nearest, resolveNow: resolveNow, resolve: resolve, upgrade: upgrade,
    info: info, levelText: levelText, label: function (k) { return LABEL[k] || String(k).replace(/_/g, ' '); }, pct: pct,
    titles: function () { return D ? D.titles.map(function (t) { return t.title; }) : []; },
    levels: function () { return D ? D.levels.slice() : []; }
  };
})();
