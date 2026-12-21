/* Company X-Ray — interface fixes (v1)
 *
 * Loaded after the tool's own script on /xray. It only changes what the page
 * shows and how it validates input. No API call, no report data, no Apps Script
 * behaviour is touched: every number still comes from the same run.
 *
 * Fixes:
 *   1. Headline salary: one figure when min = max, range on one line otherwise.
 *   2. Temporary error: plain Arabic message + retry that reuses the last input.
 *   3. Target Job Title required before a run.
 *   4. Print / PDF button with a clean print stylesheet + copy-summary button.
 *   5. Monthly/annual toggle also switches the unit notes under the salary rows.
 *   6. Snapshot shows the industry and location the user typed, marked as input,
 *      and the meta line no longer shows the model name.
 */
(function () {
  'use strict';

  if (window.__xrayUiFixes) { return; }
  window.__xrayUiFixes = '1.0';

  var MSG = {
    tempError: 'السيرفر مش بيرد دلوقتي. دي مشكلة مؤقتة مش في بياناتك، جرّب تاني بعد لحظات.',
    tempHint: 'مدخلاتك محفوظة، والزرار ده بيعيد نفس البحث من غير ما تكتب تاني.',
    retry: 'إعادة المحاولة',
    titleTerm: 'Target Job Title is required for Salary Intelligence',
    titleRequired: 'اكتب المسمى الوظيفي الأول، والتقرير من غيره بيطلع «بيانات غير كافية».',
    print: 'طباعة / PDF',
    copy: 'نسخ الملخص',
    copied: 'تم النسخ ✓'
  };

  var TEMP_ERROR = /upstream|unreachable|failed to fetch|network ?error|load failed|unexpected token|is not valid json|json at position|502|503|504|timeout|timed out|aborted|econnreset|socket/i;

  /* ---------- helpers ---------- */

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) { n.className = cls; }
    if (text !== undefined && text !== null) { n.textContent = String(text); }
    return n;
  }

  function byId(id) { return document.getElementById(id); }

  function fieldValue(id) {
    var n = byId(id);
    return n ? String(n.value || '').trim() : '';
  }

  function setField(id, value) {
    var n = byId(id);
    if (n && value !== undefined && value !== null) { n.value = value; }
  }

  function wrap(name, factory) {
    var orig = window[name];
    if (typeof orig !== 'function') { return false; }
    var patched = factory(orig);
    patched.__xrayOrig = orig;
    window[name] = patched;
    return true;
  }

  function num(text) {
    var v = parseFloat(String(text).replace(/,/g, ''));
    return isFinite(v) ? v : null;
  }

  function fmt(v) { return Math.round(v).toLocaleString('en-US'); }

  /* ---------- styles ---------- */

  var CSS = [
    '.salary-main-value{white-space:nowrap;font-size:clamp(15px,4.4vw,33px)}',
    '.salary-row-value{white-space:nowrap}',
    '.xray-ar{direction:rtl;text-align:right;font-family:Cairo,"Segoe UI",Tahoma,sans-serif;font-size:12.5px;line-height:1.9;color:#7d2626}',
    '.xray-ar-hint{display:block;margin-top:4px;font-size:10px;line-height:1.7;color:#9a6a6a;font-family:Cairo,"Segoe UI",Tahoma,sans-serif}',
    '.xray-retry{margin-top:10px;font-family:inherit;font-size:11px;font-weight:800;padding:8px 16px;border-radius:9px;border:0;background:var(--gold);color:#241b00;cursor:pointer}',
    '.xray-retry:hover{filter:brightness(.95)}',
    '.xray-req{display:block;margin-top:5px;direction:rtl;text-align:right;font-family:Cairo,"Segoe UI",Tahoma,sans-serif;font-size:11px;line-height:1.85;color:#912f2f}',
    '.xray-req .xray-term{display:block;direction:ltr;text-align:left;font-family:inherit;font-size:9.5px;font-weight:800;letter-spacing:.2px;color:#8a2f2f;margin-bottom:2px}',
    '.field.invalid input{border-color:#be4040!important;box-shadow:0 0 0 3px rgba(190,64,64,.12)!important}',
    '.xray-star{color:#be4040;font-weight:900}',
    '.xray-input-note{display:block;margin-top:5px;font-size:8.5px;line-height:1.5;color:#737d8e}',
    '.xray-input-note b{color:#a97d17;font-weight:800;font-size:7.5px;letter-spacing:.6px;text-transform:uppercase;margin-right:4px}',
    '.xray-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}',
    '.xray-btn{font-family:inherit;font-size:10px;font-weight:800;letter-spacing:.2px;padding:8px 13px;border-radius:9px;border:1px solid var(--navy);background:var(--navy);color:#fff;cursor:pointer;line-height:1.2;white-space:nowrap}',
    '.xray-btn.alt{background:#fff;color:var(--navy)}',
    '.xray-btn:hover{opacity:.9}',
    '.xray-btn:focus-visible{outline:2px solid var(--gold);outline-offset:2px}',
    '@media (max-width:760px){.report-heading{flex-wrap:wrap;align-items:flex-start}.xray-actions{width:100%;justify-content:flex-start}}',
    '@media print{',
    '  .topbar,.hero,.panel,#loadingPanel,footer,.xray-actions{display:none!important}',
    '  body{background:#fff!important;color:#000!important}',
    '  main.page{padding:0!important;max-width:none!important;margin:0!important}',
    '  #results{display:block!important;margin:0!important}',
    '  .grid{display:block!important}',
    '  .card{box-shadow:none!important;border:1px solid #cfd6e2!important;margin:0 0 10px!important;break-inside:avoid;page-break-inside:avoid}',
    '  .card.full,.card.half{width:auto!important}',
    '  .salary-hero,.card{-webkit-print-color-adjust:exact;print-color-adjust:exact}',
    '  a{text-decoration:none!important}',
    '  .research-meta{color:#444!important}',
    '  @page{margin:12mm}',
    '}'
  ].join('\n');

  function injectStyles() {
    if (byId('xray-ui-fixes-css')) { return; }
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700&display=swap';
    document.head.appendChild(link);
    var style = document.createElement('style');
    style.id = 'xray-ui-fixes-css';
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  /* ---------- 1. headline salary ---------- */

  wrap('salaryRangeText', function (orig) {
    return function (object, currency, period) {
      if (object && object.min !== null && object.max !== null &&
          object.min !== undefined && object.max !== undefined) {
        var lo = Number(object.min);
        var hi = Number(object.max);
        if (isFinite(lo) && isFinite(hi) && lo === hi) {
          var amount = (typeof window.formatNumber === 'function') ? window.formatNumber(lo) : fmt(lo);
          return amount + (currency ? ' ' + currency : '') + ' / ' + (period === 'monthly' ? 'MONTH' : 'YEAR');
        }
      }
      return orig.apply(this, arguments);
    };
  });

  function fitHeadline() {
    var node = byId('probableOffer');
    if (!node) { return; }
    node.style.fontSize = '';
    var size = parseFloat(window.getComputedStyle(node).fontSize) || 23;
    var guard = 0;
    while (node.scrollWidth > node.clientWidth + 1 && size > 13 && guard < 40) {
      size -= 1;
      node.style.fontSize = size + 'px';
      guard += 1;
    }
  }

  /* ---------- 5. unit notes follow the monthly/annual toggle ---------- */

  var CURRENCY = '(?:EGP|USD|EUR|SAR|AED|GBP|QAR|KWD|OMR|BHD|JOD)';

  function convertUnits(text, toAnnual) {
    if (!text) { return text; }
    var rangeRe = new RegExp('(\\d[\\d,]*(?:\\.\\d+)?)(\\s*' + CURRENCY + ')?\\s*[\\u2013\\u2014-]\\s*(\\d[\\d,]*(?:\\.\\d+)?)(\\s*' + CURRENCY + ')?\\s*\\/\\s*month', 'gi');
    var singleRe = new RegExp('(\\d[\\d,]*(?:\\.\\d+)?)(\\s*' + CURRENCY + ')?\\s*\\/\\s*month', 'gi');
    var unit = toAnnual ? 'year' : 'month';
    var out = text.replace(rangeRe, function (m, a, cur1, b, cur2) {
      var lo = num(a);
      var hi = num(b);
      if (lo === null || hi === null) { return m; }
      return fmt(toAnnual ? lo * 12 : lo) + (cur1 || '') + ' – ' + fmt(toAnnual ? hi * 12 : hi) + (cur2 || cur1 || '') + ' / ' + unit;
    });
    out = out.replace(singleRe, function (m, a, cur) {
      var v = num(a);
      if (v === null) { return m; }
      return fmt(toAnnual ? v * 12 : v) + (cur || '') + ' / ' + unit;
    });
    return out;
  }

  function currentView() {
    if (window.__xraySalaryView) { return window.__xraySalaryView; }
    var annual = byId('annualButton');
    return annual && annual.classList.contains('active') ? 'annual' : 'monthly';
  }

  function applyUnits() {
    var toAnnual = currentView() === 'annual';

    var context = byId('salaryContext');
    if (context) {
      var current = String(context.textContent || '');
      var stored = context.getAttribute('data-xray-monthly');
      if (!stored || !stored.trim()) {
        if (current.trim()) {
          context.setAttribute('data-xray-monthly', current);
          stored = current;
        } else {
          stored = null;
        }
      }
      if (stored) {
        var next = toAnnual ? convertUnits(stored, true) : stored;
        if (current !== next) { context.textContent = next; }
      }
    }

    var panel = byId('xray-v34-salary-mentions');
    if (panel) {
      var nodes = panel.querySelectorAll('div');
      for (var i = 0; i < nodes.length; i++) {
        var node = nodes[i];
        if (node.children.length) { continue; }
        var text = String(node.textContent || '');
        if (node.getAttribute('data-xray-monthly') === null) {
          if (!/\/\s*month/i.test(text)) { continue; }
          node.setAttribute('data-xray-monthly', text);
        }
        var original = node.getAttribute('data-xray-monthly') || '';
        var next = toAnnual ? convertUnits(original, true) : original;
        if (node.textContent !== next) { node.textContent = next; }
      }
    }
  }

  wrap('renderSalaryNumbers', function (orig) {
    return function () {
      var context = byId('salaryContext');
      if (context) { context.removeAttribute('data-xray-monthly'); }
      var result = orig.apply(this, arguments);
      try { applyUnits(); } catch (e) { console.warn('X-Ray units:', e); }
      try { fitHeadline(); } catch (e) { console.warn('X-Ray fit:', e); }
      return result;
    };
  });

  wrap('setSalaryView', function (orig) {
    return function (view) {
      window.__xraySalaryView = view;
      var result = orig.apply(this, arguments);
      try { applyUnits(); } catch (e) { console.warn('X-Ray units:', e); }
      try { fitHeadline(); } catch (e) { console.warn('X-Ray fit:', e); }
      return result;
    };
  });

  /* ---------- 6. snapshot: input vs verified, no model name ---------- */

  function annotateInputs() {
    var sector = fieldValue('sector');
    var city = fieldValue('city');
    var country = fieldValue('country');
    var location = [city, country].filter(Boolean).join(', ');

    addInputNote('companyIndustry', sector ? 'Your input: ' + sector : '');
    addInputNote('companyLocation', location ? 'Your input: ' + location : '');
  }

  function addInputNote(id, text) {
    var value = byId(id);
    if (!value) { return; }
    var box = value.parentElement;
    if (!box) { return; }
    var old = box.querySelector('.xray-input-note');
    if (old) { old.parentNode.removeChild(old); }
    if (!text) { return; }
    var note = el('span', 'xray-input-note');
    note.appendChild(el('b', null, 'Your input'));
    note.appendChild(document.createTextNode(text.replace(/^Your input:\s*/, '')));
    box.appendChild(note);
  }

  wrap('renderCompany', function (orig) {
    return function () {
      var result = orig.apply(this, arguments);
      try { annotateInputs(); } catch (e) { console.warn('X-Ray snapshot:', e); }
      return result;
    };
  });

  wrap('renderResearchMeta', function (orig) {
    return function (research) {
      research = research || {};
      var meta = [];
      if (research.durationSeconds !== undefined && research.durationSeconds !== null) {
        meta.push(research.durationSeconds + ' sec');
      }
      if (research.searchesExecuted !== undefined && research.searchesExecuted !== null) {
        meta.push(research.searchesExecuted + ' searches');
      }
      var node = byId('researchMeta');
      if (node) { node.textContent = meta.join(' • '); }
    };
  });

  /* ---------- 3. target job title required ---------- */

  var lastRequest = null;

  function ensureTitleRequiredUI() {
    var input = byId('jobTitle');
    if (!input || input.getAttribute('data-xray-required')) { return; }
    input.setAttribute('data-xray-required', '1');
    input.setAttribute('aria-required', 'true');
    var label = input.parentElement ? input.parentElement.querySelector('label') : null;
    if (label && !label.querySelector('.xray-star')) {
      label.appendChild(el('span', 'xray-star', ' *'));
    }
    input.addEventListener('input', clearTitlePrompt);
  }

  function showTitlePrompt() {
    var input = byId('jobTitle');
    if (!input) { return; }
    var host = input.parentElement;
    var message = byId('xrayTitleReq');
    if (!message) {
      message = el('span', 'xray-req');
      message.id = 'xrayTitleReq';
      host.appendChild(message);
    }
    message.textContent = '';
    message.appendChild(el('span', 'xray-term', MSG.titleTerm));
    message.appendChild(el('span', null, MSG.titleRequired));
    host.classList.add('invalid');
    try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); }
    try { input.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
  }

  function clearTitlePrompt() {
    var input = byId('jobTitle');
    var message = byId('xrayTitleReq');
    if (message && message.parentNode) { message.parentNode.removeChild(message); }
    if (input && input.parentElement) { input.parentElement.classList.remove('invalid'); }
  }

  function rememberRequest() {
    lastRequest = {
      company: fieldValue('company'),
      country: fieldValue('country'),
      sector: fieldValue('sector'),
      city: fieldValue('city'),
      jobTitle: fieldValue('jobTitle'),
      experienceLevel: fieldValue('experienceLevel'),
      depth: fieldValue('depth')
    };
  }

  function restoreRequest() {
    if (!lastRequest) { return; }
    setField('company', lastRequest.company);
    setField('country', lastRequest.country);
    setField('sector', lastRequest.sector);
    setField('city', lastRequest.city);
    setField('jobTitle', lastRequest.jobTitle);
    setField('experienceLevel', lastRequest.experienceLevel);
    setField('depth', lastRequest.depth);
  }

  wrap('runResearch', function (orig) {
    return function () {
      ensureTitleRequiredUI();
      if (!fieldValue('jobTitle')) {
        showTitlePrompt();
        return;
      }
      clearTitlePrompt();
      rememberRequest();
      var context = byId('salaryContext');
      if (context) { context.removeAttribute('data-xray-monthly'); }
      var panel = byId('xray-v34-salary-mentions');
      if (panel && panel.parentNode) { panel.parentNode.removeChild(panel); }
      return orig.apply(this, arguments);
    };
  });

  /* ---------- 2. temporary error + retry ---------- */

  wrap('showError', function (orig) {
    return function (message) {
      var text = String(message === undefined || message === null ? '' : message).trim();
      var box = byId('errorBox');
      if (!box || !TEMP_ERROR.test(text)) {
        if (box) { box.textContent = text; box.style.display = 'block'; return; }
        return orig.apply(this, arguments);
      }

      box.textContent = '';
      var body = el('div', 'xray-ar', MSG.tempError);
      body.appendChild(el('span', 'xray-ar-hint', MSG.tempHint));
      box.appendChild(body);
      var retry = el('button', 'xray-retry', MSG.retry);
      retry.type = 'button';
      retry.className += ' xp-retry';
      retry.onclick = function () {
        if (typeof window.hideError === 'function') { window.hideError(); }
        restoreRequest();
        if (typeof window.runResearch === 'function') { window.runResearch(); }
      };
      box.appendChild(retry);
      box.style.display = 'block';
      try { box.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
    };
  });

  /* ---------- 4. print / PDF + copy summary ---------- */

  function reportSummary() {
    var t = function (id) {
      var node = byId(id);
      return node ? String(node.textContent || '').replace(/\s+/g, ' ').trim() : '';
    };
    var role = fieldValue('jobTitle');
    var level = fieldValue('experienceLevel');
    var city = fieldValue('city');
    var country = fieldValue('country');
    var sector = fieldValue('sector');
    var where = [city, country].filter(Boolean).join(', ');

    var lines = [];
    lines.push('Company X-Ray — ' + (t('companyName') || '—'));
    if (role) { lines.push('Role: ' + role + (level ? ' · ' + level : '')); }
    if (where || sector) { lines.push('Market: ' + (where || '—') + (sector ? ' · Sector: ' + sector : '')); }
    lines.push('');
    lines.push('Most probable offer (SMEs & local): ' + (t('probableOffer') || '—'));
    lines.push('Company-disclosed salary: ' + (t('confirmedSalary') || '—'));
    lines.push('SMEs & local companies: ' + (t('marketSalary') || '—'));
    lines.push('Mid-size companies: ' + (t('midSizeSalary') || '—'));
    lines.push('Large & multinational: ' + (t('estimatedCompanySalary') || '—'));
    lines.push('Strong candidate range: ' + (t('strongCandidate') || '—'));
    lines.push('Salary confidence: ' + (t('salaryConfidence') || '—'));
    lines.push('');
    lines.push('Employee feedback: ' + (t('feedbackSignal') || '—') + ' · confidence ' + (t('feedbackConfidence') || '—'));
    lines.push('Sources used: ' + (t('sourcesCount') || '—'));
    lines.push('');
    lines.push('Winners Business Consultation & Training Services — Company X-Ray');
    return lines.join('\n');
  }

  function flash(button) {
    var original = button.getAttribute('data-xray-label') || button.textContent;
    button.setAttribute('data-xray-label', original);
    button.textContent = MSG.copied;
    window.setTimeout(function () { button.textContent = original; }, 1800);
  }

  function copySummary(button) {
    var text = reportSummary();
    var done = function () { flash(button); };
    var fallback = function () {
      var area = el('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.top = '-1000px';
      document.body.appendChild(area);
      area.select();
      try { document.execCommand('copy'); done(); } catch (e) { console.warn('X-Ray copy:', e); }
      document.body.removeChild(area);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else {
      fallback();
    }
  }

  function ensureActions() {
    /* the layer (xray-pro.js) already puts Export PDF, Copy summary and Print above the report; a second set would be a duplicate */
    if (window.XRayPro || document.getElementById('xp-toolbar') || document.querySelector('script[src*="xray-pro.js"]')) { return; }
    var heading = document.querySelector('.report-heading');
    if (!heading || heading.querySelector('.xray-actions')) { return; }
    var box = el('div', 'xray-actions');
    var print = el('button', 'xray-btn', MSG.print);
    print.type = 'button';
    print.onclick = function () { window.print(); };
    var copy = el('button', 'xray-btn alt', MSG.copy);
    copy.type = 'button';
    copy.onclick = function () { copySummary(copy); };
    box.appendChild(print);
    box.appendChild(copy);
    heading.appendChild(box);
  }

  wrap('renderResult', function (orig) {
    return function (result) {
      var out = orig.apply(this, arguments);
      try {
        ensureActions();
        applyUnits();
        window.setTimeout(function () { applyUnits(); fitHeadline(); }, 400);
        window.setTimeout(function () { applyUnits(); fitHeadline(); }, 1200);
      } catch (e) { console.warn('X-Ray report extras:', e); }
      return out;
    };
  });

  /* ---------- boot ---------- */

  function boot() {
    injectStyles();
    ensureTitleRequiredUI();
    ensureActions();
    try { applyUnits(); } catch (e) {}
    // the report panel is added a moment after renderResult returns
    var observer = new MutationObserver(function () {
      if (byId('xray-v34-salary-mentions') || byId('salaryContext')) {
        try { applyUnits(); fitHeadline(); } catch (e) {}
      }
    });
    var results = byId('results');
    if (results) {
      observer.observe(results, { childList: true, subtree: true });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
