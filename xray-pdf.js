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

  /* one benchmark section for one report (drawn from the shared model, never computed here) */
  function benchUnits(salary, heading) {
    var units = [];
    var b = XM.benchmark(salary);
    var sec = el('div', 'xp-sec');
    sec.appendChild(secTitle(heading));
    if (!b.available) {
      sec.appendChild(el('p', 'xp-lead', b.message));
      units.push(sec);
    } else {
      sec.appendChild(el('p', 'xp-lead', b.label + ' · ' + (b.cells[0] ? 'monthly net, gross beside it' : '')));
      if (b.notice) sec.appendChild(el('p', 'xp-lead', b.notice));
      if (b.substitution) sec.appendChild(el('p', 'xp-lead', b.substitution));
      units.push(sec);
      b.cells.forEach(function (c) {
        var box = el('div', 'xp-sec');
        var rows = [];
        rows.push(['Segment', c.segLabel + (c.headline ? ' (headline)' : '')]);
        rows.push(['Evidence state', stateBadge(c.state)]);
        if (c.present) {
          rows.push(['Estimated net range', c.medianOnly ? XM.fmt(c.central) + ' EGP (median only)' : XM.rangeStr(c.net) + ' EGP']);
          rows.push(['Central (net)', XM.fmt(c.net && c.net.central) + ' EGP']);
          rows.push(['Gross range', c.medianOnly ? XM.fmt(c.gross && c.gross.central) + ' EGP (median only)' : XM.rangeStr(c.gross) + ' EGP']);
          rows.push(['Data', 'Compiled benchmark data · updated ' + (c.shown || c.vintage)]);
          if (c.levelLine) rows.push(['Level in the source', c.levelLine]);
          if (c.cellLabel) rows.push(['Cell label', c.cellLabel]);
          if (c.countLine) rows.push(['Evidence count', c.countLine + (c.note ? ' · ' + c.note : '')]);
          if (c.evidence) rows.push(['How it was built', 'Vintage: ' + c.vintage + '. ' + c.evidence]);
          c.detail.forEach(function (d) { rows.push(['Detail', d]); });
        } else {
          rows.push(['Figure', c.note || 'No figure for this segment']);
        }
        box.appendChild(table(['Item', 'Value'], rows));
        if (c.sources && c.sources.length) {
          var sl = el('div', 'xp-srcrefs');
          c.sources.forEach(function (x) { sl.appendChild(linkLine(x.url || x)); });
          box.appendChild(sl);
        }
        units.push(box);
      });
      b.absent.forEach(function (a) {
        var box = el('div', 'xp-sec');
        box.appendChild(el('p', 'xp-lead', a.segLabel + ': ' + a.text));
        units.push(box);
      });
      var tail = el('div', 'xp-sec');
      tail.appendChild(el('p', 'xp-lead', b.under));
      tail.appendChild(el('p', 'xp-lead', XM.matchLine(b.match)));
      if (b.disagreement) tail.appendChild(el('p', 'xp-lead', b.disagreement));
      if (b.floor && b.floor.amount_egp) tail.appendChild(el('p', 'xp-lead', 'Statutory floor: ' + XM.fmt(b.floor.amount_egp) + ' EGP per month' + (b.floor.effective_date ? ', effective ' + b.floor.effective_date : '') + '.'));
      units.push(tail);
    }
    /* collected figures, filtered a second time here (D4) */
    var m = XM.passedMentions(salary);
    var rc = XM.rejectedCount(salary);
    var fs = el('div', 'xp-sec');
    fs.appendChild(el('div', 'xp-sub', 'Collected public figures'));
    if (!m.length) fs.appendChild(el('p', 'xp-lead', 'Evidence is insufficient. No collected public figure passed the checks.'));
    else {
      fs.appendChild(table(['Figure', 'Source', 'Published'], m.map(function (x) {
        return [XM.fmt(x.monthly_min) + ' – ' + XM.fmt(x.monthly_max) + ' ' + (x.currency || 'EGP') + ' / month',
          x.source_title || x.source_url || 'Public source', pubDate(x.publication_date)];
      })));
    }
    if (rc > 0) fs.appendChild(el('p', 'xp-lead', rc + (rc === 1 ? ' figure was' : ' figures were') + ' extracted and rejected.'));
    units.push(fs);
    return units;
  }

  /* ---- Outlook 2027 and Market sources (read from xray-market.js; never computed here) ---- */
  function mkData() { return window.XRayMarket || null; }
  function bandTxt(bd) {
    if (!bd) return '—';
    return bd.floor === bd.ceiling ? XM.fmt(bd.central) + ' (median only)' : XM.rangeStr(bd);
  }
  function multTxt(v) { var t = String(v); if (/\.\d$/.test(t)) t += '0'; return '×' + t; }
  function relWord(lo, hi, a, b) {
    if (lo == null || hi == null || a == null || b == null) return '';
    if (lo >= a && hi <= b) return 'inside';
    if (lo > b) return 'above';
    if (hi < a) return 'below';
    return 'overlaps';
  }
  function outlookUnits(salary, role) {
    var mk = mkData(), units = [];
    if (!mk) return units;
    var b = XM.benchmark(salary);
    if (!b.available || !b.match || !b.match.matched_title) return units;
    var data = mk.outlook && mk.outlook[b.match.matched_title];
    if (!data) return units;
    var head = el('div', 'xp-sec');
    head.appendChild(secTitle('Outlook 2027 · ' + role));
    head.appendChild(el('p', 'xp-lead', mk.notes.outlook));
    var rows = [];
    b.cells.concat(b.others || []).forEach(function (c) {
      var o = data[c.seg];
      if (!c.present || !o) return;
      rows.push([c.segLabel, bandTxt(c.net), bandTxt(o.net), bandTxt(o.gross)]);
    });
    if (!rows.length) { head.appendChild(el('p', 'xp-lead', 'No outlook is available for this title in the selected segment.')); units.push(head); return units; }
    head.appendChild(table(['Segment', 'Benchmark now (net)', 'Outlook 2027 (net)', 'Outlook 2027 (gross)'], rows));
    head.appendChild(el('p', 'xp-lead', 'EGP per month. Outlook is the level after 2027 pay reviews, modelled from published pay-movement figures.'));
    units.push(head);
    return units;
  }
  function outlookMethod() {
    var mk = mkData(), units = [];
    if (!mk) return units;
    var box = el('div', 'xp-sec');
    box.appendChild(secTitle('How the outlook was built'));
    var rows = mk.factors.map(function (f) { return [multTxt(f.mult), f.label + '. ' + f.fact + ' Source: ' + f.source + '. ' + f.note]; });
    box.appendChild(table(['Factor', 'Basis'], rows));
    box.appendChild(el('p', 'xp-lead', 'Large and multinational: 2024 survey ' + mk.factors.map(function (f) { return multTxt(f.mult); }).join(' ') + ' = ' + multTxt(mk.chainMultiplier.to2027.toFixed(3)) + '. SME and local: December 2026 ads ' + multTxt(mk.factors[2].mult) + '.'));
    box.appendChild(el('p', 'xp-lead', 'Net is computed from gross with the published table, the same one the benchmark uses. Figures are rounded to whole EGP.'));
    box.appendChild(el('p', 'xp-lead', mk.notes.sme));
    box.appendChild(el('p', 'xp-lead', mk.lockedChain.note));
    units.push(box);
    return units;
  }
  function marketUnits(salary, role) {
    var mk = mkData(), units = [];
    if (!mk) return units;
    var b = XM.benchmark(salary);
    if (!b.available || !b.match || !b.match.matched_title) return units;
    var title = b.match.matched_title;
    var list = (mk.sources && mk.sources[title]) || [];
    var cells = b.cells.concat(b.others || []).filter(function (c) { return c.present && c.gross; });
    var head = el('div', 'xp-sec');
    head.appendChild(secTitle('Market sources · ' + role));
    head.appendChild(el('p', 'xp-lead', 'Other published sources for this title, shown beside the benchmark. They are cross-checks. None of them is used in any band.'));
    if (!list.length) head.appendChild(el('p', 'xp-lead', 'No other published source was found for this title (checked 20 Dec 2026).'));
    units.push(head);
    list.forEach(function (s) {
      var g = s.gross, box = el('div', 'xp-sec');
      var rel = cells.map(function (c) {
        var w = relWord(c.gross.floor, c.gross.ceiling, g.low, g.high);
        return w ? (c.seg === 'sme_local' ? 'SME band ' : 'Large band ') + w : '';
      }).filter(Boolean);
      var rows = [
        ['Source', s.name],
        ['Gross figure', (g.low === g.high ? XM.fmt(g.low) + ' (average)' : XM.fmt(g.low) + ' – ' + XM.fmt(g.high)) + ' EGP'],
        ['Kind · title used', s.kind + ' · ' + s.matched],
        ['Basis', s.basis + (s.sample ? ' ' + s.sample + '.' : '')],
        ['As of', s.asOf]
      ];
      if (rel.length) rows.push(['Benchmark gross against this source', rel.join(' · ')]);
      if (s.caution) rows.push(['Caution', s.caution]);
      rows.push(['Use', s.use]);
      box.appendChild(table(['Item', 'Value'], rows));
      if (s.url) { var sl = el('div', 'xp-srcrefs'); sl.appendChild(linkLine(s.url)); box.appendChild(sl); }
      units.push(box);
    });
    var tail = el('div', 'xp-sec');
    tail.appendChild(el('p', 'xp-lead', mk.notes.paylab));
    units.push(tail);
    return units;
  }
  function movementUnits() {
    var mk = mkData(), units = [];
    if (!mk) return units;
    var box = el('div', 'xp-sec');
    box.appendChild(secTitle('Pay movement sources'));
    var rows = mk.factors.map(function (f) { return [f.label + ' ' + multTxt(f.mult), f.fact + ' Source: ' + f.source + '. ' + f.note + (f.url ? ' ' + f.url : '')]; });
    box.appendChild(table(['Source', 'Detail'], rows));
    box.appendChild(el('p', 'xp-lead', 'Job-level figures from licensed salary surveys are not openly published. JOBMASTER is the one already inside the benchmark.'));
    units.push(box);
    return units;
  }

  function build(result, stage, opts) {
    var company = result.company || {};
    var salary = result.salary || {};
    var feedback = result.feedback || {};
    var req = result.request || {};
    var research = result.research || {};
    var roleRows = (opts && Array.isArray(opts.roles)) ? opts.roles : [];
    var reports = (opts && Array.isArray(opts.reports)) ? opts.reports : [];
    var sources = Array.isArray(result.sources) ? result.sources : [];
    var companyName = company.canonical_name || req.company || 'Company';
    var reportId = 'XRAY-' + slug(companyName).toUpperCase().slice(0, 14) + '-' + isoToday().replace(/-/g, '');
    var multi = roleRows.length > 1;

    if (!stage) { stage = el('div', 'xp-doc'); stage.id = 'xp-doc-stage'; }

    /* ---------- cover ---------- */
    var cover = el('div', 'xp-page xp-cover');
    var band = el('div', 'xp-cover-band');
    var logoBox = el('div', 'xp-cover-logo');
    var logo = el('img'); logo.src = LOGO; logo.alt = 'Winners';
    logoBox.appendChild(logo);
    band.appendChild(logoBox);
    band.appendChild(el('div', 'xp-cover-kicker', 'Company X-Ray'));
    band.appendChild(el('div', 'xp-cover-name', companyName));
    band.appendChild(el('div', 'xp-cover-role',
      (multi ? roleRows.map(function (r) { return r.role; }).join(' · ') : req.jobTitle || 'Salary & employee-feedback intelligence') +
      ([req.city, req.country].filter(Boolean).length ? ' · ' + [req.city, req.country].filter(Boolean).join(', ') : '')));
    cover.appendChild(band);

    var main = el('div', 'xp-cover-main');
    main.appendChild(el('div', 'xp-cover-sub', 'Evidence & Estimated-Range Report'));
    var facts = el('div', 'xp-cover-facts');
    function fact(k, v) {
      var f = el('div', 'xp-fact');
      f.appendChild(el('div', 'k', k));
      f.appendChild(el('div', 'v', v || '—'));
      return f;
    }
    facts.appendChild(fact('Prepared by', BRAND));
    facts.appendChild(fact('Generated', niceDate(new Date())));
    facts.appendChild(fact('Report id', reportId));
    facts.appendChild(fact('Roles in this report', String(multi ? roleRows.length : 1)));
    facts.appendChild(fact('Location', [req.city, req.country].filter(Boolean).join(', ') || '—'));
    facts.appendChild(fact('Sources analysed', sources.length + (sources.length === 1 ? ' source' : ' sources')));
    main.appendChild(facts);

    var toc = el('div', 'xp-cover-toc');
    toc.appendChild(el('div', 'xp-cover-sub', 'Contents'));
    var tocGrid = el('div', 'xp-toc-grid');
    ['01  Company characterisation', '02  ' + (multi ? 'Role comparison' : 'Estimated range'),
     '03  Estimated range by role and segment', '04  Collected public figures']
      .concat(mkData() ? ['05  Outlook 2027 and market sources'] : [])
      .concat([mkData() ? '06  Employee feedback' : '05  Employee feedback', mkData() ? '07  Sources & methodology' : '06  Sources & methodology'])
      .forEach(function (t) { tocGrid.appendChild(el('div', 'xp-toc-item', t)); });
    toc.appendChild(tocGrid);
    main.appendChild(toc);

    var coverNote = el('div', 'xp-cover-note');
    coverNote.appendChild(el('b', '', 'How to read this report. '));
    coverNote.appendChild(document.createTextNode(
      'Every salary range here is an estimate for the job title in a company segment. It is not what this employer pays. ' +
      'Evidence is described in words: Single source, Estimated or Insufficient. The report carries no percentage scores.'));
    main.appendChild(coverNote);
    cover.appendChild(main);
    var cf = el('div', 'xp-pfoot');
    cf.appendChild(el('div', 'lf', DISCLAIMER));
    var crf = el('div', 'rf', '');
    cf.appendChild(crf);
    cover.appendChild(cf);
    stage.appendChild(cover);

    var pack = new Packer(stage, { short: companyName });

    /* ---------- 1. characterisation ---------- */
    var s1 = el('div', 'xp-sec');
    s1.appendChild(secTitle('Company characterisation'));
    s1.appendChild(el('p', 'xp-lead',
      'What public sources say about ' + companyName + '. Size is never inferred from sector, title, salary or website styling. ' +
      'Each attribute shows how far the evidence goes, in words.'));
    s1.appendChild(table(['Attribute', 'Value', 'Status', 'Evidence'], XM.characterisation(company).map(function (c) {
      return [c.label, c.value, c.status, c.evidence + (c.date ? ' · ' + c.date : '')];
    })));
    pack.add(s1);

    /* ---------- 2. comparison (one row per role) ---------- */
    if (multi) {
      var sc = el('div', 'xp-sec');
      sc.appendChild(secTitle('Role comparison'));
      sc.appendChild(el('p', 'xp-lead',
        'One row per role, researched against the same company and city. Ranges are estimates for the title in the segment shown. ' +
        'They are not what this employer pays.'));
      if (opts && opts.pending > 0) sc.appendChild(el('p', 'xp-lead',
        opts.pending + ' additional role(s) were still running when this PDF was created and are shown as still running.'));
      sc.appendChild(table(['Role', 'Segment', 'Estimated range (net)', 'State', 'Title match', 'Public figures', 'Sources'],
        roleRows.map(function (r) {
          if (r.status && r.status !== 'done') {
            var why = r.status === 'failed' ? ('Research failed' + (r.error ? ': ' + r.error : '')) : (r.status + ' – still running');
            return [r.role, '—', why, '—', '—', '—', '—'];
          }
          return [r.role + (r.primary ? ' (primary)' : ''), r.segment, r.range, r.state, r.match, String(r.mentions), String(r.sources)];
        })));
      pack.add(sc);
    }

    /* ---------- 3. estimated range per role ---------- */
    var perRole = reports.length ? reports : [{ role: req.jobTitle || 'Role', report: result }];
    perRole.forEach(function (r) {
      if (!r || !r.report) return;
      var rep = r.report;
      var heading = 'Estimated range · ' + (r.role || (rep.request && rep.request.jobTitle) || 'Role');
      var units = benchUnits(rep.salary || {}, heading);
      units.forEach(function (u, i) { pack.add(u, i === 0); });
    });

    /* ---------- 4. outlook 2027 and market sources ---------- */
    var hasMarket = !!mkData();
    if (hasMarket) {
      perRole.forEach(function (r) {
        if (!r || !r.report) return;
        var rl = r.role || (r.report.request && r.report.request.jobTitle) || 'Role';
        outlookUnits(r.report.salary || {}, rl).forEach(function (u, i) { pack.add(u, i === 0); });
      });
      outlookMethod().forEach(function (u, i) { pack.add(u, i === 0); });
      perRole.forEach(function (r) {
        if (!r || !r.report) return;
        var rl = r.role || (r.report.request && r.report.request.jobTitle) || 'Role';
        marketUnits(r.report.salary || {}, rl).forEach(function (u, i) { pack.add(u, i === 0); });
      });
      movementUnits().forEach(function (u, i) { pack.add(u, i === 0); });
    }

    /* ---------- 5. feedback ---------- */
    var s6 = el('div', 'xp-sec');
    s6.appendChild(secTitle('Employee feedback'));
    var fb = XM.stateOf('feedback', { status: feedback.status, independent: feedback.independent_sources || 0 });
    var fbLine = 'Evidence state: ' + fb + '.';
    if (feedback.limitations && feedback.limitations.length) fbLine += ' ' + feedback.limitations.join(' ');
    s6.appendChild(el('p', 'xp-lead', fbLine));
    var cat = feedback.categories || {};
    var catRows = Object.keys(cat).map(function (k) { return [clean(k), clean(cat[k])]; });
    if (catRows.length && fb !== 'Insufficient') s6.appendChild(table(['Dimension', 'Signal'], catRows));
    pack.add(s6);

    /* ---------- 6. sources ---------- */
    var s9head = el('div', 'xp-sec');
    s9head.appendChild(secTitle('Sources'));
    s9head.appendChild(el('p', 'xp-lead',
      'Every source the tool collected. Dates are the ones the search provider returned; a missing date means none was returned.'));
    pack.add(s9head, true);
    sources.forEach(function (s) {
      var row = el('div', 'xp-srcrow');
      row.appendChild(el('div', 'n', String(s.id).padStart(2, '0')));
      var t = el('div', 't');
      t.appendChild(el('div', 'ti', s.title || s.domain || 'Public source'));
      t.appendChild(el('div', 'me', [s.domain, clean(s.sourceType || 'public source')].filter(Boolean).join(' · ') + ' · ' + (s.url || '')));
      row.appendChild(t);
      row.appendChild(el('div', 'd' + (s.date ? '' : ' missing'), s.date || 'no date'));
      pack.add(row);
    });

    /* ---------- methodology ---------- */
    var s10 = el('div', 'xp-sec');
    s10.appendChild(secTitle('Methodology & limits'));
    var ul = el('ul', 'xp-list');
    ['Salary ranges come from the approved Winners benchmark file, read as given. No figure is recomputed or rounded in this report.',
     'The benchmark describes a job title in a company segment (SME and local, or Large and multinational). It does not describe this employer.',
     'Company pages are not opened by the tool. Characterisation rests on search-result excerpts, so the strongest status it can reach is LIKELY.',
     'The Outlook 2027 section is a modelled scenario built from published pay-movement figures. It is kept apart from the benchmark and changes no benchmark figure.',
     'Market sources are cross-checks shown beside the benchmark. None of them enters any band.',
     'Collected public figures are individual observations. Figures that failed the checks are counted, never shown.']
      .forEach(function (n) { ul.appendChild(el('li', '', n)); });
    s10.appendChild(ul);
    var disc = el('div', 'xp-disc');
    disc.appendChild(el('b', '', 'Disclaimer. '));
    disc.appendChild(document.createTextNode(DISCLAIMER));
    s10.appendChild(disc);
    pack.add(s10);

    pack.finish();
    /* cover page number */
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
      subject: 'Salary & employee-feedback intelligence',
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
