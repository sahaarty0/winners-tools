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

  var STATE = { result: null, roles: [], results: {}, extra: [], busy: false, chips: [], rows: {}, gen: 0, timer: null, fellBack: false, note: '' };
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
  /* 1. Source & Confidence card                                         */
  /* ------------------------------------------------------------------ */
  function confChip(score) {
    if (score === null || score === undefined || score === '') {
      return el('span', 'xp-conf none', 'Not scored');
    }
    var n = Math.max(0, Math.min(100, Number(score)));
    var level = n >= 80 ? 'High' : n >= 60 ? 'Moderate' : 'Low';
    return el('span', 'xp-conf ' + (n >= 60 ? 'scored' : 'moderate'), n + '% · ' + level);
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

  function evidenceCard(m) {
    var card = el('article', 'card full xp-ev');
    card.id = 'xp-evidence';

    var head = el('div', 'xp-ev-head');
    head.appendChild(el('div', 'xp-ev-title', 'Source & Confidence'));
    var status = el('span', 'badge na', 'Evidence audit');
    head.appendChild(status);
    card.appendChild(head);

    /* summary pills */
    var sum = el('div', 'xp-ev-sum');
    var verification = String(m.salary.source_verification || 'UNVERIFIED').replace(/_/g, ' ');
    var vPill = el('span', 'xp-pill warn', verification);
    sum.appendChild(vPill);
    sum.appendChild(el('span', 'xp-pill', m.sources.length + (m.sources.length === 1 ? ' source' : ' sources')));
    sum.appendChild(el('span', 'xp-pill' + (m.dated.length ? '' : ' warn'),
      m.dated.length + ' with a publication date'));
    sum.appendChild(el('span', 'xp-pill' + (m.pageVerified.length ? ' ok' : ' warn'),
      m.pageVerified.length + ' source page checked'));
    if (m.salary.evidence_grade) {
      sum.appendChild(el('span', 'xp-pill', String(m.salary.evidence_grade).replace(/_/g, ' ')));
    }
    card.appendChild(sum);

    /* rows */
    var rows = el('div', 'xp-rows');

    /* company identity */
    var companyRow = el('div', 'xp-row');
    var cTop = el('div', 'xp-row-top');
    cTop.appendChild(el('div', 'xp-row-name', 'Company identity'));
    cTop.appendChild(confChip(m.company.confidence_score));
    companyRow.appendChild(cTop);
    var cText = 'Status ' + (m.company.identity_status || 'UNVERIFIED') + '. ';
    cText += m.company.notes || 'Identity was not verified against a company-owned source.';
    companyRow.appendChild(el('div', 'xp-row-text', cText));
    if (m.companyEvidence.length) {
      companyRow.appendChild(chipsFor(m.companyEvidence));
    }
    rows.appendChild(companyRow);

    /* salary */
    var salaryRow = el('div', 'xp-row');
    var sTop = el('div', 'xp-row-top');
    sTop.appendChild(el('div', 'xp-row-name', 'Pay ranges'));
    sTop.appendChild(confChip(m.salary.confidence_score));
    salaryRow.appendChild(sTop);
    var bench = m.benchmark;
    var sBits = [];
    if (bench && (bench.label || bench.matched_title)) {
      sBits.push('Ranges come from the ' + (bench.label || 'Winners Market Benchmark') +
        (bench.matched_title ? ' (matched title ' + bench.matched_title + (bench.experience_band ? ', ' + bench.experience_band + ' level' : '') + ')' : '') +
        '. It is an internal benchmark, not a public salary survey.');
    }
    sBits.push(m.mentions.length + ' published public mention' + (m.mentions.length === 1 ? '' : 's') +
      ', ' + m.pageVerified.length + ' of them checked on the live source page.');
    var rej = m.audit.rejected_count || m.audit.excluded_count;
    if (rej) {
      var reasons = m.audit.reason_counts || {};
      var rTxt = Object.keys(reasons).map(function (k) {
        return reasons[k] + ' ' + String(k).toLowerCase().replace(/_/g, ' ');
      }).slice(0, 4).join(' · ');
      sBits.push(rej + ' extracted figure' + (rej === 1 ? '' : 's') + ' rejected by the audit' + (rTxt ? ' (' + rTxt + ')' : '') + '.');
    }
    salaryRow.appendChild(el('div', 'xp-row-text', sBits.join(' ')));
    var salaryChips = m.mentions.map(function (x) {
      return m.byUrl[String(x.source_url || '').toLowerCase().replace(/\/$/, '')] || null;
    }).filter(Boolean);
    if (salaryChips.length) salaryRow.appendChild(chipsFor(salaryChips));
    rows.appendChild(salaryRow);

    /* feedback */
    var fbRow = el('div', 'xp-row');
    var fTop = el('div', 'xp-row-top');
    fTop.appendChild(el('div', 'xp-row-name', 'Employee sentiment'));
    fTop.appendChild(confChip(m.feedback.confidence_score));
    fbRow.appendChild(fTop);
    var fbText = String(m.feedback.status || 'INSUFFICIENT').replace(/_/g, ' ').toLowerCase();
    var lim = Array.isArray(m.feedback.limitations) ? m.feedback.limitations : [];
    var fbLine = lim[0] || 'No public employee-review evidence was found for this company.';
    fbLine = fbLine.charAt(0).toUpperCase() + fbLine.slice(1);
    fbRow.appendChild(el('div', 'xp-row-text',
      lim.length ? fbLine : 'Status ' + fbText + '. ' + fbLine));
    rows.appendChild(fbRow);

    card.appendChild(rows);

    /* audit footnote */
    var foot = el('div', 'xp-audit');
    var a = m.audit || {};
    var parts = [];
    if (a.extracted_count != null) parts.push('<b>' + a.extracted_count + '</b> salary figures extracted');
    if (a.observed_count != null) parts.push('<b>' + a.observed_count + '</b> kept as context');
    if (rej) parts.push('<b>' + rej + '</b> rejected');
    var span = m.salary.source_date_span || {};
    parts.push('source dates: ' + (span.earliest || span.latest
      ? (fmtDate(span.earliest) || '?') + ' → ' + (fmtDate(span.latest) || '?')
      : '<b>none published</b>'));
    foot.innerHTML = parts.join(' · ') +
      (a.verification_limit ? '<br>' + esc(a.verification_limit) : '');
    card.appendChild(foot);

    return card;
  }

  /* ------------------------------------------------------------------ */
  /* 2. inline provenance on the existing cards                          */
  /* ------------------------------------------------------------------ */
  function fixNullConfidenceCards(m) {
    var pairs = [
      ['companyConfidence', 'companyConfidenceBar', m.company.confidence_score],
      ['salaryConfidence', 'salaryConfidenceBar', m.salary.confidence_score],
      ['feedbackConfidence', 'feedbackConfidenceBar', m.feedback.confidence_score]
    ];
    pairs.forEach(function (p) {
      if (p[2] !== null && p[2] !== undefined && p[2] !== '') return;
      var txt = document.getElementById(p[0]);
      if (!txt) return;
      txt.textContent = 'Not scored';
      txt.style.color = '#747d88';
      var bar = document.getElementById(p[1]);
      if (bar) {
        bar.style.width = '0%';
        if (bar.parentNode) bar.parentNode.style.display = 'none';
      }
    });
  }

  function provenanceInSnapshot(m) {
    var card = document.getElementById('companyName');
    if (!card) return;
    var article = card.closest('article');
    if (!article || article.querySelector('.xp-prov')) return;
    var p = el('div', 'xp-prov');
    var status = m.company.identity_status || 'UNVERIFIED';
    p.appendChild(document.createTextNode('Identity ' + status + ' · '));
    p.appendChild(el('b', '', (m.companyEvidence.length || 0) + ' source' +
      (m.companyEvidence.length === 1 ? '' : 's') + ' referenced'));
    p.appendChild(document.createTextNode(' · confidence ' +
      (m.company.confidence_score == null ? 'not scored by the server' : m.company.confidence_score + '%')));
    article.appendChild(p);
    if (m.companyEvidence.length) article.appendChild(chipsFor(m.companyEvidence));
  }

  function provenanceInSalary(m) {
    var host = document.getElementById('salaryContext');
    if (!host) return;
    var article = host.closest('article');
    if (!article || article.querySelector('.xp-prov')) return;

    /* mark the benchmark figure as an estimate */
    var heroLabel = article.querySelector('.salary-hero-label');
    if (heroLabel && !heroLabel.querySelector('.xp-tag')) {
      heroLabel.appendChild(el('span', 'xp-tag', 'ESTIMATED'));
    }

    var p = el('div', 'xp-prov');
    var bench = m.benchmark || {};
    p.appendChild(el('b', '', 'Source of these ranges: '));
    p.appendChild(document.createTextNode(
      (bench.label || 'Winners Market Benchmark') +
      (bench.matched_title ? ' · matched title ' + bench.matched_title : '') +
      (bench.experience_band ? ' · ' + bench.experience_band + ' level' : '') +
      '. It is an internal benchmark, not a public survey. Figures are marked ESTIMATED until a public source confirms them.'));
    article.appendChild(p);

  }

  function provenanceInFeedback(m) {
    var block = document.getElementById('feedbackConfidenceBlock');
    if (!block) return;
    var val = document.getElementById('feedbackConfidence');
    if (val && m.feedback.confidence_score == null) {
      val.textContent = 'Not scored';
      var bar = document.getElementById('feedbackConfidenceBar');
      if (bar) { bar.style.width = '0%'; bar.style.background = 'transparent'; }
      var card = block.closest('article');
      if (card && !card.querySelector('.xp-prov')) {
        var p = el('div', 'xp-prov');
        p.appendChild(el('b', '', 'Why not scored: '));
        p.appendChild(document.createTextNode(
          (Array.isArray(m.feedback.limitations) && m.feedback.limitations[0]) ||
          'No public employee-review evidence was found, so no confidence can be attached to this section.'));
        card.appendChild(p);
      }
    }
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
      .then(function () { return window.XRayPdf.generate(STATE.result, { roles: comparisonRows(), pending: pendingCount() }); })
      .then(function (name) { toast('PDF ready: ' + name); })
      .catch(function (e) {
        console.error('[xray-pro] pdf', e);
        toast('PDF export failed: ' + (e && e.message ? e.message : 'unknown error'), true);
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
    var t = m.salary.salary_tiers || {};
    if (t.local) L.push('Salary (monthly NET, internal benchmark): SMEs ' + money(t.local.min) + ' – ' + money(t.local.max) +
      (t.mid ? ' · Mid-size ' + money(t.mid.min) + ' – ' + money(t.mid.max) : '') +
      (t.large ? ' · Large ' + money(t.large.min) + ' – ' + money(t.large.max) + ' gross' : ''));
    if (m.mentions.length) {
      L.push('Public mentions: ' + m.mentions.map(function (x) {
        return money(x.monthly_min) + ' – ' + money(x.monthly_max) + (x.publication_date ? ' (' + fmtDate(x.publication_date) + ')' : '');
      }).join(' · '));
    }
    L.push('Employee feedback: ' + String(m.feedback.status || 'INSUFFICIENT').replace(/_/g, ' ').toLowerCase());
    L.push('Confidence: salary ' + (m.salary.confidence_score == null ? 'not scored' : m.salary.confidence_score + '%') +
      ' · identity ' + (m.company.confidence_score == null ? 'not scored' : m.company.confidence_score + '%') +
      ' · feedback ' + (m.feedback.confidence_score == null ? 'not scored' : m.feedback.confidence_score + '%'));
    L.push('Evidence: ' + m.sources.length + ' sources · ' + m.dated.length + ' dated · ' +
      String(m.salary.source_verification || '').replace(/_/g, ' ').toLowerCase());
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
  var MAX_ROLES = 4;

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
            resolve({ ok: false, error: { code: 'CALL_FAILED', message: String(e && e.message || e || 'Request failed') } });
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
    var s = rep.salary || {};
    setRow(role, { state: 'done', range: rangeText(s.most_probable_offer, s.currency) });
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
    setRow(role, { state: 'running', since: Date.now(), message: '' });
    runOne(role, gen);   /* never automatic; switches to a one-role job only if the backend says so */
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

  function cancelRun() {
    STATE.gen++;
    if (STATE.timer) { clearTimeout(STATE.timer); STATE.timer = null; }
    STATE.busy = false; STATE.rows = {}; STATE.fellBack = false; STATE.note = '';
    removeStatus();
  }

  function pendingCount() {
    return STATE.extra.filter(function (r) {
      var s = STATE.rows[r] && STATE.rows[r].state;
      return s && s !== 'done' && s !== 'failed';
    }).length;
  }

  function comparisonRows() {
    var rows = [];
    STATE.roles.forEach(function (role, i) {
      var r = STATE.results[role];
      if (!r) return;
      if (r.success !== true) {
        rows.push({ role: role, primary: i === 0, failed: true, why: r.message || 'Research failed.' });
        return;
      }
      var s = r.salary || {};
      var mentions = (s.presentation && Array.isArray(s.presentation.published_salary_mentions))
        ? s.presentation.published_salary_mentions : [];
      rows.push({
        role: role, primary: i === 0,
        range: rangeText(s.most_probable_offer, s.currency),
        annual: annualText(s.most_probable_offer, s.currency),
        basis: (s.most_probable_offer && s.most_probable_offer.pay_basis_label) || '',
        mentions: mentions.length,
        checked: mentions.filter(function (m) { return m && m.current_source_page_verified; }).length,
        conf: s.confidence_score,
        sources: (r.sources || []).length,
        feedback: String((r.feedback && r.feedback.status) || '').replace(/_/g, ' ').toLowerCase()
      });
    });
    return rows;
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
      'Every role was researched separately against the same company, city and sector. Ranges are the Winners ' +
      'Market Benchmark for each matched title (ESTIMATED, internal benchmark). Public mentions are counted, not merged.'));

    var table = el('table', 'xp-compare-t');
    var thead = el('thead'), tr = el('tr');
    ['Role', 'Monthly range', 'Annual', 'Public mentions', 'Confidence', 'Sources'].forEach(function (h) {
      tr.appendChild(el('th', '', h));
    });
    thead.appendChild(tr);
    table.appendChild(thead);
    var tb = el('tbody');
    rows.forEach(function (r) {
      var row = el('tr');
      var name = el('td', 'xp-compare-role');
      name.appendChild(el('span', '', r.role));
      if (r.primary) name.appendChild(el('span', 'xp-tag', 'PRIMARY'));
      row.appendChild(name);
      if (r.failed) {
        var td = el('td', '', r.why);
        td.colSpan = 5;
        td.className = 'xp-compare-fail';
        row.appendChild(td);
      } else {
        row.appendChild(el('td', 'num', r.range + (r.basis ? ' · ' + r.basis : '')));
        row.appendChild(el('td', 'num', r.annual));
        row.appendChild(el('td', 'num', r.mentions + (r.checked ? ' (' + r.checked + ' checked)' : '')));
        row.appendChild(el('td', 'num', r.conf == null ? 'Not scored' : r.conf + '%'));
        row.appendChild(el('td', 'num', String(r.sources)));
      }
      tb.appendChild(row);
    });
    table.appendChild(tb);
    card.appendChild(table);
    card.appendChild(el('div', 'xp-audit',
      'A role with no public mention still gets a benchmark range; it is an estimate for that title, not evidence about this employer.'));
    grid.insertBefore(card, grid.children[1] || null);
  }

  /* ------------------------------------------------------------------ */
  /* 5. run                                                              */
  /* ------------------------------------------------------------------ */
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

    var grid = document.querySelector('#results .grid');
    if (grid) {
      var card = evidenceCard(m);
      grid.insertBefore(card, grid.firstChild);
    }
    toolbar();
    fixNullConfidenceCards(m);
    provenanceInSnapshot(m);
    provenanceInSalary(m);
    provenanceInFeedback(m);
    datesInSources(m);
    if (STATE.extra.length && !STATE.busy) runExtraRoles();
    else renderComparison();
  }

  function hook() {
    if (typeof window.renderResult !== 'function') { setTimeout(hook, 120); return; }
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
      try { enhance(result); } catch (e) { console.error('[xray-pro] enhance failed', e); }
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
    rolesUI();
    window.XRayPro = { enhance: enhance, summary: summaryText, exportPdf: exportPdf, roles: roleList, normalize: normalize, pending: pendingCount };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', hook);
  } else {
    hook();
  }
})();
