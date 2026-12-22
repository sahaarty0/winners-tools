/* =====================================================================
   Company X-Ray — Evidence & Confidence layer
   ---------------------------------------------------------------------
   The /xray page itself lives in Apps Script (XRAY_URL). The Cloudflare
   worker (functions/_lib.js -> serveUi) injects this file into that page
   after the google.script.run shim, so nothing in Apps Script changes.

   What it does, once the tool renders a report:
     1. Adds a "Source & Confidence" card: per-section confidence, what
        evidence sits behind each section, and links to the exact sources.
     2. Replaces every "0% • Low" that the server never scored with an
        explicit "Not scored" state and the reason.
     3. Marks benchmark-derived figures as ESTIMATED and puts the source
        (or its absence) next to the claims that have one.
     4. Adds dates to the source list, and the report toolbar:
        Export PDF / Print / Copy summary.
   ===================================================================== */
(function () {
  'use strict';

  var STATE = { result: null, roles: [], results: {}, extra: [], busy: false, chips: [], rows: {}, gen: 0, timer: null, fellBack: false, note: '', tab: 'bench' };
  var CHIP = 0;

  /* ------------------------------------------------------------------ */
  /* small helpers                                                       */
  /* ------------------------------------------------------------------ */
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function num(v) {
    var n = Number(v);
    return isFinite(n) ? n : null;
  }
  function money(v, cur) {
    var n = num(v);
    if (n === null || n <= 0) return '—';
    return new Intl.NumberFormat('en-EG', { maximumFractionDigits: 0 }).format(n) + ' ' + (cur || 'EGP');
  }
  function rangeText(o, cur) {
    if (!o || o.min == null || o.max == null) return 'Insufficient data';
    var lo = Number(o.min), hi = Number(o.max);
    return (lo === hi ? money(lo, cur) : money(lo, cur) + ' – ' + money(hi, cur)) + ' / month';
  }
  function annualText(o, cur) {
    if (!o || o.min == null || o.max == null) return '—';
    var lo = Number(o.min) * 12, hi = Number(o.max) * 12;
    return (lo === hi ? money(lo, cur) : money(lo, cur) + ' – ' + money(hi, cur)) + ' / year';
  }
  function readField(id) {
    var el = document.getElementById(id);
    return el ? String(el.value || '').trim() : '';
  }
  function fmtDate(d) {
    if (!d) return null;
    var s = String(d).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : String(d);
  }
  function todayISO() {
    var d = new Date();
    var p = function (x) { return (x < 10 ? '0' : '') + x; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function toast(msg, isError) {
    var t = document.getElementById('xp-toast');
    if (!t) {
      t = el('div', 'xp-toast');
      t.id = 'xp-toast';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.className = 'xp-toast show' + (isError ? ' err' : '');
    clearTimeout(t._timer);
    t._timer = setTimeout(function () { t.className = 'xp-toast'; }, isError ? 6000 : 3200);
  }
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      if (document.querySelector('script[data-xp="' + src + '"]')) return resolve();
      var s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.setAttribute('data-xp', src);
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error('Could not load ' + src)); };
      document.head.appendChild(s);
    });
  }

  /*MODEL-BEGIN*/
  /* ------------------------------------------------------------------ */
  /* Shared model: what the page, the comparison table and the PDF say.  */
  /* Pure functions. Every benchmark figure is read from the payload     */
  /* (the approved benchmark file); nothing is computed or rounded.      */
  /* ------------------------------------------------------------------ */
  var XM = (function () {
    var SEG_LABEL = { sme_local: 'SME and local', large_multi: 'Large and multinational' };
    var BANNED = /probable\s*offer|most\s*probable/i;

    function fmt(n) {
      if (n == null || n === '' || isNaN(Number(n))) return '';
      return Number(n).toLocaleString('en-US');
    }
    function band(b) {
      if (!b) return null;
      return { floor: b.floor, central: b.central, ceiling: b.ceiling };
    }
    function rangeStr(b) {
      if (!b) return '';
      if (b.floor == null && b.ceiling == null) return fmt(b.central);
      return fmt(b.floor) + ' – ' + fmt(b.ceiling);
    }

    /* D4, second filter: a figure only reaches the page if it passed the server filter AND these checks. */
    function passedMentions(salary) {
      var pres = (salary && salary.presentation) || {};
      var list = Array.isArray(pres.published_salary_mentions) ? pres.published_salary_mentions : [];
      return list.filter(function (x) {
        if (!x || !(Number(x.monthly_min) > 0) || !(Number(x.monthly_max) > 0)) return false;
        if (x.status === 'EXCLUDED') return false;
        if (x.limitation && /EXCLUDED|REJECT|MISMATCH|SANITY|MIRROR|NOT_EXPLICIT/i.test(String(x.limitation))) return false;
        if (/glassdoor\.(fr|co\.in|de|ca|co\.uk|in)\b/i.test(String(x.source_url || x.url || ''))) return false;
        return true;
      });
    }
    function rejectedCount(salary) {
      if (!salary) return 0;
      if (typeof salary.rejected_figure_count === 'number') return salary.rejected_figure_count;
      var a = salary.evidence_audit || {};
      return Number(a.excluded_count) || 0;
    }

    function strengthWord(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'No match'; }

    /* One cell of the benchmark, rendered as plain data (the page and the PDF both draw it). */
    function cell(view, name, state) {
      var seg = (view.segments || {})[name];
      var per = ((view.match || {}).per_segment || {})[name] || {};
      var c = {
        seg: name, segLabel: SEG_LABEL[name], present: !!(seg && seg.present === true), state: state || 'Insufficient',
        strength: per.strength || null, signals: per.signals || 0,
        net: null, gross: null, central: null, medianOnly: false, vintage: '', basisLine: '', detail: [],
        evidence: '', sources: [], note: '', cellLabel: '', levelLine: ''
      };
      if (!c.present) {
        c.state = 'Insufficient';
        c.note = name === 'sme_local' ? 'No verified ad for this role - survey only' : 'No survey row for this role - ad-only';
        return c;
      }
      if (name === 'sme_local') {
        c.vintage = 'December 2026'; c.shown = 'December 2026';
        c.gross = band(seg.gross); c.net = band(seg.net);
        c.evidence = seg.evidence || '';
        c.sources = Array.isArray(seg.sources) ? seg.sources : [];
        var ads = Number(seg.ads);
        if (ads === 1) { c.note = 'one source only'; }
        c.countLine = (c.sources.length) + (c.sources.length === 1 ? ' source' : ' sources');
      } else {
        c.vintage = '2024 survey, carried to 2026'; c.shown = 'adjusted to 2026 levels';
        var b = seg.band_2026 || {};
        c.gross = band(b.gross); c.net = band(b.net);
        c.evidence = seg.evidence || '';
        c.levelLine = (seg.level_label || '') + (seg.sample != null ? ' · sample ' + seg.sample : '');
        c.detail = [];
        if (seg.chain) c.detail.push('Chain: ' + seg.chain);
        if (seg.factor != null) c.detail.push('Factor: ' + seg.factor);
        if (seg.survey) c.detail.push(seg.survey);
        if (seg.cell_label) { c.cellLabel = seg.cell_label; if (seg.cell_label_note) c.detail.push(seg.cell_label_note); }
        if (seg.median_only_note) c.detail.push(seg.median_only_note);
        if (seg.same_row_note) c.detail.push(seg.same_row_note);
        if (seg.percentiles_published === false) {
          c.medianOnly = true;
          c.note = 'median only - the survey publishes no percentiles for this cell';
        }
      }
      c.central = c.net ? c.net.central : null;
      return c;
    }

    /* The whole benchmark section, as data. */
    function benchmark(salary) {
      var v = salary && salary.benchmark_view;
      if (!v) return { available: false, message: 'No benchmark data came with this report.' };
      if (v.no_benchmark_reason) return { available: false, message: v.no_benchmark_reason, view: v };
      var sel = v.selection || {};
      var cells = (sel.show || []).map(function (n) { return cell(v, n, (v.states || {})[n]); });
      var absent = [];
      var notes = sel.segment_notes || {};
      Object.keys(notes).forEach(function (k) { absent.push({ seg: k, segLabel: SEG_LABEL[k], text: notes[k] }); });
      cells.forEach(function (c) { c.headline = (sel.headline_segment === c.seg); });
      var shownNames = (sel.show || []).concat(Object.keys(notes));
      var others = ['sme_local', 'large_multi'].filter(function (n) {
        return shownNames.indexOf(n) < 0 && v.segments && v.segments[n] && v.segments[n].present === true;
      }).map(function (n) { return cell(v, n, (v.states || {})[n]); });
      return {
        available: true, view: v, cells: cells, absent: absent, others: others,
        notice: sel.notice || '', substitution: sel.substitution_note || '', reason: sel.reason || '',
        label: (v.wording && v.wording.label) || 'Estimated range',
        under: (v.wording && v.wording.under) || 'Estimated for the title, not this employer\'s pay. No company-disclosed salary was found.',
        disagreement: v.disagreement ? v.disagreement.message : '',
        match: v.match || {}, floor: v.statutory_floor || null, headlineSeg: sel.headline_segment || null
      };
    }

    function matchLine(m) {
      var mm = m || {};
      if (!mm.matched_title) return 'Title match: none';
      var parts = [];
      Object.keys(mm.per_segment || {}).forEach(function (k) {
        var p = mm.per_segment[k];
        if (p && p.strength) parts.push(SEG_LABEL[k] + ': ' + strengthWord(p.strength) + ' (' + p.signals + (k === 'sme_local' ? ' ads' : ' respondents') + ')');
      });
      return 'Matched title: ' + mm.matched_title + (mm.title_match === 'alias' ? ' (alias of the requested title)' : '') +
        (parts.length ? ' · ' + parts.join(' · ') : '');
    }

    /* The three evidence states (Single source, Estimated, Insufficient), from the evidence itself. A null score is never read as 0 or as a pass. */
    function stateOf(kind, d) {
      if (kind === 'identity') {
        var n = (d.sources || []).length;
        return n >= 2 ? 'Estimated' : (n === 1 ? 'Single source' : 'Insufficient');
      }
      if (kind === 'feedback') {
        if (!d || /INSUFFICIENT/i.test(String(d.status || ''))) return 'Insufficient';
        return (d.independent || 0) >= 2 ? 'Estimated' : ((d.independent || 0) === 1 ? 'Single source' : 'Insufficient');
      }
      if (kind === 'mentions') {
        var k = d.count || 0;
        return k >= 2 ? 'Estimated' : (k === 1 ? 'Single source' : 'Insufficient');
      }
      return 'Insufficient';
    }

    function domainsOf(list) {
      var seen = {}, out = [];
      (list || []).forEach(function (x) {
        var d = x && (x.domain || (String(x.url || '').replace(/^https?:\/\//, '').split('/')[0] || ''));
        if (d && !seen[d]) { seen[d] = 1; out.push(d); }
      });
      return out;
    }

    function characterisation(company) {
      var ch = (company && company.characterisation) || null;
      var names = ['size', 'headcount', 'ownership', 'sector', 'location'];
      var labels = { size: 'Size', headcount: 'Headcount', ownership: 'Ownership', sector: 'Sector', location: 'Location' };
      return names.map(function (k) {
        var a = ch && ch[k];
        var v = a && a.value && a.value !== 'null' ? String(a.value).replace(/_/g, ' ') : '';
        if (k === 'headcount' && v && a.source) v = v + ' · source: ' + a.source;
        var st = a && a.status ? String(a.status) : '';
        var known = !!v && !/^\s*unknown\s*$/i.test(v) && !/^\s*unknown\s*$/i.test(st);
        return {
          key: k, label: labels[k], known: known,
          value: known ? v : 'Not classified',
          status: known && st ? st : 'Not classified',
          evidence: a && a.evidence && known ? a.evidence : 'none found',
          date: a && a.found_on ? (function (v) { var d = new Date(v); return isNaN(d.getTime()) ? String(v) : d.toISOString().slice(0, 10); })(a.found_on) : ''
        };
      });
    }

    /* One comparison row per role. */
    function compareRow(role, entry) {
      var row = { role: role, status: entry && entry.status || 'waiting', segment: '', state: '', range: '', match: '', mentions: 0, sources: 0, error: entry && entry.error || '' };
      var rep = entry && entry.report;
      if (!rep) return row;
      var b = benchmark(rep.salary);
      var first = b.available && b.cells.length ? b.cells[0] : null;
      if (b.available && b.cells.length) {
        /* one line per segment, so each range sits next to its own segment name */
        row.segment = b.cells.map(function (c) { return c.segLabel; }).join('\n');
        row.range = b.cells.map(function (c) {
          return c.present ? (c.medianOnly ? fmt(c.central) + ' (median only)' : rangeStr(c.net) + ' net') : 'No band for this title';
        }).join('\n');
        row.state = b.cells.map(function (c) { return c.present ? c.state : 'Insufficient'; }).join(' / ');
        row.match = (b.match && b.match.matched_title) ? b.match.matched_title : 'No match';
        row.byseg = b.cells.map(function (c) {
          return c.segLabel + ': ' + (c.present ? (c.medianOnly ? fmt(c.central) + ' (median only)' : rangeStr(c.net) + ' net') : 'no band for this title');
        });
      } else { row.segment = '—'; row.range = 'No figure'; row.state = 'Insufficient'; row.match = 'No match'; row.byseg = []; }
      row.mentions = passedMentions(rep.salary).length;
      row.sources = (rep.sources || []).length;
      if (typeof window.XRayBenchRow === 'function') { var hooked = window.XRayBenchRow(role, b, row); if (hooked) row = hooked; }
      return row;
    }

    function containsBanned(text) { return BANNED.test(String(text || '')); }

    return {
      fmt: fmt, rangeStr: rangeStr, passedMentions: passedMentions, rejectedCount: rejectedCount, benchmark: benchmark,
      cell: cell, matchLine: matchLine, stateOf: stateOf, domainsOf: domainsOf, characterisation: characterisation,
      compareRow: compareRow, containsBanned: containsBanned, SEG_LABEL: SEG_LABEL, strengthWord: strengthWord
    };
  })();
  window.XRayModel = XM;
  /*MODEL-END*/

  /* ------------------------------------------------------------------ */
  /* data model pulled out of the tool's own result payload              */
  /* ------------------------------------------------------------------ */
  function model(r) {
    var sources = Array.isArray(r.sources) ? r.sources : [];
    var byId = {};
    var byUrl = {};
    sources.forEach(function (s) {
      if (s && s.id != null) byId[s.id] = s;
      if (s && s.url) byUrl[String(s.url).toLowerCase().replace(/\/$/, '')] = s;
    });
    var company = r.company || {};
    var salary = r.salary || {};
    var feedback = r.feedback || {};
    var pres = salary.presentation || {};
    var audit = salary.evidence_audit || {};
    var mentions = Array.isArray(pres.published_salary_mentions) ? pres.published_salary_mentions : [];
    var ledger = Array.isArray(audit.observed_public_signals) ? audit.observed_public_signals
      : (Array.isArray(salary.observed_public_signals) ? salary.observed_public_signals : []);
    var companyEvidence = (Array.isArray(company.evidence_ids) ? company.evidence_ids : [])
      .map(function (id) { return byId[id]; }).filter(Boolean);
    var dated = sources.filter(function (s) { return !!s.date; });
    var pageVerified = mentions.filter(function (m) { return m && m.current_source_page_verified; });
    return {
      sources: sources, byId: byId, byUrl: byUrl,
      company: company, salary: salary, feedback: feedback,
      pres: pres, audit: audit, mentions: mentions, ledger: ledger,
      companyEvidence: companyEvidence, dated: dated, pageVerified: pageVerified,
      benchmark: salary.winners_benchmark || {}
    };
  }

  /* ------------------------------------------------------------------ */
  /* 1. Evidence, benchmark and characterisation on the page             */
  /*    (three evidence states, words only; no percentages)               */
  /* ------------------------------------------------------------------ */
  /* The tool never opens company pages: a backend identity status of CONFIRMED is shown as 'matched in search excerpts'. */
  function idStateText(st) {
    var u = String(st || 'UNVERIFIED').toUpperCase();
    if (u === 'CONFIRMED' || u === 'LIKELY') return 'matched in search excerpts';
    if (u === 'AMBIGUOUS') return 'ambiguous';
    return 'not verified';
  }
  function noConfirm(t) { return String(t).replace(/\bconfirmed\b/gi, 'verified'); }

  function stateChip(word) {
    var slug = String(word || 'Insufficient').toLowerCase().replace(/\s+/g, '-');
    return el('span', 'xp-state xp-state-' + slug, word || 'Insufficient');
  }

  function chipsFor(items, label) {
    var box = el('div', 'xp-chips');
    if (label) box.appendChild(el('span', 'xp-prov', label));
    items.slice(0, 14).forEach(function (s) {
      if (!s) return;
      var a = el('a', 'xp-chip', 'S' + s.id);
      a.href = '#xp-src-' + s.id;
      a.title = (s.title || s.domain || '') + (s.date ? ' · ' + fmtDate(s.date) : ' · date not published');
      a.addEventListener('click', function (e) {
        e.preventDefault();
        var t = document.getElementById('xp-src-' + s.id);
        if (!t) return;
        t.scrollIntoView({ behavior: 'smooth', block: 'center' });
        t.classList.remove('xp-source-flash');
        void t.offsetWidth;
        t.classList.add('xp-source-flash');
        setTimeout(function () { t.classList.remove('xp-source-flash'); }, 1900);
      });
      box.appendChild(a);
    });
    if (items.length > 14) box.appendChild(el('span', 'xp-prov', '+' + (items.length - 14) + ' more'));
    return box;
  }

  /* Benchmark cell: label, number, segment, vintage, state, evidence sentence verbatim. */
  var OLDY = /\b(19\d\d|20[01]\d|202[0-4])\b/;
  function cellNode(b, c) {
    var box = el('div', 'xp-cell' + (c.headline ? ' xp-cell-head' : ''));
    var top = el('div', 'xp-cell-top');
    top.appendChild(el('span', 'xp-cell-label', b.label + ' · ' + c.segLabel + ' · monthly net, gross beside it'));
    top.appendChild(stateChip(c.state));
    box.appendChild(top);
    if (!c.present) { box.appendChild(el('div', 'xp-cell-none', c.note)); return box; }
    var fig = el('div', 'xp-cell-fig');
    var main = c.medianOnly ? XM.fmt(c.central) : XM.rangeStr(c.net);
    fig.appendChild(el('span', 'xp-fig', main + ' EGP'));
    fig.appendChild(el('span', 'xp-tag', 'ESTIMATED'));
    box.appendChild(fig);
    if (!c.medianOnly && c.net && c.net.central != null) box.appendChild(el('div', 'xp-cell-sub', 'Central ' + XM.fmt(c.net.central) + ' net'));
    if (c.gross) box.appendChild(el('div', 'xp-cell-sub', 'Gross ' + (c.medianOnly ? XM.fmt(c.gross.central) : XM.rangeStr(c.gross)) + ' EGP' + (!c.medianOnly && c.gross.central != null ? ' · central ' + XM.fmt(c.gross.central) : '')));
    box.appendChild(el('div', 'xp-cell-sub', 'Winners benchmark · ' + (/^adjusted/.test(c.shown || '') ? c.shown : 'updated ' + (c.shown || ''))));
    if (c.cellLabel && !OLDY.test(c.cellLabel)) box.appendChild(el('div', 'xp-cell-sub', 'Cell: ' + c.cellLabel));
    if (c.levelLine && !OLDY.test(c.levelLine)) box.appendChild(el('div', 'xp-cell-sub', c.levelLine));
    if (c.note && !OLDY.test(c.note)) box.appendChild(el('div', 'xp-cell-note', c.note));
    if (c.seg === 'sme_local') {
      box.appendChild(el('div', 'xp-cell-sub', c.countLine));
      if (c.sources.length === 1) {
        var a = el('a', 'xp-link', c.sources[0]);
        a.href = c.sources[0]; a.target = '_blank'; a.rel = 'noopener';
        box.appendChild(a);
      }
    }
    if (c.seg === 'sme_local' && c.detail.length) {
      var d = el('details', 'xp-detail');
      d.appendChild(el('summary', '', 'Detail'));
      c.detail.filter(function (t) { return !OLDY.test(t); }).forEach(function (t) { d.appendChild(el('div', 'xp-cell-sub', t)); });
      if (c.seg === 'sme_local' && c.sources.length > 1) c.sources.forEach(function (u) {
        var a2 = el('a', 'xp-link', u); a2.href = u; a2.target = '_blank'; a2.rel = 'noopener'; d.appendChild(a2);
      });
      box.appendChild(d);
    } else if (c.seg === 'sme_local' && c.sources.length > 1) {
      var d2 = el('details', 'xp-detail');
      d2.appendChild(el('summary', '', 'Sources'));
      c.sources.forEach(function (u) { var a3 = el('a', 'xp-link', u); a3.href = u; a3.target = '_blank'; a3.rel = 'noopener'; d2.appendChild(a3); });
      box.appendChild(d2);
    }
    return box;
  }


  /* ------------------------------------------------------------------ */
  /* Benchmark file reader: any title, any level, read from the file.     */
  /* Exact title -> shown. Not in the file -> nearest title or level,     */
  /* labelled as an approximate match. Nothing at all -> one plain line.  */
  /* ------------------------------------------------------------------ */
  STATE.xb = STATE.xb || {};
  STATE.xbAsk = STATE.xbAsk || {};
  function bxX() { return window.XRayBench && window.XRayBench.loaded() ? window.XRayBench : null; }
  function bxRoleOf(m) {
    return (STATE.roles && STATE.roles[0]) || (STATE.result && STATE.result.request && STATE.result.request.jobTitle) || '';
  }
  function bxMapper(args, ok, fail) {
    if (!(window.google && google.script && google.script.run)) return fail();
    google.script.run.withSuccessHandler(function (r) { ok(r && r.result ? r.result : r); }).withFailureHandler(fail).mapBenchmarkTitle(args);
  }
  function bxRerender() {
    if (!STATE.result) return;
    try {
      var rm = model(STATE.result);
      salaryTakeover(rm); renderComparison();
      /* the Source & Confidence card reads the same plan as the block, so it is rebuilt with it */
      var oc = document.getElementById('xp-evidence');
      if (oc && oc.parentNode) oc.parentNode.replaceChild(evidenceCard(rm), oc);
    } catch (e) { /* the page stays as it was */ }
  }
  function bxView(role) {
    var X = bxX();
    if (!X) return null;
    var key = X.norm(role);
    if (STATE.xb[key]) return STATE.xb[key];
    var v = X.resolveNow(role);
    /* A title that is not in the file never shows the local guess. It stays pending until the mapper answers; if the mapper
       fails or hits its time cap, no figure is shown at all. */
    if (v.state === 'approx') {
      var pend = { state: 'pending', requested: role, noData: false, pending: true, seg: {} };
      STATE.xb[key] = pend;
      if (!STATE.xbAsk[key]) {
        STATE.xbAsk[key] = 1;
        X.upgrade(role, bxMapper).then(function (nv) {
          STATE.xb[key] = nv && nv.by === 'ai' ? nv : X.unmapped(role);
          bxRerender();
        });
      }
      return pend;
    }
    STATE.xb[key] = v;
    return v;
  }
  function bxPick(b) {
    var sh = b && b.view && b.view.selection && b.view.selection.show;
    if (sh && sh.length === 1) return sh[0];
    var ch = STATE.result ? XM.characterisation(STATE.result.company || {})[0] : null;
    if (ch && ch.known) {
      if (/large|multinational|enterprise/i.test(ch.value)) return 'large_multi';
      if (/sme|small|medium|local/i.test(ch.value)) return 'sme_local';
    }
    return null;
  }
  function bxPlan(role, b) {
    var X = bxX();
    if (!X || !role) return { mode: 'old', view: null };
    var v = bxView(role), pick = bxPick(b);
    /* The new file wins whenever the title is in it. The old layer is used only for a title the file does not know. */
    if (v.state === 'pending') return { mode: 'pending', view: v, pick: pick };
    if (v.state === 'none') return b && b.available ? { mode: 'old', view: v, pick: pick } : { mode: 'nodata', view: v, pick: pick };
    return { mode: 'xb', view: v, pick: pick };
  }
  function bxRange(n) { return n ? XM.fmt(n.low) + ' – ' + XM.fmt(n.high) : ''; }
  function bxCap(w) { return w ? w.charAt(0).toUpperCase() + w.slice(1) : ''; }
  function bxSegs(v, pick) {
    var X = window.XRayBench, order = X.SEGS.map(function (x) { return x[0]; });
    if (pick) order = [pick].concat(order.filter(function (k) { return k !== pick; }));
    return order.filter(function (k) { return v.seg && v.seg[k]; });
  }
  function bxCell(v, k, headline) {
    var c = v.seg[k];
    var box = el('div', 'xp-cell');
    var top = el('div', 'xp-cell-top');
    top.appendChild(el('span', 'xp-cell-label', c.label));
    top.appendChild(el('span', 'xp-tag', bxCap(v.levelStatus)));
    box.appendChild(top);
    box.appendChild(el('div', 'xp-fig', bxRange(c.net) + ' EGP / month net'));
    if (c.net.mid != null) box.appendChild(el('div', 'xp-cell-sub', 'Central ' + XM.fmt(c.net.mid)));
    if (k === 'large_multi' && v.ref && v.ref.exception) box.appendChild(el('div', 'xp-cell-sub xp-exc', v.ref.exception));
    return box;
  }
  function bxLine(cls, text) { return el('div', cls || 'xp-cell-sub', text); }
  function bxInfo() {
    var X = bxX(), i = X && X.info();
    if (!i || (!i.insurance && !i.tax)) return null;
    var box = el('div', 'xp-info');
    box.appendChild(el('div', 'xp-cell-label', 'Insurance and tax · ' + i.year));
    var fv = X.fileInfo && X.fileInfo();
    if (fv && fv.version) box.appendChild(bxLine('', 'Benchmark file version ' + fv.version + (fv.generated ? ' · generated ' + fv.generated : '') + (fv.basisYear ? ' · figures computed on the ' + fv.basisYear + ' insurance basis' : '')));
    var fm = XM.fmt;
    if (i.insurance) {
      var s = i.insurance;
      box.appendChild(bxLine('', 'Employee insurance share: ' + X.pct(s.employee) + ' of the insured wage'));
      box.appendChild(bxLine('', 'Employer insurance share: ' + X.pct(s.employer) + ' of the insured wage'));
      if (s.cap != null) box.appendChild(bxLine('', 'Insured wage cap' + (s.capYear ? ' (' + s.capYear + ', used for the figures)' : '') + ': ' + fm(s.cap) + ' EGP / month' + (s.capInfo && s.capInfo.now && s.capInfo.now.status ? ' · ' + s.capInfo.now.status.charAt(0).toUpperCase() + s.capInfo.now.status.slice(1) : '')));
      if (s.capInfo && s.capInfo.now && s.capInfo.now.basis) box.appendChild(bxLine('', s.capInfo.now.basis + '.'));
      if (s.capInfo && s.capInfo.prev) box.appendChild(bxLine('', 'For comparison, the ' + s.capInfo.prev.year + ' cap was ' + fm(s.capInfo.prev.cap) + ' EGP / month.'));
      var d1 = el('details', 'xp-detail');
      d1.appendChild(el('summary', '', 'Breakdown by risk'));
      d1.appendChild(bxLine('', 'Employer: ' + s.employerParts.map(function (p) { return X.label(p[0]) + ' ' + X.pct(p[1]); }).join(' · ')));
      d1.appendChild(bxLine('', 'Employee: ' + s.employeeParts.map(function (p) { return X.label(p[0]) + ' ' + X.pct(p[1]); }).join(' · ')));
      box.appendChild(d1);
    }
    if (i.tax && i.tax.brackets.length) {
      var d2 = el('details', 'xp-detail');
      d2.appendChild(el('summary', '', 'Income tax brackets (annual taxable income, EGP)'));
      i.tax.brackets.forEach(function (b) {
        d2.appendChild(bxLine('', (b.to == null ? 'Above ' + fm(b.from) : fm(b.from) + ' – ' + fm(b.to)) + ' : ' + X.pct(b.rate)));
      });
      if (i.tax.exemption != null) d2.appendChild(bxLine('', 'Personal exemption: ' + fm(i.tax.exemption) + ' EGP / year'));
      if (i.tax.note) d2.appendChild(bxLine('', i.tax.note));
      box.appendChild(d2);
    }
    var links = el('div', 'xp-cell-sub');
    links.appendChild(document.createTextNode('Sources: '));
    var seen = {};
    ((i.insurance ? i.insurance.sources : []).concat(i.tax ? i.tax.sources : [])).forEach(function (u, n) {
      if (seen[u.url]) return; seen[u.url] = 1;
      if (n) links.appendChild(document.createTextNode(' · '));
      links.appendChild(linkNode(u.url, u.host));
    });
    if (i.retrieved) links.appendChild(document.createTextNode(' · retrieved ' + i.retrieved));
    box.appendChild(links);
    box.appendChild(bxLine('xp-cell-sub', 'Information only. It is not a cost-to-company figure.'));
    return box;
  }
  function bxMarketLine(v) {
    if (v.market) {
      if (v.market.present) {
        return 'Employer-stated postings: ' + bxRange(v.market) + ' net · ' + v.market.postings + (v.market.postings === 1 ? ' posting' : ' postings') + (v.market.date ? ' · ' + v.market.date : '');
      }
      return 'Employer-stated postings: ' + v.market.text;
    }
    if (v.levelMarket) {
      return 'Postings seen at this level: ' + bxRange(v.levelMarket) + ' net · ' + v.levelMarket.postings + (v.levelMarket.postings === 1 ? ' posting' : ' postings');
    }
    return '';
  }
  function bxRefLine(v) {
    if (!v.ref) return '';
    if (!v.ref.present) return 'Large-employer reference: ' + v.ref.text;
    return 'Large-employer reference: ' + bxRange(v.ref.net) + ' net' + (v.ref.net && v.ref.net.mid != null ? ' · central ' + XM.fmt(v.ref.net.mid) : '') + (v.ref.median ? ' (median only)' : '');
  }
  /* what sits beside the numbers: market reference, published reference, visibility discount */
  function bxBeside(wrap, v) {
    var ml = bxMarketLine(v);
    if (ml) wrap.appendChild(bxLine('xp-cell-sub', ml));
    var rl = bxRefLine(v);
    if (rl) {
      var rn = bxLine('xp-cell-sub', rl);
      wrap.appendChild(rn);
      if (v.ref && v.ref.exception) wrap.appendChild(bxLine('xp-cell-sub xp-exc', v.ref.exception));
    }
    if (v.discount && v.discount < 1) wrap.appendChild(bxLine('xp-notice', 'Visibility discount ' + v.discount + ' applied. The band shown is already reduced.'));
  }
  function bxExtras(wrap, v, b, keep) {
    var X = bxX();
    if (!X || !v || !keep) return wrap;
    var side = el('div', 'xp-bx-side');
    var ml = bxMarketLine(v);
    if (ml) side.appendChild(bxLine('xp-cell-sub', ml));
    if (v.discount && v.discount < 1) side.appendChild(bxLine('xp-notice', 'Visibility discount ' + v.discount + ' applied. The band shown is already reduced.'));
    if (side.children.length) wrap.appendChild(side);
    var info = bxInfo();
    if (info) wrap.appendChild(info);
    return wrap;
  }
  function bxNode(v, pick) {
    var X = window.XRayBench;
    var wrap = el('div', 'xp-bench xp-bx');
    var head = el('div', 'xp-cell-top');
    head.appendChild(el('span', 'xp-cell-label', 'Level ' + X.levelText(v)));
    if (v.state === 'approx') head.appendChild(el('span', 'xp-approx xp-rtl', X.APPROX));
    wrap.appendChild(head);
    if (v.state === 'exact') {
      wrap.appendChild(bxLine('xp-cell-sub', 'Title: ' + v.title + (v.family ? ' · ' + v.family : '')));
    } else {
      wrap.appendChild(bxLine('xp-cell-sub', 'Requested: ' + v.requested));
      if (v.title) wrap.appendChild(bxLine('xp-cell-sub', 'Nearest title in the file: ' + v.title));
      if (v.reason) { var rs = bxLine('xp-cell-sub', v.reason); rs.setAttribute('dir', 'auto'); wrap.appendChild(rs); }
    }
    if (!pick) wrap.appendChild(el('div', 'xp-cell-sub xp-rtl', X.NOT_CLASSIFIED));
    var segs = bxSegs(v, pick);
    segs.forEach(function (k, i) {
      if (pick && i > 0) return;
      wrap.appendChild(bxCell(v, k));
    });
    if (pick && segs.length > 1) {
      var od = el('details', 'xp-detail');
      od.appendChild(el('summary', '', 'Other segment (not selected for this employer)'));
      od.appendChild(bxCell(v, segs[1]));
      wrap.appendChild(od);
    }
    bxBeside(wrap, v);
    wrap.appendChild(el('div', 'xp-under', 'Estimated for the job title in a company segment. It is not what this employer pays.'));
    var info = bxInfo();
    if (info) wrap.appendChild(info);
    return wrap;
  }
  function bxPending(v) {
    var wrap = el('div', 'xp-bench xp-bx');
    wrap.appendChild(el('div', 'xp-cell-none', 'Matching "' + v.requested + '" to the benchmark. No figure is shown until the match is done.'));
    return wrap;
  }
  function bxNoData(v) {
    var wrap = el('div', 'xp-bench xp-bx');
    wrap.appendChild(el('div', 'xp-cell-none xp-rtl', window.XRayBench.NO_DATA));
    return wrap;
  }
  function bxSummary(v, pick) {
    var X = window.XRayBench, out = [];
    out.push('Level ' + X.levelText(v) + (v.state === 'approx' ? ' · ' + X.APPROX : ''));
    out.push(v.state === 'exact' ? 'Title: ' + v.title : 'Requested: ' + v.requested + (v.title ? ' · nearest title: ' + v.title : ''));
    if (!pick) out.push(X.NOT_CLASSIFIED);
    bxSegs(v, pick).forEach(function (k) { out.push(v.seg[k].label + ': ' + bxRange(v.seg[k].net) + ' EGP / month net'); });
    var ml = bxMarketLine(v); if (ml) out.push(ml);
    var rl = bxRefLine(v); if (rl) out.push(rl);
    if (v.ref && v.ref.exception) out.push(v.ref.exception);
    return out;
  }
  window.XRayBenchRow = function (role, b, row) {
    var plan = bxPlan(role, b), X = bxX();
    if (!X || plan.mode === 'old' || !plan.view) return null;
    if (plan.mode === 'nodata') { row.segment = '—'; row.range = X.NO_DATA; row.state = 'Insufficient'; row.match = X.NO_DATA; row.byseg = []; return row; }
    if (plan.mode === 'pending') { row.segment = '—'; row.range = 'Matching the title'; row.state = 'Pending'; row.match = 'Matching the title'; row.byseg = []; return row; }
    var v = plan.view, segs = bxSegs(v, plan.pick);
    row.segment = segs.map(function (k) { return v.seg[k].label; }).join('\n');
    row.range = segs.map(function (k) { return bxRange(v.seg[k].net) + ' net'; }).join('\n');
    row.state = bxCap(v.levelStatus);
    row.match = (v.title || ('Level ' + v.levelCode)) + (v.state === 'approx' ? '\n' + X.APPROX : '');
    row.byseg = segs.map(function (k) { return v.seg[k].label + ': ' + bxRange(v.seg[k].net) + ' net'; });
    return row;
  };
  function loadBench() {
    loadScript('/xray-bench.js').then(function () { return window.XRayBench.load(); })
      .then(function (ok) { if (ok) bxRerender(); }).catch(function () { /* the old view stays */ });
  }

  function benchmarkBlock(m) {
    var b = XM.benchmark(m.salary);
    var plan = bxPlan(bxRoleOf(m), b);
    if (plan.mode === 'xb') return bxNode(plan.view, plan.pick);
    if (plan.mode === 'pending') return bxPending(plan.view);
    if (plan.mode === 'nodata') return bxNoData(plan.view);
    var wrap = el('div', 'xp-bench');
    if (!b.available) { wrap.insertBefore(el('div', 'xp-cell-none', b.message), wrap.firstChild); return wrap; }
    if (b.notice) wrap.appendChild(el('div', 'xp-notice', b.notice));
    if (b.substitution) wrap.appendChild(el('div', 'xp-notice', b.substitution + '. Shown for reference; it is not this employer\'s pay.'));
    b.cells.forEach(function (c) { wrap.appendChild(cellNode(b, c)); });
    if (b.others && b.others.length) {
      var od = el('details', 'xp-detail');
      od.appendChild(el('summary', '', 'Other segment (not selected for this employer)'));
      b.others.forEach(function (c) { od.appendChild(cellNode(b, c)); });
      wrap.appendChild(od);
    }
    b.absent.forEach(function (a) {
      var n = el('div', 'xp-cell');
      var t = el('div', 'xp-cell-top');
      t.appendChild(el('span', 'xp-cell-label', b.label + ' · ' + a.segLabel));
      t.appendChild(stateChip('Insufficient'));
      n.appendChild(t); n.appendChild(el('div', 'xp-cell-none', a.text));
      wrap.appendChild(n);
    });
    var disclosed = m.salary.confirmed_company_salary && m.salary.confirmed_company_salary.available;
    wrap.appendChild(el('div', 'xp-under', disclosed
      ? 'Estimated for the title, not this employer\'s pay.'
      : b.under));
    if (b.disagreement) wrap.appendChild(el('div', 'xp-notice xp-warn', b.disagreement));
    wrap.appendChild(el('div', 'xp-match', XM.matchLine(b.match)));
    return bxExtras(wrap, plan.view, b, true);
  }

  /* ------------------------------------------------------------------ */
  /* Tabs under the benchmark: Benchmark | Outlook 2027 | Market sources   */
  /* The benchmark tab is the block above, unchanged. The other two read   */
  /* xray-market.js (generated by tools/build_market.js). No figure in the */
  /* benchmark is touched; outlook figures are a labelled scenario.        */
  /* ------------------------------------------------------------------ */
  function MK() { return window.XRayMarket || null; }
  function bandText(bd) {
    if (!bd) return '—';
    return bd.floor === bd.ceiling ? XM.fmt(bd.central) + ' (median only)' : XM.rangeStr(bd);
  }
  function relation(lo, hi, a, b) {
    if (lo == null || hi == null || a == null || b == null) return '';
    if (lo >= a && hi <= b) return 'inside';
    if (lo > b) return 'above';
    if (hi < a) return 'below';
    return 'overlaps';
  }
  function linkNode(url, text) {
    var a = el('a', 'xp-link', text || url);
    a.href = url; a.target = '_blank'; a.rel = 'noopener';
    return a;
  }
  function multText(v) { var t = String(v); if (/\.\d$/.test(t)) t += '0'; return '×' + t; }

  function outlookPanel(mk, b, title) {
    var p = el('div', 'xp-tabbody');
    var data = mk.outlook && mk.outlook[title];
    if (!data) { p.appendChild(el('div', 'xp-cell-none', 'No outlook is available for this title.')); return p; }
    p.appendChild(el('div', 'xp-notice', mk.notes.outlook));
    var chosen = b.cells, others = b.others || [];
    var table = el('table', 'xp-compare-t xp-outlook-t');
    var thead = el('thead'), htr = el('tr');
    ['Segment', 'Benchmark now (net)', 'Outlook 2027 (net)', 'Outlook 2027 (gross)'].forEach(function (h) { htr.appendChild(el('th', '', h)); });
    thead.appendChild(htr); table.appendChild(thead);
    var tb = el('tbody'), rows = 0;
    chosen.concat(others).forEach(function (c) {
      var o = data[c.seg];
      if (!c.present || !o) return;
      var tr = el('tr');
      tr.appendChild(el('td', 'xp-compare-role', c.segLabel + (others.indexOf(c) >= 0 ? ' (not selected for this employer)' : '')));
      tr.appendChild(el('td', 'num', bandText(c.net)));
      tr.appendChild(el('td', 'num', bandText(o.net)));
      tr.appendChild(el('td', 'num', bandText(o.gross)));
      tb.appendChild(tr); rows++;
    });
    if (!rows) { p.appendChild(el('div', 'xp-cell-none', 'No outlook is available for this title in the selected segment.')); return p; }
    table.appendChild(tb); p.appendChild(table);
    p.appendChild(el('div', 'xp-cell-sub', 'EGP per month. Outlook is the level after 2027 pay reviews, modelled from published pay-movement figures.'));

    var hw = el('details', 'xp-how');
    hw.appendChild(el('summary', '', 'How this outlook was built'));
    hw.appendChild(el('div', 'xp-cell-ev', 'Large and multinational: ' + mk.factors.map(function (f) { return multText(f.mult); }).join(' ') + ' = ' + multText(mk.chainMultiplier.to2027.toFixed(3)) + '. SME and local: December 2026 ads ' + multText(mk.factors[2].mult) + '.'));
    mk.factors.forEach(function (f) {
      if (OLDY.test([f.label, f.fact, f.source, f.note].join(' '))) return;
      var line = el('div', 'xp-cell-ev');
      line.appendChild(document.createTextNode(multText(f.mult) + ' · ' + f.label + '. ' + f.fact + ' Source: ' + f.source + '. ' + f.note + ' '));
      if (f.url) line.appendChild(linkNode(f.url, 'Open source'));
      hw.appendChild(line);
    });
    var lv = data.large_multi && data.large_multi.level2026;
    if (lv) hw.appendChild(el('div', 'xp-cell-ev', 'For comparison, the Large figure at the end of 2026 on the first two factors only: ' + bandText(lv.net) + ' net.'));
    hw.appendChild(el('div', 'xp-cell-ev', 'Net is computed from gross with the published table, the same one the benchmark uses. Figures are rounded to whole EGP.'));
    if (!OLDY.test(mk.notes.sme)) hw.appendChild(el('div', 'xp-cell-ev', mk.notes.sme));
    p.appendChild(hw);
    return p;
  }

  function sourcesPanel(mk, b, title) {
    var p = el('div', 'xp-tabbody');
    p.appendChild(el('div', 'xp-notice', 'Other published sources for this title, shown beside the benchmark. They are cross-checks. None of them is used in any band.'));
    var list = (mk.sources && mk.sources[title]) || [];
    var cells = b.cells.concat(b.others || []).filter(function (c) { return c.present && c.gross; });
    if (!list.length) p.appendChild(el('div', 'xp-cell-none', 'No other published source was found for this title (checked 20 Dec 2026).'));
    list.forEach(function (s) {
      var box = el('div', 'xp-src');
      var top = el('div', 'xp-src-top');
      top.appendChild(el('span', 'xp-src-name', s.name));
      var g = s.gross;
      top.appendChild(el('span', 'xp-src-fig', (g.low === g.high ? XM.fmt(g.low) + ' (average)' : XM.fmt(g.low) + ' – ' + XM.fmt(g.high)) + ' EGP'));
      box.appendChild(top);
      box.appendChild(el('div', 'xp-cell-sub', s.kind + ' · title used: ' + s.matched));
      box.appendChild(el('div', 'xp-cell-sub', s.basis + (s.sample ? ' ' + s.sample + '.' : '')));
      box.appendChild(el('div', 'xp-cell-sub', s.asOf));
      var rel = cells.map(function (c) {
        var w = relation(c.gross.floor, c.gross.ceiling, g.low, g.high);
        return w ? (c.seg === 'sme_local' ? 'SME band ' : 'Large band ') + w : '';
      }).filter(Boolean);
      if (rel.length) box.appendChild(el('div', 'xp-cell-sub', 'Benchmark gross against this source: ' + rel.join(' · ')));
      if (s.caution) box.appendChild(el('div', 'xp-cell-note', s.caution));
      box.appendChild(el('div', 'xp-cell-sub', s.use));
      if (s.url) box.appendChild(linkNode(s.url, 'Open source'));
      p.appendChild(box);
    });
    p.appendChild(el('div', 'xp-cell-sub', mk.notes.paylab));

    p.appendChild(el('div', 'xp-cell-label', 'Pay movement sources'));
    mk.factors.forEach(function (f) {
      var box = el('div', 'xp-src');
      var top = el('div', 'xp-src-top');
      top.appendChild(el('span', 'xp-src-name', f.label));
      top.appendChild(el('span', 'xp-src-fig', multText(f.mult)));
      box.appendChild(top);
      box.appendChild(el('div', 'xp-cell-sub', f.fact));
      box.appendChild(el('div', 'xp-cell-sub', 'Source: ' + f.source));
      box.appendChild(el('div', 'xp-cell-note', f.note));
      if (f.url) box.appendChild(linkNode(f.url, 'Open source'));
      p.appendChild(box);
    });
    p.appendChild(el('div', 'xp-cell-sub', 'Job-level figures from licensed salary surveys are not openly published.'));
    return p;
  }

  function withTabs(m, benchNode) {
    var mk = MK(), b = XM.benchmark(m.salary);
    if (!mk || !b.available || !b.match || !b.match.matched_title) return benchNode;
    var title = b.match.matched_title;
    var defs = [
      ['bench', 'Benchmark', benchNode],
      ['outlook', 'Outlook 2027', outlookPanel(mk, b, title)],
      ['sources', 'Market sources', sourcesPanel(mk, b, title)]
    ];
    var wrap = el('div', 'xp-tabs');
    var bar = el('div', 'xp-tabbar');
    bar.setAttribute('role', 'tablist');
    var btns = {}, panels = {};
    function pick(key, focus) {
      STATE.tab = key;
      defs.forEach(function (d) {
        var on = d[0] === key;
        btns[d[0]].setAttribute('aria-selected', on ? 'true' : 'false');
        btns[d[0]].tabIndex = on ? 0 : -1;
        if (on) panels[d[0]].removeAttribute('hidden'); else panels[d[0]].setAttribute('hidden', '');
      });
      if (focus) btns[key].focus();
    }
    defs.forEach(function (d, i) {
      var btn = el('button', 'xp-tabbtn', d[1]);
      btn.type = 'button';
      btn.id = 'xp-tab-' + d[0];
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-controls', 'xp-panel-' + d[0]);
      btn.addEventListener('click', function () { pick(d[0]); });
      btn.addEventListener('keydown', function (e) {
        var k = e.key, j = k === 'ArrowRight' ? i + 1 : (k === 'ArrowLeft' ? i - 1 : null);
        if (j === null) return;
        e.preventDefault();
        pick(defs[(j + defs.length) % defs.length][0], true);
      });
      bar.appendChild(btn); btns[d[0]] = btn;
      var panel = el('div', 'xp-tabpanel');
      panel.id = 'xp-panel-' + d[0];
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', 'xp-tab-' + d[0]);
      panel.appendChild(d[2]);
      panels[d[0]] = panel;
    });
    wrap.appendChild(bar);
    defs.forEach(function (d) { wrap.appendChild(panels[d[0]]); });
    pick(panels[STATE.tab] ? STATE.tab : 'bench');
    return wrap;
  }

  function loadMarket() {
    if (window.XRayMarket || document.getElementById('xp-market-js')) return;
    var sc = document.createElement('script');
    sc.id = 'xp-market-js'; sc.async = true; sc.src = '/xray-market.js';
    (document.head || document.documentElement).appendChild(sc);
  }

  function disclosedBlock(m) {
    var c = m.salary.confirmed_company_salary;
    if (!c || !c.available) return null;
    var box = el('div', 'xp-disclosed');
    box.appendChild(el('div', 'xp-cell-label', 'Company-disclosed salary'));
    box.appendChild(el('div', 'xp-fig', XM.fmt(c.min) + (c.max != null && c.max !== c.min ? ' – ' + XM.fmt(c.max) : '') + ' EGP / month'));
    var src = (c.evidence_ids || []).map(function (id) { return m.byId[id]; }).filter(Boolean);
    src.forEach(function (s) {
      box.appendChild(el('div', 'xp-cell-sub', 'Source: ' + (s.domain || s.url) + (s.date ? ' · ' + fmtDate(s.date) : ' · date not published')));
    });
    box.appendChild(stateChip(src.length >= 2 ? 'Estimated' : (src.length === 1 ? 'Single source' : 'Insufficient')));
    return box;
  }

  function mentionsBlock(m) {
    var list = XM.passedMentions(m.salary);
    var wrap = el('div', 'xp-mentions');
    var top = el('div', 'xp-cell-top');
    top.appendChild(el('span', 'xp-cell-label', 'Collected public figures'));
    top.appendChild(stateChip(XM.stateOf('mentions', { count: list.length })));
    wrap.appendChild(top);
    if (!list.length) {
      wrap.appendChild(el('div', 'xp-cell-none', 'Evidence is insufficient'));
    } else {
      var strength = list.length >= 5 ? 'Moderate' : 'Weak';
      list.forEach(function (x) {
        var line = XM.fmt(x.monthly_min) + (x.monthly_max !== x.monthly_min ? ' – ' + XM.fmt(x.monthly_max) : '') + ' EGP / month';
        var row = el('div', 'xp-mention');
        row.appendChild(el('span', 'xp-fig-s', line));
        row.appendChild(el('span', 'xp-cell-sub', ' · ' + String(x.pay_basis || 'basis not stated').replace(/_/g, ' ').toLowerCase() +
          ' · ' + (x.source_title ? x.source_title.slice(0, 60) : '') +
          (x.publication_date ? ' · ' + fmtDate(x.publication_date) : ' · date not published') +
          (x.conversion ? ' · ' + x.conversion : '')));
        row.appendChild(el('span', 'xp-tag', 'Match: ' + strength + ' (' + list.length + (list.length === 1 ? ' signal' : ' signals') + ')'));
        wrap.appendChild(row);
      });
    }
    var rej = XM.rejectedCount(m.salary);
    if (rej > 0) wrap.appendChild(el('div', 'xp-cell-sub', rej + (rej === 1 ? ' figure was' : ' figures were') + ' extracted and rejected; none is shown.'));
    return wrap;
  }

  /* Hide a legacy node and empty its text so nothing from the old layout is left in the page. */
  function blank(node) {
    if (!node) return;
    node.style.display = 'none';
    node.setAttribute('data-xp-legacy', '1');
    var w = document.createTreeWalker(node, 4, null, false), t;
    while ((t = w.nextNode())) t.nodeValue = '';
  }

  function salaryTakeover(m) {
    var status = document.getElementById('salaryStatus');
    var article = status && status.closest('article');
    if (!article) return;
    var kids = Array.prototype.slice.call(article.children);
    kids.forEach(function (k) {
      if (k.className && String(k.className).indexOf('card-title') >= 0) return;
      if (k.getAttribute && k.getAttribute('data-xp-new')) return;
      blank(k);
    });
    var old = article.querySelector('[data-xp-new]');
    if (old) old.parentNode.removeChild(old);
    var box = el('div', 'xp-salary');
    box.setAttribute('data-xp-new', '1');
    var rl = (STATE.roles && STATE.roles[0]) || (XM.benchmark(m.salary).match && XM.benchmark(m.salary).match.requested_title) || '';
    if (rl) box.appendChild(el('div', 'xp-roleline', 'Role: ' + rl + (STATE.roles && STATE.roles.length > 1 ? ' (primary role)' : '')));
    box.appendChild(withTabs(m, benchmarkBlock(m)));
    var d = disclosedBlock(m);
    if (d) box.appendChild(d);
    box.appendChild(mentionsBlock(m));
    article.appendChild(box);
    var bm = XM.benchmark(m.salary);
    if (status) status.textContent = bm.available && bm.cells.length ? bm.cells.map(function (c) { return c.state; }).join(' / ') : 'Insufficient';
  }

  function companyTakeover(m) {
    var name = document.getElementById('companyName');
    var article = name && name.closest('article');
    if (!article) return;
    Array.prototype.forEach.call(article.querySelectorAll('.company-info, .confidence'), blank);
    var old = article.querySelector('[data-xp-new]');
    if (old) old.parentNode.removeChild(old);
    var box = el('div', 'xp-char');
    box.setAttribute('data-xp-new', '1');
    var idState = XM.stateOf('identity', { status: m.company.identity_status, sources: m.companyEvidence });
    var head = el('div', 'xp-cell-top');
    head.appendChild(el('span', 'xp-cell-label', 'Identity · ' + idStateText(m.company.identity_status)));
    head.appendChild(stateChip(idState));
    box.appendChild(head);
    var chs = XM.characterisation(m.company).filter(function (a) { return a.known; });
    var grid = el('div', 'xp-char-grid');
    if (!chs.length) box.appendChild(el('div', 'xp-cell-sub xp-rtl', 'الشركة غير مصنفة'));
    chs.forEach(function (a) {
      var c = el('div', 'xp-char-item');
      var t = el('div', 'xp-cell-top');
      t.appendChild(el('span', 'xp-cell-label', a.label));
      t.appendChild(el('span', 'xp-tag', a.status));
      c.appendChild(t);
      c.appendChild(el('div', 'xp-fig-s', a.value));
      c.appendChild(el('div', 'xp-cell-sub', a.evidence + (a.date ? ' · ' + String(a.date).slice(0, 10) : '')));
      grid.appendChild(c);
    });
    box.appendChild(grid);
    var web = m.company.official_website;
    if (web) {
      var w = el('div', 'xp-cell-sub', 'Website: ');
      var a = el('a', 'xp-link', web); a.href = web; a.target = '_blank'; a.rel = 'noopener'; w.appendChild(a);
      box.appendChild(w);
    }
    article.appendChild(box);
    var st = document.getElementById('companyStatus');
    if (st) st.textContent = idState;
  }

  function feedbackTakeover(m) {
    var block = document.getElementById('feedbackConfidenceBlock');
    var card = document.getElementById('feedbackCard') || (block && block.closest('article'));
    if (block) blank(block);
    ['feedbackConfidence', 'feedbackConfidenceBar'].forEach(function (id) { blank(document.getElementById(id)); });
    if (!card) return;
    var old = card.querySelector('[data-xp-new]');
    if (old) old.parentNode.removeChild(old);
    var ind = XM.domainsOf((m.feedback.positive_themes || []).concat(m.feedback.negative_themes || []).map(function (t) {
      return (t.evidence_ids || []).map(function (id) { return m.byId[id]; }).filter(Boolean);
    }).reduce(function (a, b) { return a.concat(b); }, [])).length;
    var st = XM.stateOf('feedback', { status: m.feedback.status, independent: ind });
    var p = el('div', 'xp-prov');
    p.setAttribute('data-xp-new', '1');
    p.appendChild(el('b', '', 'Evidence state: '));
    p.appendChild(stateChip(st));
    if (st === 'Insufficient') p.appendChild(document.createTextNode(' ' + ((Array.isArray(m.feedback.limitations) && m.feedback.limitations[0]) ||
      'No public employee-review evidence was found.')));
    card.appendChild(p);
    var fs = document.getElementById('feedbackSignal');
    if (fs && /\d\s*%/.test(fs.textContent)) fs.textContent = fs.textContent.replace(/\d+\s*%/g, '').trim();
    return st;
  }

  function evidenceCard(m) {
    var card = el('article', 'card full xp-ev');
    card.id = 'xp-evidence';
    var head = el('div', 'xp-ev-head');
    head.appendChild(el('div', 'xp-ev-title', 'Source & Confidence'));
    head.appendChild(el('span', 'badge na', 'Evidence states'));
    card.appendChild(head);

    var sum = el('div', 'xp-ev-sum');
    sum.appendChild(el('span', 'xp-pill warn', String(m.salary.source_verification || 'UNVERIFIED').replace(/_/g, ' ')));
    sum.appendChild(el('span', 'xp-pill', m.sources.length + (m.sources.length === 1 ? ' source' : ' sources')));
    sum.appendChild(el('span', 'xp-pill' + (m.dated.length ? '' : ' warn'), m.dated.length + ' with a publication date'));
    sum.appendChild(el('span', 'xp-pill warn', m.pageVerified.length + ' source pages opened'));
    card.appendChild(sum);

    var rows = el('div', 'xp-rows');
    function row(name, word, text, chips) {
      var r = el('div', 'xp-row');
      var top = el('div', 'xp-row-top');
      top.appendChild(el('div', 'xp-row-name', name));
      top.appendChild(stateChip(word));
      r.appendChild(top);
      r.appendChild(el('div', 'xp-row-text', text));
      if (chips && chips.length) r.appendChild(chipsFor(chips));
      rows.appendChild(r);
    }
    var idWord = XM.stateOf('identity', { status: m.company.identity_status, sources: m.companyEvidence });
    row('Company identity', idWord, 'Identity: ' + idStateText(m.company.identity_status) + '. ' + noConfirm(m.company.notes || 'Identity was not verified against a company-owned source.'), m.companyEvidence);
    var chs = XM.characterisation(m.company).filter(function (a) { return a.known; });
    var known = chs.length;
    row('Company characterisation', known ? (known >= 2 ? 'Estimated' : 'Single source') : 'Insufficient',
      known ? chs.map(function (a) { return a.label + ': ' + a.value + ' (' + a.status + ')'; }).join(' · ') : 'الشركة غير مصنفة');
    var b = XM.benchmark(m.salary);
    var bplan = bxPlan(bxRoleOf(m), b), bX = bxX(), fi = bX && bX.fileInfo && bX.fileInfo();
    if (bplan.mode === 'xb') {
      var bv = bplan.view;
      bxSegs(bv, bplan.pick).forEach(function (k) {
        row('Benchmark · ' + bv.seg[k].label, bxCap(bv.levelStatus),
          'Winners benchmark, level ' + bX.levelText(bv) + (bv.state === 'approx' ? ', nearest match' : '') +
          (fi && fi.version ? ' · file version ' + fi.version : '') + '.');
      });
    } else if (bplan.mode === 'pending') row('Benchmark', 'Pending', 'Matching the title to the benchmark. No figure is shown until the match is done.');
    else if (bplan.mode === 'nodata') row('Benchmark', 'Insufficient', bX.NO_DATA);
    else if (b.available) b.cells.forEach(function (c) {
      row('Benchmark · ' + c.segLabel, c.present ? c.state : 'Insufficient',
        c.present ? ('Compiled benchmark data, ' + (/^adjusted/.test(c.shown || '') ? c.shown : 'updated ' + (c.shown || '')) + '.') : c.note);
    }); else row('Benchmark', 'Insufficient', b.message);
    var men = XM.passedMentions(m.salary);
    row('Collected public figures', XM.stateOf('mentions', { count: men.length }),
      men.length ? men.length + ' figure' + (men.length === 1 ? '' : 's') + ' passed the filters.' : 'Evidence is insufficient.');
    var fbState = (document.querySelector('#feedbackCard [data-xp-new] .xp-state') || {}).textContent || 'Insufficient';
    row('Employee feedback', fbState, 'Reviews are counted only when they are real review excerpts from independent pages.');
    card.appendChild(rows);
    return card;
  }

  function datesInSources(m) {
    var list = document.getElementById('sourcesList');
    if (!list) return;
    var nodes = list.querySelectorAll('.source');
    for (var i = 0; i < nodes.length; i++) {
      var s = m.sources[i];
      if (!s) continue;
      var node = nodes[i];
      node.id = 'xp-src-' + s.id;
      if (node.querySelector('.xp-src-date')) continue;
      var meta = node.querySelector('.source-meta');
      var d = el('div', 'xp-src-date' + (s.date ? '' : ' missing'),
        s.date ? 'Published ' + fmtDate(s.date) : 'Publication date not available');
      if (meta && meta.parentNode) meta.parentNode.insertBefore(d, meta.nextSibling);
      else node.appendChild(d);
    }
  }

  /* ------------------------------------------------------------------ */
  /* 3. toolbar                                                          */
  /* ------------------------------------------------------------------ */
  function toolbar() {
    if (document.getElementById('xp-toolbar')) return;
    var grid = document.querySelector('#results .grid');
    if (!grid) return;
    var bar = el('div', 'xp-toolbar');
    bar.id = 'xp-toolbar';

    var pdf = el('button', 'xp-btn', 'Export PDF');
    pdf.type = 'button';
    pdf.addEventListener('click', function () { exportPdf(pdf); });

    var copy = el('button', 'xp-btn ghost', 'Copy summary');
    copy.type = 'button';
    copy.addEventListener('click', function () { copySummary(); });

    var print = el('button', 'xp-btn ghost', 'Print');
    print.type = 'button';
    print.addEventListener('click', function () { window.print(); });

    bar.appendChild(pdf);
    bar.appendChild(copy);
    bar.appendChild(print);
    grid.parentNode.insertBefore(bar, grid);
  }

  /* ------------------------------------------------------------------ */
  /* 4. export                                                           */
  /* ------------------------------------------------------------------ */
  function exportPdf(btn) {
    if (!STATE.result) { toast('Run a report first.', true); return; }
    if (pendingCount() > 0) toast(pendingCount() + ' role(s) still running; the PDF will include the finished ones only.');
    if (btn) { btn.disabled = true; btn.textContent = 'Building PDF…'; }
    loadScript('/vendor/html-to-image.js')
      .then(function () { return loadScript('/vendor/jspdf.umd.min.js'); })
      .then(function () { return loadScript('/xray-pdf.js'); })
      .then(function () { return window.XRayPdf.generate(STATE.result, pdfOpts()); })
      .then(function (name) { toast('PDF ready: ' + name); })
      .catch(function (e) {
        console.error('[xray-pro] pdf', e);
        toast('PDF export failed: ' + (e && e.message ? e.message : 'an error occurred'), true);
      })
      .then(function () {
        if (btn) { btn.disabled = false; btn.textContent = 'Export PDF'; }
      });
  }

  function summaryText() {
    var r = STATE.result, m = model(r);
    var q = r.request || {};
    var L = [];
    L.push('Company X-Ray — ' + (m.company.canonical_name || q.company || ''));
    L.push('Role: ' + (q.jobTitle || '—') + ' · ' + [q.city, q.country].filter(Boolean).join(', '));
    XM.characterisation(m.company).filter(function (a) { return a.known; }).forEach(function (a) {
      L.push(a.label + ': ' + a.value + ' (' + a.status + ') · ' + a.evidence);
    });
    var b = XM.benchmark(m.salary);
    var plan = bxPlan(bxRoleOf(m), b);
    if (plan.mode === 'xb') {
      bxSummary(plan.view, plan.pick).forEach(function (t) { L.push(t); });
    } else if (plan.mode === 'nodata') {
      L.push(plan.view.text);
    } else if (b.available) {
      b.cells.forEach(function (c) {
        L.push(b.label + ' · ' + c.segLabel + ': ' + (c.present ? (c.medianOnly ? XM.fmt(c.central) + ' (median only)' : XM.rangeStr(c.net) + ' net') + ' EGP / month · ' + (c.shown || '') + ' · ' + c.state : c.note));
      });
      if (b.notice) L.push(b.notice);
      L.push(b.under);
      L.push(XM.matchLine(b.match));
    } else L.push(b.message);
    var men = XM.passedMentions(m.salary);
    if (men.length) L.push('Public figures: ' + men.map(function (x) {
      return XM.fmt(x.monthly_min) + ' – ' + XM.fmt(x.monthly_max) + (x.publication_date ? ' (' + fmtDate(x.publication_date) + ')' : '');
    }).join(' · '));
    L.push('Employee feedback: ' + String(m.feedback.status || 'INSUFFICIENT').replace(/_/g, ' ').toLowerCase());
    L.push('Evidence: ' + m.sources.length + ' sources · ' + m.dated.length + ' dated · search excerpts only');
    L.push('Generated ' + todayISO() + ' · Winners Business Consultation & Training Services');
    return L.join('\n');
  }

  function copySummary() {
    var text = summaryText();
    var done = function () { toast('Summary copied.'); };
    var fail = function () {
      var ta = el('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { toast('Could not copy.', true); }
      document.body.removeChild(ta);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(fail);
    } else fail();
  }

  /* ------------------------------------------------------------------ */
  /* 4b. multiple target roles                                           */
  /* ------------------------------------------------------------------ */
  var MAX_ROLES = 2;

  function extraRoles() { return STATE.chips.slice(); }

  function roleList() {
    var list = [];
    var primary = readField('jobTitle');
    if (primary) list.push(primary);
    extraRoles().forEach(function (r) { if (r && list.indexOf(r) < 0) list.push(r); });
    return list.slice(0, MAX_ROLES);
  }

  function paintRoles() {
    var box = document.getElementById('xp-role-chips');
    if (!box) return;
    box.innerHTML = '';
    var primary = readField('jobTitle');
    if (primary) {
      var p = el('span', 'xp-role primary');
      p.appendChild(el('span', '', primary));
      p.appendChild(el('span', 'xp-role-tag', 'primary'));
      box.appendChild(p);
    }
    STATE.chips.forEach(function (r, i) {
      var c = el('span', 'xp-role');
      c.setAttribute('data-role', r);
      c.appendChild(el('span', '', r));
      var x = el('button', 'xp-role-x', '\u00d7');
      x.type = 'button';
      x.title = 'Remove ' + r;
      x.addEventListener('click', function () {
        STATE.chips.splice(i, 1);
        paintRoles();
      });
      c.appendChild(x);
      box.appendChild(c);
    });
    var input = document.getElementById('xp-role-input');
    var btn = document.getElementById('xp-role-add');
    var full = STATE.chips.length >= MAX_ROLES - 1;
    if (input) { input.disabled = full; input.placeholder = full ? 'Up to ' + MAX_ROLES + ' roles' : 'Add another role to compare'; }
    if (btn) btn.disabled = full;
  }

  function addRole() {
    var input = document.getElementById('xp-role-input');
    if (!input) return;
    var v = String(input.value || '').trim();
    if (!v) return;
    if (roleList().length >= MAX_ROLES) { toast('Up to ' + MAX_ROLES + ' roles.', true); return; }
    if (roleList().indexOf(v) >= 0) { input.value = ''; return; }
    if (!readField('jobTitle')) {
      /* first role goes into the tool's own field so its normal run uses it */
      var f = document.getElementById('jobTitle');
      f.value = v;
      f.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (STATE.chips.length < MAX_ROLES - 1) {
      STATE.chips.push(v);
    }
    input.value = '';
    paintRoles();
  }

  function rolesUI() {
    if (document.getElementById('xp-roles')) return;
    var field = document.getElementById('jobTitle');
    if (!field) return;
    var wrap = field.closest('.field') || field.parentNode;
    var box = el('div', 'xp-roles');
    box.id = 'xp-roles';
    var head = el('div', 'xp-roles-head');
    head.appendChild(el('span', 'xp-roles-title', 'Compare more than one role'));
    head.appendChild(el('span', 'xp-roles-hint',
      'The first role runs now. Extra roles run in the background as one job (about a minute each) and are added to a comparison table.'));
    box.appendChild(head);
    var chips = el('div', 'xp-chips');
    chips.id = 'xp-role-chips';
    box.appendChild(chips);
    var add = el('div', 'xp-role-add');
    var input = el('input');
    input.id = 'xp-role-input';
    input.type = 'text';
    input.placeholder = 'Add another role to compare';
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); addRole(); }
    });
    var btn = el('button', 'xp-btn ghost', 'Add role');
    btn.type = 'button';
    btn.id = 'xp-role-add';
    btn.addEventListener('click', addRole);
    add.appendChild(input);
    add.appendChild(btn);
    box.appendChild(add);
    wrap.parentNode.insertBefore(box, wrap.nextSibling);
    paintRoles();
  }

  /* ------------------------------------------------------------------ */
  /* 4c. extra roles: job path, status rows, retry                       */
  /* ------------------------------------------------------------------ */
  var POLL_MS = 4000, POLL_CEIL_MS = 12 * 60 * 1000;

  function requestFor(role) {
    return {
      company: readField('company'), sector: readField('sector'),
      country: readField('country'), city: readField('city'),
      experienceLevel: readField('experienceLevel'), depth: readField('depth'),
      jobTitle: role
    };
  }

  /* one call to the backend; always resolves {ok, data, error}; never throws */
  function gsCall(fn, arg) {
    return new Promise(function (resolve) {
      var run = window.google && window.google.script && window.google.script.run;
      if (!run || typeof run.withSuccessHandler !== 'function') {
        return resolve({ ok: false, error: { code: 'NO_CLIENT', message: 'Connection to the research service is unavailable.' } });
      }
      try {
        run.withSuccessHandler(function (res) { resolve({ ok: true, data: normalize(res) }); })
          .withFailureHandler(function (e) {
            resolve({ ok: false, error: { code: (e && e.code) || 'CALL_FAILED', message: String(e && e.message || e || 'Request failed') } });
          })[fn](arg);
      } catch (e) {
        resolve({ ok: false, error: { code: 'UNSUPPORTED', message: String(e && e.message || e) } });
      }
    });
  }

  /* spec 3: accept bare or {ok,result} envelopes; never unwrap a status payload's own `result` */
  function normalize(res) {
    if (!res || typeof res !== 'object') return res;
    var isStatus = ['jobId', 'status', 'done', 'total', 'queuePosition'].some(function (k) { return k in res; });
    if (!isStatus && res.ok === true && res.result && typeof res.result === 'object') return res.result;
    return res;
  }

  function errOf(d) {
    var e = d && (d.error || d.message);
    if (e && typeof e === 'object') return { code: e.code || 'ERROR', message: e.message || 'Research failed.' };
    return { code: (d && d.errorCode) || 'ERROR', message: e ? String(e) : 'Research failed.' };
  }
  function isRouting(d) { return !!d && (d.errorCode === 'USE_JOB_API' || (d.error && d.error.code === 'USE_JOB_API') || d.useJobApi === true); }

  /* ---- status card ---- */
  function statusEl() { return document.getElementById('xp-status'); }
  function removeStatus() {
    var n = statusEl();
    if (n && n.parentNode) n.parentNode.removeChild(n);
  }
  function setRow(role, patch) {
    var r = STATE.rows[role] || (STATE.rows[role] = { state: 'waiting' });
    Object.keys(patch).forEach(function (k) { r[k] = patch[k]; });
    paintStatus();
  }
  function paintStatus() {
    var grid = document.querySelector('#results .grid');
    var roles = STATE.extra;
    if (!grid || !roles.length) return;
    var card = statusEl();
    if (!card) {
      card = el('article', 'card full xp-status');
      card.id = 'xp-status';
      grid.insertBefore(card, grid.children[1] || null);
    }
    card.innerHTML = '';
    var head = el('div', 'xp-ev-head');
    head.appendChild(el('div', 'xp-ev-title', 'Additional roles'));
    var doneN = roles.filter(function (r) { return STATE.rows[r] && STATE.rows[r].state === 'done'; }).length;
    head.appendChild(el('span', 'badge na', doneN + ' of ' + roles.length + ' finished'));
    card.appendChild(head);
    var list = el('ul', 'xp-rows');
    roles.forEach(function (role) {
      var r = STATE.rows[role] || { state: 'waiting' };
      var li = el('li', 'xp-row xp-' + r.state);
      li.appendChild(el('span', 'xp-row-role', role));
      var txt = '';
      if (r.state === 'waiting') txt = 'Waiting';
      else if (r.state === 'queued') txt = 'Queued' + (r.pos ? ' (position ' + r.pos + ')' : '');
      else if (r.state === 'running') txt = 'Researching… ' + (r.since ? Math.round((Date.now() - r.since) / 1000) + 's' : '');
      else if (r.state === 'done') txt = r.range || 'Done';
      else if (r.state === 'failed') txt = r.message || 'Failed';
      li.appendChild(el('span', 'xp-row-state', txt));
      if (r.state === 'failed') {
        var b = el('button', 'xp-btn ghost xp-retry', 'Retry');
        b.type = 'button';
        b.addEventListener('click', function () { retryRole(role); });
        li.appendChild(b);
      }
      list.appendChild(li);
    });
    card.appendChild(list);
    if (STATE.note) card.appendChild(el('div', 'xp-audit', STATE.note));
  }

  function rowFromReport(role, rep) {
    var row = XM.compareRow(role, { status: 'done', report: rep });
    setRow(role, { state: 'done', range: (row.byseg && row.byseg.length ? row.byseg.join('\n') : row.range) });
  }

  function isReport(d) { return !!d && d.success === true && !!d.salary; }

  /* merge one role's report: role's own first, then job's shared, then the primary run's */
  function acceptRole(role, rep, gen) {
    if (gen !== STATE.gen) return;
    if (!isReport(rep)) {
      var e = errOf(rep);
      STATE.results[role] = { success: false, message: e.message };
      setRow(role, { state: 'failed', message: e.message });
    } else {
      STATE.results[role] = rep;
      rowFromReport(role, rep);
    }
    renderComparison();
  }

  /* single role, one synchronous call; routed to a 1-role job if the backend asks for it */
  function runOne(role, gen) {
    setRow(role, { state: 'running', since: Date.now() });
    return gsCall('runCompanyXRay', requestFor(role)).then(function (r) {
      if (gen !== STATE.gen) return;
      if (r.ok && isRouting(r.data)) return runJob([role], gen);
      if (!r.ok) return acceptRole(role, { success: false, error: r.error }, gen);
      acceptRole(role, r.data, gen);
    });
  }

  function jobRoleResult(res, role) {
    var list = (res && res.results) || [];
    for (var i = 0; i < list.length; i++) {
      var x = list[i];
      if (x && (x.jobTitle === role || (x.request && x.request.jobTitle === role) || (x.salary && x.salary.target_role === role))) return x;
    }
    return null;
  }

  function runJob(roles, gen) {
    roles.forEach(function (r) { setRow(r, { state: 'queued' }); });
    return gsCall('startCompanyXRayJob', Object.assign(requestFor(''), { roles: roles })).then(function (s) {
      if (gen !== STATE.gen) return;
      var d = s.data || {};
      if (!s.ok || !d.jobId) {
        /* start failed (e.g. Unsupported): fall back once to one call per role, no retry of the start */
        if (STATE.fellBack) { roles.forEach(function (r) { acceptRole(r, { success: false, error: s.error || d.error }, gen); }); return; }
        STATE.fellBack = true;
        var chain = Promise.resolve();
        roles.forEach(function (r) { chain = chain.then(function () { return gen === STATE.gen ? runOne(r, gen) : null; }); });
        return chain;
      }
      return poll(roles, d.jobId, gen, Date.now());
    });
  }

  function poll(roles, jobId, gen, t0) {
    return new Promise(function (resolve) {
      var inFlight = false;
      function tick() {
        if (gen !== STATE.gen) { resolve(); return; }
        if (Date.now() - t0 > POLL_CEIL_MS) {
          roles.forEach(function (r) {
            if (!STATE.results[r]) acceptRole(r, { success: false, message: 'Still not finished after 12 minutes. Retry this role.' }, gen);
          });
          resolve(); return;
        }
        if (inFlight) { STATE.timer = setTimeout(tick, POLL_MS); return; }
        inFlight = true;
        gsCall('getCompanyXRayJob', jobId).then(function (p) {
          inFlight = false;
          if (gen !== STATE.gen) { resolve(); return; }
          var d = p.data || {};
          var st = d.status;
          if (!p.ok || (!st && d.success === false)) {
            var e = p.ok ? errOf(d) : p.error;
            roles.forEach(function (r) { if (!STATE.results[r]) acceptRole(r, { success: false, error: e }, gen); });
            resolve(); return;
          }
          var res = d.result && typeof d.result === 'object' ? d.result : null;
          /* a single-role job returns one report shaped like a normal result */
          var single = res && res.salary && res.request && !res.results;
          roles.forEach(function (r) {
            if (STATE.results[r]) return;
            var rep = null;
            if (single && roles.length === 1) rep = res;
            else if (res) {
              var x = jobRoleResult(res, r);
              /* per-role entries carry only salary + feedback; company and sources are job-level */
              if (x && x.salary) rep = {
                success: true, request: { jobTitle: r }, salary: x.salary, feedback: x.feedback || {},
                company: res.company || {}, sources: res.sources || [], research: res.research
              };
              else rep = x;
            }
            if (rep && (rep.error || isReport(rep))) acceptRole(r, rep.error ? { success: false, error: rep.error } : rep, gen);
            else if (st === 'running' && d.currentRole === r) {
              var row = STATE.rows[r] || {};
              setRow(r, { state: 'running', since: row.since || Date.now() });
            } else if (st === 'queued') setRow(r, { state: 'queued', pos: d.queuePosition });
          });
          if (st === 'done' || st === 'failed' || st === 'error') {
            roles.forEach(function (r) {
              if (!STATE.results[r]) acceptRole(r, { success: false, error: d.error || { message: 'No report returned for this role.' } }, gen);
            });
            resolve(); return;
          }
          STATE.timer = setTimeout(tick, POLL_MS);
        });
      }
      tick();
    });
  }

  function retryRole(role) {
    var gen = STATE.gen;
    delete STATE.results[role];
    setRow(role, { state: 'waiting', message: '' });
    /* never automatic; switches to a one-role job only if the backend says so. The short pause lets the row show 'Waiting' before 'Researching'. */
    setTimeout(function () { if (gen === STATE.gen) runOne(role, gen); }, 300);
  }

  function runExtraRoles() {
    var roles = STATE.extra.slice();
    if (!roles.length) return Promise.resolve();
    STATE.busy = true;
    STATE.rows = {};
    roles.forEach(function (r) { STATE.rows[r] = { state: 'waiting' }; });
    paintStatus();
    var gen = STATE.gen;
    var p = roles.length === 1 ? runOne(roles[0], gen) : runJob(roles, gen);
    return p.then(function () { if (gen === STATE.gen) STATE.busy = false; paintStatus(); });
  }

  /* test entry: runs a role list through the same job/single-call code the UI uses (the UI itself is capped at MAX_ROLES) */
  function runRolesForTest(roles) {
    cancelRun();
    var prev = STATE.results[roles[0]] || STATE.result;
    STATE.roles = roles.slice(); STATE.extra = roles.slice(1); STATE.results = {};
    if (prev) STATE.results[roles[0]] = prev;
    return runExtraRoles();
  }

  function cancelRun() {
    STATE.gen++;
    if (STATE.timer) { clearTimeout(STATE.timer); STATE.timer = null; }
    STATE.busy = false; STATE.rows = {}; STATE.fellBack = false; STATE.note = '';
    removeStatus();
  }

  function pdfOpts() {
    var reports = [];
    STATE.roles.forEach(function (role, i) {
      var r = (i === 0 && STATE.result && STATE.result.success !== false && !STATE.results[role]) ? STATE.result : STATE.results[role];
      if (r && r.success !== false && r.salary) reports.push({ role: role, report: r });
    });
    return { roles: comparisonRows(), reports: reports, pending: pendingCount() };
  }

  function pendingCount() {
    return STATE.extra.filter(function (r) {
      var s = STATE.rows[r] && STATE.rows[r].state;
      return s && s !== 'done' && s !== 'failed';
    }).length;
  }

  function comparisonRows() {
    return STATE.roles.map(function (role, i) {
      var r = STATE.results[role];
      var row;
      if (r && r.success === true) row = XM.compareRow(role, { status: 'done', report: r });
      else if (r) row = XM.compareRow(role, { status: 'failed', error: r.message || 'Research failed.' });
      else {
        var st = (STATE.rows[role] && STATE.rows[role].state) || (i === 0 ? 'running' : 'waiting');
        row = XM.compareRow(role, { status: st });
      }
      row.primary = i === 0;
      return row;
    });
  }

  function renderComparison() {
    var old = document.getElementById('xp-compare');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var rows = comparisonRows();
    if (rows.length < 2) return;
    var grid = document.querySelector('#results .grid');
    if (!grid) return;

    var card = el('article', 'card full xp-compare');
    card.id = 'xp-compare';
    var head = el('div', 'xp-ev-head');
    head.appendChild(el('div', 'xp-ev-title', 'Role comparison'));
    head.appendChild(el('span', 'badge na', rows.length + ' roles'));
    card.appendChild(head);
    card.appendChild(el('p', 'xp-lead',
      'One row per role. Ranges are estimates for the title from the approved benchmark, by company segment; they are not this employer\'s pay.'));

    var table = el('table', 'xp-compare-t');
    var thead = el('thead'), tr = el('tr');
    ['Role', 'Segment', 'Estimated range (net)', 'State', 'Title match', 'Public figures', 'Sources'].forEach(function (h) {
      tr.appendChild(el('th', '', h));
    });
    thead.appendChild(tr);
    table.appendChild(thead);
    var tb = el('tbody');
    var LABEL = { waiting: 'Waiting', queued: 'Queued', running: 'Researching…', failed: 'Failed' };
    rows.forEach(function (r) {
      var row = el('tr');
      var name = el('td', 'xp-compare-role');
      name.appendChild(el('span', '', r.role));
      if (r.primary) name.appendChild(el('span', 'xp-tag', 'PRIMARY'));
      row.appendChild(name);
      if (r.status !== 'done') {
        var td = el('td', r.status === 'failed' ? 'xp-compare-fail' : '', r.status === 'failed' ? (r.error || 'Failed') : (LABEL[r.status] || 'Waiting') + ' – still running');
        td.colSpan = 6;
        row.appendChild(td);
      } else {
        row.appendChild(el('td', '', r.segment));
        row.appendChild(el('td', 'num', r.range));
        var st = el('td', ''); st.appendChild(stateChip(r.state.split(' / ')[0])); if (r.state.indexOf(' / ') > 0) st.appendChild(document.createTextNode(' ' + r.state.slice(r.state.indexOf(' / ')))); row.appendChild(st);
        row.appendChild(el('td', '', r.match));
        row.appendChild(el('td', 'num', String(r.mentions)));
        row.appendChild(el('td', 'num', String(r.sources)));
      }
      tb.appendChild(row);
    });
    table.appendChild(tb);
    card.appendChild(table);
    card.appendChild(el('div', 'xp-audit',
      'A role with no public figure still shows its benchmark estimate; it says nothing about this employer\'s actual pay.'));
    grid.insertBefore(card, grid.children[1] || null);
  }

  /* ------------------------------------------------------------------ */
  /* 5. run                                                              */
  /* ------------------------------------------------------------------ */
  /* Anything the base page still prints from the retired layout (percent scores, offer wording) is removed. */
  function sweepLegacyText() {
    var root = document.getElementById('results');
    if (!root) return;
    var w = document.createTreeWalker(root, 4, null, false), t, drop = [];
    while ((t = w.nextNode())) {
      var v = t.nodeValue;
      if (!v || !v.trim()) continue;
      if (XM.containsBanned(v)) { t.nodeValue = v.replace(/most\s*probable\s*offer|probable\s*offer/ig, 'Estimated range'); }
      if (/\bunknown\b/i.test(v)) {
        t.nodeValue = v.replace(/\bunknown(?=\s+and\s+older)/ig, 'Undated').replace(/\bunknown\b/ig, v.length < 80 ? 'Not classified' : 'not known');
        v = t.nodeValue;
      }
      if (/confirm/i.test(v)) { t.nodeValue = v.replace(/confirmed\s+company\s+salary/ig, 'Company-disclosed salary').replace(/a\s+confirmed\s+offer/ig, 'an offer').replace(/\bconfirmed\b/ig, 'verified'); v = t.nodeValue; }
      if (/confidence\s*:\s*\d{1,3}\s*%/i.test(v)) { t.nodeValue = v.replace(/\s*confidence\s*:\s*\d{1,3}\s*%\s*(?:\((?:low|moderate|high)\))?\.?\s*/ig, ' ').replace(/^\s+/, ''); v = t.nodeValue; }
      if (v.length < 60 && /\d{1,3}\s*%/.test(v) && (/confidence|score|match|low|moderate|high/i.test(v) || /^\s*\d{1,3}\s*%\s*$/.test(v))) drop.push(t);
    }
    drop.forEach(function (n) { n.nodeValue = n.nodeValue.replace(/\s*[(\[]?\s*\d{1,3}\s*%\s*[)\]]?/g, '').replace(/\s*[•·-]\s*(low|moderate|high)\s*$/i, ''); });
  }

  function enhance(result) {
    if (!result || result.success !== true) return;
    STATE.result = result;
    if (!STATE.roles.length) STATE.roles = roleList();
    if (STATE.roles.length) STATE.results[STATE.roles[0]] = result;
    var m = model(result);

    /* remove everything the previous run added */
    var old = document.getElementById('xp-evidence');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    Array.prototype.forEach.call(
      document.querySelectorAll('#results .xp-prov, #results .xp-chips, #results .xp-tag'),
      function (n) { if (n.parentNode) n.parentNode.removeChild(n); });

    /* legacy panels from the base page that print figures outside the filters */
    Array.prototype.forEach.call(document.querySelectorAll('#xray-v32-public-salary, #xray-v33-salary-mentions, #xray-v34-salary-mentions'),
      function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
    salaryTakeover(m);
    companyTakeover(m);
    feedbackTakeover(m);
    var grid = document.querySelector('#results .grid');
    if (grid) grid.insertBefore(evidenceCard(m), grid.firstChild);
    toolbar();
    datesInSources(m);
    sweepLegacyText();
    setTimeout(sweepLegacyText, 400); setTimeout(sweepLegacyText, 2000);
    if (STATE.extra.length && !STATE.busy) runExtraRoles();
    else renderComparison();
  }

  /* The benchmark depends on the job title and company segment only. Years of experience change no figure, so the field is taken out
     and always sent empty. Otherwise two people could pick different years for the same job and expect different salaries. */
  function dropExperience() {
    var e = document.getElementById('experienceLevel');
    if (!e) return;
    e.value = '';
    var f = e.closest ? e.closest('.field') : null;
    if (f) f.style.display = 'none'; else e.style.display = 'none';
  }

  /* Employee feedback, benefits evidence and research notes are not part of the report. The cards are hidden and the
     original render code keeps filling them, so nothing else on the page changes. */
  function dropCards() {
    ['feedbackCard', 'benefitsList', 'methodologyNotes'].forEach(function (id) {
      var n = document.getElementById(id), c = n && (n.closest ? n.closest('article') : null);
      if (c) { c.style.display = 'none'; c.setAttribute('data-xp-dropped', '1'); }
    });
  }

  /* The primary run's error box keeps the server's message and gains a Retry button. */
  function watchPrimaryError() {
    var box = document.getElementById('errorBox');
    if (!box || typeof MutationObserver !== 'function') return;
    var add = function () {
      var txt = (box.textContent || '').replace(/Retry\s*$/, '').trim();
      if (!txt || box.style.display === 'none' || box.querySelector('.xp-retry')) return;
      var b = el('button', 'xp-btn ghost xp-retry', 'Retry');
      b.type = 'button';
      b.style.marginLeft = '10px';
      b.addEventListener('click', function () {
        var run = document.getElementById('runButton');
        box.style.display = 'none';
        if (run) run.click();
      });
      box.appendChild(b);
    };
    new MutationObserver(add).observe(box, { childList: true, characterData: true, attributes: true, attributeFilter: ['style'] });
  }

  function hook() {
    if (typeof window.renderResult !== 'function') {
      hook.tries = (hook.tries || 0) + 1;
      if (hook.tries > 60) { console.warn('[xray-pro] the page functions this layer hooks (renderResult) were not found; the layer is inactive.'); return; }
      setTimeout(hook, 120); return;
    }
    if (typeof window.salaryRangeText === 'function' && !window.salaryRangeText.__xpWrapped) {
      var origRange = window.salaryRangeText;
      var wrappedRange = function (obj, currency, period) {
        var t = origRange.apply(this, arguments);
        if (obj && obj.min != null && Number(obj.min) === Number(obj.max)) {
          t = String(t).replace(/^([\d,\.]+)\s*[–-]\s*\1\s*/, '$1 ');
        }
        return t;
      };
      wrappedRange.__xpWrapped = true;
      window.salaryRangeText = wrappedRange;
    }
    if (window.renderResult.__xpWrapped) return;
    var orig = window.renderResult;
    var wrapped = function (result) {
      var out = orig.apply(this, arguments);
      try { enhance(result); } catch (e) { if (!enhance.warned) { enhance.warned = true; console.warn('[xray-pro] could not enhance the report: ' + (e && e.message)); } }
      return out;
    };
    wrapped.__xpWrapped = true;
    window.renderResult = wrapped;

    /* the page's own run button: capture the role list before it runs */
    if (typeof window.runResearch === 'function' && !window.runResearch.__xpWrapped) {
      var origRun = window.runResearch;
      var wrappedRun = function () {
        STATE.roles = roleList();
        STATE.results = {};
        if (STATE.chips.length + (readField('jobTitle') ? 1 : 0) > MAX_ROLES) { toast('Up to ' + MAX_ROLES + ' roles per run.', true); return; }
        STATE.extra = STATE.roles.slice(1);
        cancelRun();
        var old = document.getElementById('xp-compare');
        if (old && old.parentNode) old.parentNode.removeChild(old);
        return origRun.apply(this, arguments);
      };
      wrappedRun.__xpWrapped = true;
      window.runResearch = wrappedRun;
    }
    loadMarket();
    loadBench();
    dropExperience();
    dropCards();
    rolesUI();
    watchPrimaryError();
    window.XRayPro = { pdfOpts: pdfOpts, state: STATE, runRoles: runRolesForTest, enhance: enhance, summary: summaryText, exportPdf: exportPdf, bxPlan: bxPlan, bxView: bxView, bxSegs: bxSegs, bxRange: bxRange, bxMarketLine: bxMarketLine, bxRefLine: bxRefLine, roles: roleList, normalize: normalize, pending: pendingCount, tabs: withTabs };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', hook);
  } else {
    hook();
  }
})();
