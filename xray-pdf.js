/* =====================================================================
   Company X-Ray — branded PDF report builder
   ---------------------------------------------------------------------
   Called by xray-pro.js after it lazy-loads:
       /vendor/html-to-image.js   (window.htmlToImage)
       /vendor/jspdf.umd.min.js   (window.jspdf.jsPDF)
   Turns the tool's own result payload into a multi-page A4 document
   (cover, summary, evidence & confidence, salary, feedback, sources,
   methodology) and saves it as a PDF.

   Nothing here calls the backend: every number comes from the report the
   user is already looking at.
   ===================================================================== */
(function () {
  'use strict';

  var PAGE_W = 794, PAGE_H = 1123;
  var LOGO = '/xray-logo.png';
  var BRAND = 'Winners Business Consultation & Training Services';
  var DISCLAIMER = 'Public sources only. Ranges are estimates for the job title in a company segment, taken from the Winners ' +
    'benchmark file; they are not what this employer pays. Collected figures are individual observations, not a survey. ' +
    'Verify every figure before using it in an offer or a decision.';

  /* ---------------- helpers ---------------- */
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function badge(text, kind) { return el('span', 'xp-badge ' + (kind || 'na'), text); }
  function num(v) { var n = Number(v); return isFinite(n) && v !== null && v !== '' ? n : null; }
  function fmt(n) {
    var v = num(n);
    return v === null ? '—' : new Intl.NumberFormat('en-EG', { maximumFractionDigits: 0 }).format(v);
  }
  function money(n, cur) {
    var v = num(n);
    return v === null || v <= 0 ? '—' : fmt(v) + ' ' + (cur || 'EGP');
  }
  function rangeText(o, cur, period) {
    if (!o || num(o.min) === null || num(o.max) === null) return 'Insufficient data';
    var p = period || (String(o.period || '').indexOf('annual') >= 0 ? 'year' : 'month');
    var lo = num(o.min), hi = num(o.max);
    var one = lo === hi ? money(lo, cur) : money(lo, cur) + ' – ' + money(hi, cur);
    return one + ' / ' + p;
  }
  function annual(o, cur) {
    if (!o || num(o.min) === null) return '—';
    var lo = num(o.min) * 12, hi = num(o.max) * 12;
    return (lo === hi ? money(lo, cur) : money(lo, cur) + ' – ' + money(hi, cur)) + ' / year';
  }
  function niceDate(d) {
    var x = d instanceof Date ? d : new Date(d);
    if (isNaN(x.getTime())) return String(d || '');
    return x.getDate() + ' ' + ['January', 'February', 'March', 'April', 'May', 'June', 'July',
      'August', 'September', 'October', 'November', 'December'][x.getMonth()] + ' ' + x.getFullYear();
  }
  function isoToday() {
    var d = new Date(), p = function (x) { return (x < 10 ? '0' : '') + x; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function slug(s) {
    return String(s || 'company').trim().replace(/[^\w\u0600-\u06FF]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  }
  function clean(s) { return String(s || '').replace(/_/g, ' ').toLowerCase(); }
  function cap(s) { s = String(s || ''); return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function pubDate(v) {
    if (!v) return 'not published';
    var d = new Date(v);
    return isNaN(d.getTime()) ? String(v) : niceDate(d);
  }

  function secTitle(text) {
    var h = el('div', 'xp-sec-t');
    h.appendChild(el('span', 'bar'));
    h.appendChild(el('span', '', text));
    return h;
  }
  function table(headers, rows) {
    var t = el('table', 'xp-t' + (headers.length === 2 ? ' two' : ''));
    var thead = el('thead'), tr = el('tr');
    headers.forEach(function (h) { tr.appendChild(el('th', '', h)); });
    thead.appendChild(tr);
    t.appendChild(thead);
    var tb = el('tbody');
    rows.forEach(function (r) {
      var row = el('tr');
      r.forEach(function (cell, i) {
        var td = el('td', i === 0 && r.length > 2 ? '' : '');
        if (cell instanceof Node) td.appendChild(cell);
        else td.textContent = cell == null ? '—' : String(cell);
        row.appendChild(td);
      });
      tb.appendChild(row);
    });
    t.appendChild(tb);
    return t;
  }
  function kpi(k, v, s) {
    var box = el('div', 'xp-kpi');
    box.appendChild(el('div', 'k', k));
    box.appendChild(el('div', 'v', v));
    if (s) box.appendChild(el('div', 's', s));
    return box;
  }

  /* ---------------- paginator ---------------- */
  function Packer(stage, ctx) {
    this.stage = stage; this.ctx = ctx; this.pages = []; this.cur = null;
  }
  Packer.prototype.page = function () {
    var p = el('div', 'xp-page');
    var head = el('div', 'xp-rhead');
    var img = el('img'); img.src = LOGO; img.alt = 'Winners';
    head.appendChild(img);
    head.appendChild(el('div', 'rt', 'Company X-Ray · ' + this.ctx.short));
    p.appendChild(head);
    var body = el('div', 'xp-body');
    p.appendChild(body);
    var foot = el('div', 'xp-pfoot');
    foot.appendChild(el('div', 'lf', DISCLAIMER));
    var rf = el('div', 'rf', '');
    foot.appendChild(rf);
    p.appendChild(foot);
    this.stage.appendChild(p);
    var rec = { node: p, body: body, rf: rf };
    this.pages.push(rec);
    this.cur = rec;
    return rec;
  };
  /* height actually used by the children (scrollHeight only grows past
     clientHeight on overflow, so it cannot be used with a safety margin) */
  Packer.prototype.used = function () {
    var body = this.cur.body, top = body.offsetTop, bottom = 0;
    for (var i = 0; i < body.children.length; i++) {
      var c = body.children[i];
      bottom = Math.max(bottom, c.offsetTop + c.offsetHeight);
    }
    return bottom - top;
  };
  Packer.prototype.add = function (unit, keepWithNext) {
    if (!this.cur) this.page();
    var body = this.cur.body;
    body.appendChild(unit);
    if (this.used() > body.clientHeight - 6 && body.children.length > 1) {
      body.removeChild(unit);
      var prev = body.lastElementChild;
      var carry = (prev && prev.getAttribute('data-keep')) ? body.removeChild(prev) : null;
      this.page();
      if (carry) this.cur.body.appendChild(carry);
      this.cur.body.appendChild(unit);
    }
    if (keepWithNext) unit.setAttribute('data-keep', '1');
    return unit;
  };
  Packer.prototype.finish = function () {
    var total = this.pages.length;
    this.pages.forEach(function (p, i) {
      p.rf.textContent = 'Page ' + (i + 1) + ' of ' + total;
    });
  };

  /* ---------------- document ---------------- */
  var XM = window.XRayModel;

  function stateBadge(st) {
    var k = st === 'Insufficient' ? 'na' : st === 'Single source' ? 'warn' : 'gold';
    return badge(st, k);
  }
  function linkLine(u) {
    var a = el('a', 'xp-link', u); a.href = u; return a;
  }

  /* ------------------------------------------------------------------ */
  /* Three-page report: 1 company and job, 2 numbers by source, 3 sources.  */
  /* Rules from the owner: nothing without evidence, and no year before    */
  /* 2025 is written anywhere in the report.                               */
  /* ------------------------------------------------------------------ */
  var OLD_YEAR = /\b(19\d\d|20[01]\d|202[0-4])\b/;
  function tooOld(v) { return OLD_YEAR.test(String(v == null ? '' : v)); }
  function yearOf(v) {
    var m = String(v || '').match(/\b(19|20)\d\d\b/);
    return m ? Number(m[0]) : null;
  }
  function dateOk(v) { var y = yearOf(v); return y !== null && y >= 2025; }

  function mkData() { return window.XRayMarket || null; }
  function bandTxt(bd) {
    if (!bd) return '—';
    return bd.floor === bd.ceiling ? XM.fmt(bd.central) + ' (median only)' : XM.rangeStr(bd);
  }
  function relWord(lo, hi, a, b) {
    if (lo == null || hi == null || a == null || b == null) return '';
    if (lo >= a && hi <= b) return 'inside';
    if (lo > b) return 'above';
    if (hi < a) return 'below';
    return 'overlaps';
  }
  function cellMap(b) {
    var m = {};
    (b.cells || []).concat(b.others || []).forEach(function (c) { if (c && c.seg) m[c.seg] = c; });
    return m;
  }
  function cleanSources(list) {
    return (list || []).filter(function (s) {
      return !tooOld([s.name, s.matched, s.basis, s.asOf, s.kind, s.url].join(' '));
    });
  }

  /* page 2: numbers, one column per source */

  /* Benchmark file reader (xray-bench.js): any title or level in the file, exact or nearest. */
  function BX() { return window.XRayBench && window.XRayBench.loaded() ? window.XRayBench : null; }
  function planFor(role, b) {
    var P = window.XRayPro;
    return BX() && P && P.bxPlan ? P.bxPlan(role, b) : { mode: 'old', view: null };
  }
  function rtl(text) { return el('span', 'xp-rtl', text); }
  function bxUnits(role, plan) {
    var X = BX(), P = window.XRayPro, v = plan.view, units = [];
    var head = el('div', 'xp-sec');
    head.appendChild(secTitle(role + (v.title && v.title !== role ? ' · nearest title: ' + v.title : '')));
    if (v.state === 'approx') {
      var ap = el('p', 'xp-note'); ap.appendChild(rtl(X.APPROX)); head.appendChild(ap);
      if (v.reason) { var rs = el('p', 'xp-note', v.reason); rs.setAttribute('dir', 'auto'); head.appendChild(rs); }
    }
    if (!plan.pick) { var nc = el('p', 'xp-note'); nc.appendChild(rtl(X.NOT_CLASSIFIED)); head.appendChild(nc); }
    var segs = P.bxSegs(v, plan.pick);
    var rows = segs.map(function (k) {
      var n = v.seg[k].net;
      return [v.seg[k].label, XM.fmt(n.low), XM.fmt(n.mid), XM.fmt(n.high), X.levelText(v)];
    });
    var t = table(['EGP per month, net', 'Low', 'Central', 'High', 'Level'], rows);
    t.className += ' xp-wide';
    head.appendChild(t);
    var refs = [];
    var ml = P.bxMarketLine(v); if (ml) refs.push(ml);
    var rl = P.bxRefLine(v); if (rl) refs.push(rl);
    refs.forEach(function (x) { head.appendChild(el('p', 'xp-note', x)); });
    if (v.ref && v.ref.exception) head.appendChild(el('p', 'xp-note', v.ref.exception));
    if (v.discount && v.discount < 1) head.appendChild(el('p', 'xp-note', 'Visibility discount ' + v.discount + ' applied. The band shown is already reduced.'));
    head.appendChild(el('p', 'xp-note', 'Net is monthly take-home after employee insurance and income tax. Estimated for the job title in a company segment; it is not what this employer pays.'));
    units.push(head);
    return units;
  }
  function numbersUnits(salary, role) {
    var b = XM.benchmark(salary), X = BX(), plan = planFor(role, b);
    if (plan.mode === 'nodata') {
      var h = el('div', 'xp-sec');
      h.appendChild(secTitle(role));
      var p = el('p', 'xp-lead'); p.appendChild(rtl(X.NO_DATA)); h.appendChild(p);
      return [h];
    }
    if (plan.mode === 'pending') {
      var hp = el('div', 'xp-sec');
      hp.appendChild(secTitle(role));
      hp.appendChild(el('p', 'xp-lead', 'The title was not matched to the benchmark in time. No figure is shown.'));
      return [hp];
    }
    if (plan.mode === 'xb') return bxUnits(role, plan);
    var units = numbersUnitsOld(salary, role);
    if (plan.mode === 'old' && plan.view && X && units.length) {
      var P = window.XRayPro, lines = [];
      var ml = P.bxMarketLine(plan.view); if (ml) lines.push(ml);
      if (plan.view.discount && plan.view.discount < 1) lines.push('Visibility discount ' + plan.view.discount + ' applied. The band shown is already reduced.');
      lines.forEach(function (x) { units[0].appendChild(el('p', 'xp-note', x)); });
    }
    return units;
  }
  /* insurance and tax, information only; no cost-to-company figure */
  function infoUnit() {
    var X = BX(), i = X && X.info();
    if (!i || (!i.insurance && !i.tax)) return null;
    var box = el('div', 'xp-sec');
    box.appendChild(secTitle('Insurance and tax · ' + i.year));
    var rows = [];
    if (i.insurance) {
      rows.push(['Employee insurance share', X.pct(i.insurance.employee) + ' of the insured wage']);
      rows.push(['Employer insurance share', X.pct(i.insurance.employer) + ' of the insured wage']);
      if (i.insurance.cap != null) rows.push(['Insured wage cap' + (i.insurance.capYear ? ' (' + i.insurance.capYear + ', used for the figures)' : ''), XM.fmt(i.insurance.cap) + ' EGP / month' + (i.insurance.capInfo && i.insurance.capInfo.now && i.insurance.capInfo.now.status ? ' · ' + i.insurance.capInfo.now.status.charAt(0).toUpperCase() + i.insurance.capInfo.now.status.slice(1) : '')]);
      if (i.insurance.capInfo && i.insurance.capInfo.now && i.insurance.capInfo.now.basis) rows.push(['Insured wage cap basis', i.insurance.capInfo.now.basis + '.' + (i.insurance.capInfo.now.note ? ' ' + i.insurance.capInfo.now.note : '')]);
      if (i.insurance.capInfo && i.insurance.capInfo.prev) rows.push(['Insured wage cap, comparison', i.insurance.capInfo.prev.year + ': ' + XM.fmt(i.insurance.capInfo.prev.cap) + ' EGP / month']);
      rows.push(['Employer by risk', i.insurance.employerParts.map(function (p) { return X.label(p[0]) + ' ' + X.pct(p[1]); }).join(' · ')]);
      rows.push(['Employee by risk', i.insurance.employeeParts.map(function (p) { return X.label(p[0]) + ' ' + X.pct(p[1]); }).join(' · ')]);
    }
    if (i.tax) {
      i.tax.brackets.forEach(function (b, k) {
        rows.push([k === 0 ? 'Income tax brackets, annual taxable income (EGP)' : '', (b.to == null ? 'Above ' + XM.fmt(b.from) : XM.fmt(b.from) + ' – ' + XM.fmt(b.to)) + ' : ' + X.pct(b.rate)]);
      });
      if (i.tax.exemption != null) rows.push(['Personal exemption', XM.fmt(i.tax.exemption) + ' EGP / year']);
      if (i.tax.note) rows.push(['Tax table note', i.tax.note]);
    }
    box.appendChild(table(['Item', 'Detail'], rows));
    box.appendChild(el('p', 'xp-note', 'Information only. It is not a cost-to-company figure.' + (i.retrieved ? ' Retrieved ' + i.retrieved + '.' : '')));
    return box;
  }
  function numbersUnitsOld(salary, role) {
    var units = [], mk = mkData();
    var b = XM.benchmark(salary);
    var head = el('div', 'xp-sec');
    var matched = b.available && b.match && b.match.matched_title ? b.match.matched_title : null;
    head.appendChild(secTitle(role + (matched && matched !== role ? ' · matched title: ' + matched : '')));
    if (!b.available) {
      head.appendChild(el('p', 'xp-lead', b.message));
      units.push(head);
      return units;
    }
    var cm = cellMap(b);
    var segs = ['sme_local', 'large_multi'];
    var outlook = mk && matched && mk.outlook ? mk.outlook[matched] : null;
    var heads = ['EGP per month', 'Benchmark · SME and local', 'Benchmark · Large and multinational'];
    if (outlook) heads.push('Outlook 2027 · SME and local', 'Outlook 2027 · Large and multinational');
    function bench(seg, f) { var c = cm[seg]; return c && c.present ? f(c) : '—'; }
    function out(seg, f) { var o = outlook && outlook[seg]; return o ? f(o) : '—'; }
    var rows = [];
    var r1 = ['Net range'], r2 = ['Net central'], r3 = ['Gross range'], r4 = ['Gross central'], r5 = ['Evidence'];
    segs.forEach(function (sg) {
      r1.push(bench(sg, function (c) { return bandTxt(c.net); }));
      r2.push(bench(sg, function (c) { return XM.fmt(c.net && c.net.central); }));
      r3.push(bench(sg, function (c) { return bandTxt(c.gross); }));
      r4.push(bench(sg, function (c) { return XM.fmt(c.gross && c.gross.central); }));
      r5.push(bench(sg, function (c) { return c.state; }));
    });
    if (outlook) segs.forEach(function (sg) {
      r1.push(out(sg, function (o) { return bandTxt(o.net); }));
      r2.push(out(sg, function (o) { return XM.fmt(o.net && o.net.central); }));
      r3.push(out(sg, function (o) { return bandTxt(o.gross); }));
      r4.push(out(sg, function (o) { return XM.fmt(o.gross && o.gross.central); }));
      r5.push(out(sg, function () { return 'Modelled'; }));
    });
    rows.push(r1, r2, r3, r4, r5);
    var t = table(heads, rows);
    t.className += ' xp-wide';
    head.appendChild(t);
    var shown = (cm.sme_local && cm.sme_local.shown) || (cm.large_multi && cm.large_multi.shown) || '';
    head.appendChild(el('p', 'xp-note', 'Benchmark: Winners benchmark' + (shown && !tooOld(shown) ? (/^adjusted/.test(shown) ? ', ' + shown : ', updated ' + shown) : '') +
      '. Net is monthly take-home after employee insurance and income tax. ' +
      (outlook ? 'Outlook 2027 is a modelled scenario from published pay-movement figures, not a measured figure.' : '')));
    if (b.under) head.appendChild(el('p', 'xp-note', b.under));
    units.push(head);

    /* other published sources, one column each (in groups of four) */
    if (mk && matched) {
      var list = cleanSources((mk.sources && mk.sources[matched]) || []);
      if (list.length) {
        var gcells = ['sme_local', 'large_multi'].map(function (k) { return cm[k]; }).filter(function (c) { return c && c.present && c.gross; });
        for (var i = 0; i < list.length; i += 4) {
          var grp = list.slice(i, i + 4), box = el('div', 'xp-sec');
          if (i === 0) box.appendChild(el('div', 'xp-sub', 'Other published sources for the same title'));
          var h2 = ['Gross per month'].concat(grp.map(function (x) { return x.name; }));
          var g1 = ['Gross range'], g2 = ['Type'], g3 = ['As of'], g4 = ['Winners SME band'], g5 = ['Winners Large band'], g6 = ['Note'];
          grp.forEach(function (x) {
            var g = x.gross;
            g1.push((g.low === g.high ? XM.fmt(g.low) + ' (average)' : XM.fmt(g.low) + ' – ' + XM.fmt(g.high)));
            g2.push(x.kind);
            g3.push(x.asOf);
            ['sme_local', 'large_multi'].forEach(function (k, idx) {
              var c = cm[k], w = c && c.present && c.gross ? relWord(c.gross.floor, c.gross.ceiling, g.low, g.high) : '';
              (idx === 0 ? g4 : g5).push(w || '—');
            });
            g6.push(x.caution || '—');
          });
          var t2 = table(h2, [g1, g2, g3, g4, g5, g6]);
          t2.className += ' xp-wide';
          box.appendChild(t2);
          units.push(box);
        }
        units.push(el('p', 'xp-note', 'Other sources are cross-checks. None of them is used in any Winners band.'));
      }
    }
    return units;
  }

  /* page 3: sources, general */
  function shortUrl(u) {
    var t = String(u).replace(/^https?:\/\/(www\.)?/, '');
    return t.length > 78 ? t.slice(0, 77).replace(/%[0-9A-Fa-f]?$/, '') + '…' : t;
  }
  function sourceRow(n, title, prefix, url, date, shown) {
    var row = el('div', 'xp-srcrow');
    row.appendChild(el('div', 'n', String(n).padStart(2, '0')));
    var t = el('div', 't');
    t.appendChild(el('div', 'ti', title));
    if (prefix || url) {
      var me = el('div', 'me');
      if (prefix) me.appendChild(document.createTextNode(prefix + (url ? ' · ' : '')));
      if (url) { var a = el('a', 'xp-link', shown || shortUrl(url)); a.href = url; me.appendChild(a); }
      t.appendChild(me);
    }
    row.appendChild(t);
    row.appendChild(el('div', 'd', date || ''));
    return row;
  }

  function build(result, stage, opts) {
    var company = result.company || {};
    var feedback = result.feedback || {};
    var req = result.request || {};
    var roleRows = (opts && Array.isArray(opts.roles)) ? opts.roles : [];
    var reports = (opts && Array.isArray(opts.reports)) ? opts.reports : [];
    var sources = Array.isArray(result.sources) ? result.sources : [];
    var companyName = company.canonical_name || req.company || 'Company';
    var reportId = 'XRAY-' + slug(companyName).toUpperCase().slice(0, 14) + '-' + isoToday().replace(/-/g, '');
    var perRole = reports.length ? reports : [{ role: req.jobTitle || 'Role', report: result }];
    var roleNames = perRole.map(function (r) { return r.role || (r.report && r.report.request && r.report.request.jobTitle) || 'Role'; });
    var where = [req.city, req.country].filter(Boolean).join(', ');
    var matchedTitles = [];
    var approxNote = false;
    perRole.forEach(function (r, idx) {
      if (!r || !r.report) return;
      var bb = XM.benchmark(r.report.salary || {});
      var pl = planFor(roleNames[idx], bb), nm = null;
      if (pl.mode === 'xb') { nm = pl.view.title || ('Level ' + pl.view.levelCode); if (pl.view.state === 'approx') approxNote = true; }
      else if (pl.mode === 'nodata') nm = BX().NO_DATA;
      else if (bb.available && bb.match && bb.match.matched_title) nm = bb.match.matched_title;
      if (nm && matchedTitles.indexOf(nm) < 0) matchedTitles.push(nm);
    });

    if (!stage) { stage = el('div', 'xp-doc'); stage.id = 'xp-doc-stage'; }

    /* ---------- page 1: company and job ---------- */
    var cover = el('div', 'xp-page xp-cover');
    var band = el('div', 'xp-cover-band');
    var logoBox = el('div', 'xp-cover-logo');
    var logo = el('img'); logo.src = LOGO; logo.alt = 'Winners';
    logoBox.appendChild(logo);
    band.appendChild(logoBox);
    band.appendChild(el('div', 'xp-cover-kicker', 'Company X-Ray'));
    band.appendChild(el('div', 'xp-cover-name', companyName));
    band.appendChild(el('div', 'xp-cover-role', roleNames.join(' · ') + (where ? ' · ' + where : '')));
    cover.appendChild(band);

    var main = el('div', 'xp-cover-main');
    var facts = el('div', 'xp-cover-facts');
    function fact(k, v) {
      var f = el('div', 'xp-fact');
      f.appendChild(el('div', 'k', k));
      f.appendChild(el('div', 'v', v || '—'));
      return f;
    }
    facts.appendChild(fact(roleNames.length > 1 ? 'Job titles' : 'Job title', roleNames.join(' · ')));
    facts.appendChild(fact('Benchmark title used', matchedTitles.join(' · ') || 'No matching title in the benchmark'));
    if (approxNote) { var mf = fact('Match', BX().APPROX); mf.lastChild.className += ' xp-rtl'; facts.appendChild(mf); }
    facts.appendChild(fact('Company', companyName));
    facts.appendChild(fact('Location', where));
    var bfi = BX() && BX().fileInfo && BX().fileInfo();
    if (bfi && bfi.version) facts.appendChild(fact('Benchmark file', 'version ' + bfi.version + (bfi.basisYear ? ', ' + bfi.basisYear + ' insurance basis' : '')));
    facts.appendChild(fact('Generated', niceDate(new Date())));
    facts.appendChild(fact('Prepared by', BRAND));
    var fb = XM.stateOf('feedback', { status: feedback.status, independent: feedback.independent_sources || 0 });
    facts.appendChild(fact('Report id', reportId));
    main.appendChild(facts);

    var chRows = XM.characterisation(company).filter(function (c) { return c.known; }).map(function (c) {
      var ev = c.evidence || '';
      if (tooOld(ev)) ev = 'Public source excerpt';
      return [c.label, c.value, c.status, ev + (c.date && !tooOld(c.date) ? ' · ' + c.date : '')];
    });
    /* a table with no known row says nothing, so it is left out */
    var anyKnown = chRows.length > 0;
    if (anyKnown) {
      var chead = el('div', 'xp-cover-sub', 'Company characterisation');
      chead.style.marginTop = '20px';
      main.appendChild(chead);
      var ct = table(['Attribute', 'Value', 'Status', 'Evidence'], chRows);
      ct.style.marginTop = '8px';
      main.appendChild(ct);
    }
    var coverNote = el('div', 'xp-cover-note');
    if (!anyKnown) coverNote.style.marginTop = '24px';
    coverNote.appendChild(el('b', '', 'How to read this report. '));
    coverNote.appendChild(document.createTextNode(
      'Every range is an estimate for the job title in a company segment. It is not what this employer pays.'));
    main.appendChild(coverNote);
    cover.appendChild(main);
    var cf = el('div', 'xp-pfoot');
    cf.appendChild(el('div', 'lf', DISCLAIMER));
    var crf = el('div', 'rf', '');
    cf.appendChild(crf);
    cover.appendChild(cf);
    stage.appendChild(cover);

    var pack = new Packer(stage, { short: companyName + ' · ' + roleNames.join(' · ') });

    /* ---------- page 2: numbers by source ---------- */
    perRole.forEach(function (r, idx) {
      if (!r || !r.report) return;
      numbersUnits(r.report.salary || {}, roleNames[idx]).forEach(function (u, i) { pack.add(u, i === 0); });
    });
    var iu = infoUnit();
    if (iu) pack.add(iu);
    if (opts && opts.pending > 0) pack.add(el('p', 'xp-note', opts.pending + ' additional role(s) were still running when this PDF was created and are not included.'));

    /* ---------- page 3: sources ---------- */
    var head3 = el('div', 'xp-sec');
    head3.appendChild(secTitle('Sources'));
    head3.appendChild(el('p', 'xp-lead', 'The evidence behind the figures in this report.'));
    pack.page();
    pack.add(head3, true);
    var n = 0;

    var shown0 = '';
    var adUrls = [];
    perRole.forEach(function (r) {
      if (!r || !r.report) return;
      var bb = XM.benchmark(r.report.salary || {});
      if (!bb.available) return;
      (bb.cells || []).concat(bb.others || []).forEach(function (c) {
        if (!c || !c.present) return;
        if (!shown0 && c.shown && !tooOld(c.shown)) shown0 = c.shown;
        (c.sources || []).forEach(function (x) {
          var u = x.url || x;
          if (typeof u === 'string' && !tooOld(u) && adUrls.indexOf(u) < 0) adUrls.push(u);
        });
      });
    });
    pack.add(sourceRow(++n, 'Winners benchmark', 'Compiled from Winners sources' + (shown0 ? (/^adjusted/.test(shown0) ? ', ' + shown0 : ', updated ' + shown0) : ''), '', shown0));
    adUrls.forEach(function (u) { pack.add(sourceRow(++n, 'Verified job advertisement', '', u, '')); });

    var mk = mkData();
    if (mk) {
      matchedTitles.forEach(function (mt) {
        cleanSources((mk.sources && mk.sources[mt]) || []).forEach(function (x) {
          pack.add(sourceRow(++n, x.name, x.kind, x.url, ''));
        });
      });
      (mk.factors || []).forEach(function (f) {
        if (!f.url || tooOld([f.label, f.fact, f.source, f.url].join(' '))) return;
        pack.add(sourceRow(++n, f.source, 'Pay movement', f.url, ''));
      });
    }

    var inf = BX() && BX().info();
    if (inf) {
      var seenU = {};
      ((inf.insurance ? inf.insurance.sources : []).concat(inf.tax ? inf.tax.sources : [])).forEach(function (u) {
        if (seenU[u.url]) return; seenU[u.url] = 1;
        pack.add(sourceRow(++n, 'Insurance and tax', 'Rates, wage cap and brackets · ' + inf.year, u.url, '', u.host));
      });
    }
    var dated = sources.filter(function (s) { return dateOk(s.date) && !tooOld([s.title, s.url].join(' ')); });
    var skipped = sources.length - dated.length;
    dated.forEach(function (s) {
      pack.add(sourceRow(++n, s.title || s.domain || 'Public source',
        [s.domain, clean(/^\s*unknown\s*$/i.test(String(s.sourceType || '')) ? 'public source' : (s.sourceType || 'public source'))].filter(Boolean).join(' · '), s.url, s.date));
    });
    if (skipped > 0) pack.add(el('p', 'xp-note', skipped + (skipped === 1 ? ' further collected source is' : ' further collected sources are') + ' not listed because it carries no publication date from 2025 onward.'));

    /* collected public figures that passed the checks and are dated 2025 or later */
    var figs = [];
    perRole.forEach(function (r) {
      if (!r || !r.report) return;
      XM.passedMentions(r.report.salary || {}).forEach(function (x) {
        if (dateOk(x.publication_date)) figs.push(x);
      });
    });
    if (figs.length) {
      var fs = el('div', 'xp-sec');
      fs.appendChild(el('div', 'xp-sub', 'Collected public figures'));
      fs.appendChild(table(['Figure', 'Source', 'Published'], figs.map(function (x) {
        return [XM.fmt(x.monthly_min) + ' – ' + XM.fmt(x.monthly_max) + ' ' + (x.currency || 'EGP') + ' / month',
          x.source_title || x.source_url || 'Public source', pubDate(x.publication_date)];
      })));
      pack.add(fs);
    }

    pack.finish();
    var total = pack.pages.length + 1;
    crf.textContent = 'Page 1 of ' + total;
    pack.pages.forEach(function (pg, i) { pg.rf.textContent = 'Page ' + (i + 2) + ' of ' + total; });
    return stage;
  }

  /* text of every page, for review (the PDF itself is a picture of each page) */
  function pageTexts(result, opts) {
    var holder = el('div', 'xp-doc'); holder.style.cssText = 'position:absolute;left:-99999px;top:0';
    document.body.appendChild(holder);
    var out;
    try {
      build(result, holder, opts);
      out = Array.prototype.map.call(holder.querySelectorAll('.xp-page'), function (p) { return p.innerText || p.textContent || ''; });
    } finally { holder.parentNode.removeChild(holder); }
    return out;
  }

  /* ---------------- render + save ---------------- */
  function generate(result, opts) {
    var overlay = el('div', 'xp-overlay');
    var bar = el('div', 'xp-overlay-bar');
    var label = el('div', '', 'Building PDF…');
    var close = el('button', 'xp-btn', 'Cancel');
    close.type = 'button';
    bar.appendChild(label);
    bar.appendChild(close);
    var inner = el('div', 'xp-stage');
    overlay.appendChild(bar);
    overlay.appendChild(inner);
    document.body.appendChild(overlay);

    var stage = el('div', 'xp-doc');
    stage.id = 'xp-doc-stage';
    inner.appendChild(stage);
    var pages = [];

    var cancelled = false;
    close.addEventListener('click', function () {
      cancelled = true;
      cleanup();
    });
    function cleanup() {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (stage.parentNode) stage.parentNode.removeChild(stage);
    }

    var jsPDF = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
    var pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
    var company = result.company || {};
    var name = company.canonical_name || (result.request && result.request.company) || 'Company';
    pdf.setProperties({
      title: 'Company X-Ray — ' + name,
      subject: 'Salary and company intelligence',
      author: BRAND,
      creator: 'Company X-Ray',
      keywords: 'salary benchmark, public evidence, ' + name
    });

    function preloadLogo() {
      return new Promise(function (res) {
        var im = new Image();
        im.onload = function () { res(); };
        im.onerror = function () { res(); };
        im.src = LOGO;
      });
    }
    var MM = 210 / PAGE_W;

    var i = 0;
    function next() {
      if (cancelled) return Promise.resolve(null);
      if (i >= pages.length) {
        var file = 'Company-X-Ray_' + slug(name) + '_' + isoToday() + '.pdf';
        pdf.save(file);
        cleanup();
        return Promise.resolve(file);
      }
      var page = pages[i];
      label.textContent = 'Rendering page ' + (i + 1) + ' of ' + pages.length + '…';
      return window.htmlToImage.toCanvas(page, {
        width: PAGE_W, height: PAGE_H, pixelRatio: 2, backgroundColor: '#ffffff', cacheBust: false
      }).then(function (canvas) {
        if (cancelled) return null;
        var img = canvas.toDataURL('image/jpeg', 0.92);
        if (i > 0) pdf.addPage();
        pdf.addImage(img, 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
        /* keep the links clickable on top of the raster page */
        try {
          var pr = page.getBoundingClientRect();
          var anchors = page.querySelectorAll('a[href^="http"]');
          for (var k = 0; k < anchors.length; k++) {
            var a = anchors[k], r = a.getBoundingClientRect();
            if (!r.width || !r.height) continue;
            pdf.link((r.left - pr.left) * MM, (r.top - pr.top) * MM, r.width * MM, r.height * MM,
              { url: a.getAttribute('href') });
          }
        } catch (e) { /* links are a bonus, never a blocker */ }
        i++;
        return new Promise(function (r) { setTimeout(function () { r(next()); }, 16); });
      });
    }

    /* the logo must be loaded before the pages are measured, or the header grows after packing and clips the last row */
    var fontsReady = (document.fonts && document.fonts.ready) ? document.fonts.ready.catch(function () {}) : Promise.resolve();
    return Promise.all([preloadLogo(), fontsReady]).then(function () {
      build(result, stage, opts);
      pages = Array.prototype.slice.call(stage.querySelectorAll('.xp-page'));
      return next();
    }).then(function (file) {
      if (!file) { cleanup(); return null; }
      return file;
    }).catch(function (e) {
      cleanup();
      throw e;
    });
  }

  window.XRayPdf = { generate: generate, build: build, pageTexts: pageTexts };
})();
