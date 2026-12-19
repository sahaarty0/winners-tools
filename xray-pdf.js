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
  var DISCLAIMER = 'Public sources only. Ranges marked ESTIMATED come from the Winners Market Benchmark ' +
    '(an internal benchmark, not a public salary survey). Published mentions are individual observations, ' +
    'not a survey. Verify every figure before using it in an offer or a decision.';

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
      this.page();
      this.cur.body.appendChild(unit);
    }
    if (keepWithNext) unit.setAttribute('data-keep', '1');
    return unit;
  };
  Packer.prototype.finish = function () {
    /* avoid an orphan heading at the bottom of a page */
    for (var i = 0; i < this.pages.length - 1; i++) {
      var body = this.pages[i].body;
      var last = body.lastElementChild;
      if (last && last.getAttribute('data-keep')) {
        body.removeChild(last);
        this.pages[i + 1].body.insertBefore(last, this.pages[i + 1].body.firstChild);
      }
    }
    var total = this.pages.length;
    this.pages.forEach(function (p, i) {
      p.rf.textContent = 'Page ' + (i + 1) + ' of ' + total;
    });
  };

  /* ---------------- document ---------------- */
  function build(result, stage, opts) {
    var company = result.company || {};
    var salary = result.salary || {};
    var feedback = result.feedback || {};
    var req = result.request || {};
    var research = result.research || {};
    var roleRows = (opts && Array.isArray(opts.roles)) ? opts.roles : [];
    var sources = Array.isArray(result.sources) ? result.sources : [];
    var pres = salary.presentation || {};
    var audit = salary.evidence_audit || {};
    var mentions = Array.isArray(pres.published_salary_mentions) ? pres.published_salary_mentions : [];
    var tiers = salary.salary_tiers || {};
    var cur = salary.currency || 'EGP';
    var companyName = company.canonical_name || req.company || 'Company';
    var byId = {};
    sources.forEach(function (s) { if (s && s.id != null) byId[s.id] = s; });

    if (!stage) {
      stage = el('div', 'xp-doc');
      stage.id = 'xp-doc-stage';
    }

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
      [req.jobTitle, [req.city, req.country].filter(Boolean).join(', ')].filter(Boolean).join(' · ') || 'Salary & employee-feedback intelligence'));
    cover.appendChild(band);

    var main = el('div', 'xp-cover-main');
    main.appendChild(el('div', 'xp-cover-sub', 'Evidence & Confidence Report'));
    var facts = el('div', 'xp-cover-facts');
    function fact(k, v) {
      var f = el('div', 'xp-fact');
      f.appendChild(el('div', 'k', k));
      f.appendChild(el('div', 'v', v || '—'));
      return f;
    }
    facts.appendChild(fact('Prepared by', BRAND));
    facts.appendChild(fact('Generated', niceDate(new Date())));
    facts.appendChild(fact('Sector', req.sector || company.industry || 'Not stated'));
    facts.appendChild(fact('Location', [req.city, req.country].filter(Boolean).join(', ') || company.main_location || '—'));
    facts.appendChild(fact('Experience level', req.experienceLevel || salary.inferred_seniority || '—'));
    facts.appendChild(fact('Research depth', (research.depth || req.depth || '—') + (research.searchesExecuted ? ' · ' + research.searchesExecuted + ' searches' : '')));
    facts.appendChild(fact('Sources analysed', sources.length + (sources.length === 1 ? ' source' : ' sources')));
    facts.appendChild(fact('Report id', 'XRAY-' + slug(companyName).toUpperCase().slice(0, 14) + '-' + isoToday().replace(/-/g, '')));
    main.appendChild(facts);
    var toc = el('div', 'xp-cover-toc');
    toc.appendChild(el('div', 'xp-cover-sub', 'Contents'));
    var tocGrid = el('div', 'xp-toc-grid');
    ['01  Executive summary', '02  Evidence & confidence', '03  Salary intelligence',
     '04  Published public salary mentions', '05  Employee feedback & benefits', '06  Sources & methodology']
      .forEach(function (t) { tocGrid.appendChild(el('div', 'xp-toc-item', t)); });
    toc.appendChild(tocGrid);
    main.appendChild(toc);
    var glance = el('div', 'xp-cover-glance');
    glance.appendChild(kpi('Probable offer (ESTIMATED)', rangeText(salary.most_probable_offer, cur),
      annual(salary.most_probable_offer, cur)));
    glance.appendChild(kpi('Evidence', sources.length + ' sources',
      sources.filter(function (x) { return !!x.date; }).length + ' with a publication date'));
    glance.appendChild(kpi('Employee feedback', cap(clean(feedback.overall_signal || 'insufficient')),
      'public employee-review evidence'));
    main.appendChild(glance);
    var coverNote = el('div', 'xp-cover-note');
    coverNote.appendChild(el('b', '', 'How to read this report. '));
    coverNote.appendChild(document.createTextNode(
      'Every figure is either linked to the public source it came from, with its publication date, or marked ESTIMATED ' +
      'because it comes from the Winners internal benchmark. Sections the tool could not evidence are labelled ' +
      '"not scored" instead of being given a confidence number.'));
    main.appendChild(coverNote);
    cover.appendChild(main);
    stage.appendChild(cover);

    var pack = new Packer(stage, { short: companyName });

    /* ---------- 1. executive summary ---------- */
    var s1 = el('div', 'xp-sec');
    s1.appendChild(secTitle('Executive summary'));
    s1.appendChild(el('p', 'xp-lead',
      'This report summarises what public sources say about pay and employee experience at ' + companyName +
      ' for the role of ' + (req.jobTitle || 'the selected role') +
      (req.city ? ' in ' + req.city : '') + '. It is built from ' + sources.length +
      ' public search results collected on ' + niceDate(new Date()) + '.'));
    var kpis = el('div', 'xp-kpis');
    kpis.appendChild(kpi('Probable offer',
      rangeText(salary.most_probable_offer, cur),
      annual(salary.most_probable_offer, cur) + ' · ' + (salary.most_probable_offer && salary.most_probable_offer.pay_basis_label || 'NET')));
    kpis.appendChild(kpi('Public evidence',
      sources.length + ' sources',
      sources.filter(function (s) { return !!s.date; }).length + ' with a publication date'));
    kpis.appendChild(kpi('Employee feedback',
      String(feedback.overall_signal || 'INSUFFICIENT').replace(/_/g, ' '),
      clean(feedback.status || 'insufficient public feedback')));
    s1.appendChild(kpis);
    pack.add(s1);

    /* ---------- 2. evidence & confidence ---------- */
    var s2 = el('div', 'xp-sec');
    s2.appendChild(secTitle('Evidence & confidence'));
    s2.appendChild(el('p', 'xp-lead',
      'Confidence is reported exactly as the tool scored it. Where the server returned no score, the section says ' +
      '"not scored" and shows the evidence that is actually behind it, so a blank section is never mistaken for a weak number.'));
    var evRows = [];
    var companyEvidence = (Array.isArray(company.evidence_ids) ? company.evidence_ids : [])
      .map(function (id) { return byId[id]; }).filter(Boolean);
    evRows.push([
      'Company identity',
      company.confidence_score == null ? badge('Not scored', 'na') : badge(company.confidence_score + '%', company.confidence_score >= 60 ? 'ok' : 'warn'),
      (company.identity_status || 'UNVERIFIED') + ' · ' + (company.notes || 'identity not verified against a company source'),
      companyEvidence.slice(0, 10).map(function (s) { return 'S' + s.id; }).join(', ') || '—'
    ]);
    var rejected = audit.rejected_count || audit.excluded_count || 0;
    evRows.push([
      'Salary intelligence',
      salary.confidence_score == null ? badge('Not scored', 'na') : badge(salary.confidence_score + '%', salary.confidence_score >= 60 ? 'ok' : 'warn'),
      (salary.winners_benchmark && salary.winners_benchmark.label ? salary.winners_benchmark.label + ' (internal benchmark) + ' : '') +
        mentions.length + ' published public mention' + (mentions.length === 1 ? '' : 's') +
        (rejected ? ' · ' + rejected + ' extracted figure' + (rejected === 1 ? '' : 's') + ' rejected by the audit' : ''),
      mentions.map(function (m) { return 'S' + (m.evidence_id || '?'); }).join(', ') || '—'
    ]);
    evRows.push([
      'Employee feedback',
      feedback.confidence_score == null ? badge('Not scored', 'na') : badge(feedback.confidence_score + '%', feedback.confidence_score >= 60 ? 'ok' : 'warn'),
      (feedback.limitations && feedback.limitations[0]) ? cap(feedback.limitations[0]) : cap(clean(feedback.status || 'insufficient')),
      '—'
    ]);
    s2.appendChild(table(['Section', 'Server confidence', 'Evidence behind it', 'Sources'], evRows));
    pack.add(s2);

    /* ---------- 3. what was asked ---------- */
    var s3 = el('div', 'xp-sec');
    s3.appendChild(secTitle('What was asked, and how it was researched'));
    s3.appendChild(table(['Input', 'Value'], [
      ['Company', companyName],
      ['Target role', req.jobTitle || '—'],
      ['Sector', req.sector || '—'],
      ['Location', [req.city, req.country].filter(Boolean).join(', ') || '—'],
      ['Experience level', req.experienceLevel || salary.inferred_seniority || '—'],
      ['Research depth', research.depth || req.depth || '—'],
      ['Searches executed', research.searchesExecuted != null ? String(research.searchesExecuted) : '—'],
      ['Unique evidence items', research.uniqueEvidenceItems != null ? String(research.uniqueEvidenceItems) : String(sources.length)],
      ['Verification level', String(salary.source_verification || 'unverified').replace(/_/g, ' ').toLowerCase()],
      ['Run time', research.durationSeconds != null ? research.durationSeconds + ' seconds' : '—']
    ]));
    pack.add(s3);

    /* ---------- 3b. role comparison (only when more than one role) ---------- */
    if (roleRows.length > 1) {
      pack.page();
      var sc = el('div', 'xp-sec');
      sc.appendChild(secTitle('Role comparison'));
      sc.appendChild(el('p', 'xp-lead',
        'Each role was researched separately against the same company, city, sector and experience level. ' +
        'The ranges are the Winners Market Benchmark for each matched title and are ESTIMATED. Public mentions are ' +
        'counted per role, never merged into one figure.'));
      if (opts && opts.pending > 0) sc.appendChild(el('p', 'xp-lead',
        opts.pending + ' additional role(s) were still running when this PDF was created and are not included.'));
      var crows = roleRows.map(function (r) {
        if (!r || r.failed) {
          return [r && r.role || 'Role', badge('Research failed', 'bad'), r && r.why || '', '', '', '', ''];
        }
        return [
          r.role + (r.primary ? ' (primary)' : ''),
          r.range, r.annual, r.basis || '',
          String(r.mentions) + (r.checked ? ' (' + r.checked + ' checked)' : ''),
          r.conf == null ? badge('Not scored', 'na') : badge(r.conf + '%', r.conf >= 60 ? 'ok' : 'warn'),
          String(r.sources)
        ];
      });
      sc.appendChild(table(['Role', 'Monthly range', 'Annual', 'Pay basis', 'Public mentions', 'Confidence', 'Sources'], crows));
      sc.appendChild(el('p', 'xp-lead',
        'A role with no public mention still gets a benchmark range. That range is an estimate for the title, ' +
        'not evidence about this employer.'));
      pack.add(sc);
    }

    /* ---------- 4. salary ---------- */
    var s4 = el('div', 'xp-sec');
    s4.appendChild(secTitle('Salary intelligence'));
    s4.appendChild(el('p', 'xp-lead',
      'Ranges below are the Winners Market Benchmark for the matched title, adjusted for the local market and the sector. ' +
      'They are ESTIMATED: an internal benchmark, not a public survey of this employer. Public mentions are shown separately, ' +
      'each with its own source and date.'));
    var salKpis = el('div', 'xp-kpis');
    salKpis.appendChild(kpi('Probable offer', rangeText(salary.most_probable_offer, cur), annual(salary.most_probable_offer, cur)));
    salKpis.appendChild(kpi('Strong candidate', rangeText(salary.strong_candidate_range, cur),
      salary.strong_candidate_range && salary.strong_candidate_range.tier || ''));
    salKpis.appendChild(kpi('Confirmed company salary',
      salary.confirmed_company_salary && salary.confirmed_company_salary.available ? rangeText(salary.confirmed_company_salary, cur) : 'Not disclosed',
      'publicly disclosed company evidence only'));
    s4.appendChild(salKpis);
    s4.appendChild(el('div', '', '')).style.height = '10px';
    var tierRows = [];
    [['local', 'SMEs & local companies'], ['mid', 'Mid-size companies'], ['large', 'Large & multinational (gross)'],
     ['large_net', 'Large & multinational (net equivalent)']].forEach(function (pair) {
      var t = tiers[pair[0]];
      if (!t) return;
      tierRows.push([pair[1], rangeText(t, cur), annual(t, cur), (t.pay_basis_label || '—')]);
    });
    if (salary.market_range) {
      tierRows.push(['Local market range (used for the offer)',
        rangeText(salary.market_range, cur), annual(salary.market_range, cur),
        salary.market_range.pay_basis_label || '—']);
    }
    s4.appendChild(table(['Tier', 'Monthly', 'Annual', 'Pay basis'], tierRows));
    var bench = salary.winners_benchmark || {};
    if (bench.matched_title) {
      s4.appendChild(el('p', 'xp-lead',
        'Benchmark basis: matched title "' + bench.matched_title + '"' +
        (bench.experience_band ? ' · ' + bench.experience_band + ' level' : '') +
        (bench.sector ? ' · sector ' + bench.sector : '') +
        (bench.public_signals ? ' · ' + bench.public_signals + ' public signal(s) in the benchmark' : '') + '.'));
    }
    var reg = salary.regulatory_context;
    if (reg && reg.amount_egp) {
      var regBox = el('div', 'xp-disc');
      regBox.appendChild(el('b', '', 'Statutory floor: '));
      regBox.appendChild(document.createTextNode(
        (reg.reference || 'Statutory minimum wage') + ' — ' + money(reg.amount_egp, 'EGP') +
        ' per month, effective ' + (reg.effective_date || '—') + '. ' + (reg.note || '')));
      s4.appendChild(regBox);
    }
    pack.add(s4);

    /* ---------- 5. published mentions ---------- */
    var s5 = el('div', 'xp-sec');
    s5.appendChild(secTitle('Published public salary mentions'));
    if (!mentions.length) {
      s5.appendChild(el('p', 'xp-lead', 'No public salary figure passed the evidence audit for this role and location.'));
    } else {
      s5.appendChild(el('p', 'xp-lead',
        'Each line is one public mention, not a survey result. Pay basis is often unstated, so these figures are shown ' +
        'for context and are not mixed into the range above.'));
      var mRows = mentions.map(function (m) {
        return [
          money(m.monthly_min, m.currency) + ' – ' + money(m.monthly_max, m.currency) + ' / month',
          m.source_title || 'Public source',
          pubDate(m.publication_date),
          m.current_source_page_verified ? badge('Page checked', 'ok') : badge('Page not checked', 'warn')
        ];
      });
      s5.appendChild(table(['Figure', 'Source', 'Published', 'Verification'], mRows));
    }
    if (audit.reason_counts) {
      var rejRows = Object.keys(audit.reason_counts).map(function (k) {
        return [clean(k), String(audit.reason_counts[k])];
      });
      s5.appendChild(el('p', 'xp-lead', 'Figures the audit rejected (so they never reach the range above):'));
      s5.appendChild(table(['Reason', 'Count'], rejRows));
    }
    pack.add(s5);

    /* ---------- 6. feedback ---------- */
    var s6 = el('div', 'xp-sec');
    s6.appendChild(secTitle('Employee feedback'));
    var fbLine = 'Status: ' + cap(clean(feedback.status || 'insufficient')) + '.';
    if (feedback.survey_classification) fbLine += ' ' + cap(clean(feedback.survey_classification)) + '.';
    if (feedback.limitations && feedback.limitations.length) fbLine += ' ' + feedback.limitations.join(' ');
    s6.appendChild(el('p', 'xp-lead', fbLine));
    var cat = feedback.categories || {};
    var catRows = Object.keys(cat).map(function (k) { return [clean(k), clean(cat[k])]; });
    if (catRows.length) s6.appendChild(table(['Dimension', 'Signal'], catRows));
    pack.add(s6);

    /* ---------- 7. benefits ---------- */
    var ben = Array.isArray(salary.benefits) ? salary.benefits : [];
    var s7 = el('div', 'xp-sec');
    s7.appendChild(secTitle('Benefits evidence'));
    if (!ben.length) {
      s7.appendChild(el('p', 'xp-lead', 'No publicly verified benefits were found.'));
    } else {
      s7.appendChild(table(['Benefit', 'Verification', 'Note', 'Sources'], ben.map(function (b) {
        return [b.benefit || '—',
          b.verification === 'CONFIRMED' ? badge('Confirmed', 'ok') : b.verification === 'LIKELY' ? badge('Estimated', 'gold') : badge(b.verification || 'Unverified', 'na'),
          b.note || '—',
          (b.evidence_ids || []).map(function (id) { return 'S' + id; }).join(', ') || '—'];
      })));
    }
    pack.add(s7);

    /* ---------- 8. company snapshot ---------- */
    var s8 = el('div', 'xp-sec');
    s8.appendChild(secTitle('Company snapshot'));
    s8.appendChild(table(['Fact', 'Value', 'Sources'], [
      ['Legal / trading name', companyName, '—'],
      ['Identity status', company.identity_status || 'UNVERIFIED', companyEvidence.slice(0, 6).map(function (s) { return 'S' + s.id; }).join(', ') || '—'],
      ['Industry', company.industry || 'Not publicly verified', '—'],
      ['Company size', company.company_size_range || 'Not publicly verified', '—'],
      ['Main location', company.main_location || company.country || '—', '—'],
      ['Official website', company.official_website || 'Not publicly verified', '—'],
      ['Notes', company.notes || '—', '—']
    ]));
    pack.add(s8);

    /* ---------- 9. sources ---------- */
    var s9head = el('div', 'xp-sec');
    s9head.appendChild(secTitle('Sources'));
    s9head.appendChild(el('p', 'xp-lead',
      'Every source the tool collected, in the order it was used. ' +
      'Dates are publication or update dates reported by the search provider; a missing date means the provider returned none.'));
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

    /* ---------- 10. methodology ---------- */
    var notes = Array.isArray(salary.methodology_notes) ? salary.methodology_notes : [];
    var s10 = el('div', 'xp-sec');
    s10.appendChild(secTitle('Methodology & limits'));
    if (notes.length) {
      var ul = el('ul', 'xp-list');
      notes.filter(function (n) { return String(n || '').trim(); })
        .forEach(function (n) { ul.appendChild(el('li', '', n)); });
      s10.appendChild(ul);
    }
    pack.add(s10);

    var s11 = el('div', 'xp-sec');
    var disc = el('div', 'xp-disc');
    disc.appendChild(el('b', '', 'Disclaimer. '));
    disc.appendChild(document.createTextNode(DISCLAIMER));
    s11.appendChild(disc);
    pack.add(s11);

    pack.finish();
    return stage;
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
    build(result, stage, opts);
    var pages = Array.prototype.slice.call(stage.querySelectorAll('.xp-page'));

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

    return preloadLogo().then(function () { return next(); }).then(function (file) {
      if (!file) { cleanup(); return null; }
      return file;
    }).catch(function (e) {
      cleanup();
      throw e;
    });
  }

  window.XRayPdf = { generate: generate, build: build };
})();
