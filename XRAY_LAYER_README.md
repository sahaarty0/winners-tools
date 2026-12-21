# Company X-Ray — source & confidence layer + branded PDF export

Handoff note for Claude. Written 19 December 2026 against the live site
`https://winners-tools.pages.dev/xray/` and repo `sahaarty0/winners-tools`.

Branch: `xray-evidence-pdf` (commit `18d3c78`). Not pushed, nothing on `main`,
nothing deployed. Push is blocked until the GitHub token can write to
`winners-tools`.

---

## 1. Where the /xray page actually lives

The page is **not** in this repo. `functions/xray/index.js` calls
`serveUi()` in `functions/_lib.js`, which:

1. fetches the Apps Script web app at the `XRAY_URL` env var,
2. extracts `JSON.parse(decodeJs(...)).userHtml` from the `goog.script.init`
   payload — that string **is** the whole /xray page (CSS, markup, JS),
3. injects a `google.script.run` shim that posts `{fn, args}` to `/api/xray`,
4. returns the result as the page.

So: any change inside the page is either (a) an edit in Apps Script, or
(b) a layer this repo serves and the worker injects. This branch is (b).
Apps Script was not touched.

## 2. Where the layer is injected

`serveUi(env, urlVar, apiPath, request, ctx)` keeps its **five** arguments.
`functions/_lib.js` holds a small `LAYERS` map keyed by `apiPath`:

```js
const LAYERS = { '/api/xray': { css: '/xray-pro.css', js: '/xray-pro.js' } };
```

After the shim is injected, `serveUi` looks up `LAYERS[apiPath]`: it adds the
stylesheet link before `</head>` and the deferred script before `</body>`.
`/api/cv` has no entry, so `/cv` is served byte-for-byte as before.
`functions/xray/index.js` and `functions/cv/index.js` are not changed.

## 3. Files added

| File | What it is |
| --- | --- |
| `xray-pro.js` | The layer. Wraps `window.renderResult` and, after each render, adds the Source & Confidence card, the provenance lines, the source dates and the toolbar. |
| `xray-pro.css` | Styles for the layer, the export overlay and the PDF document. Uses the page's own tokens (navy `#15213d`, gold `#c99b28`). |
| `xray-pdf.js` | Builds the PDF document from the result payload and saves it with jsPDF. Loaded only when the user clicks Export PDF. |
| `vendor/html-to-image.js` | 20 KB, renders one A4 page DOM to a canvas (keeps RTL Arabic and web fonts correct). |
| `vendor/jspdf.umd.min.js` | 366 KB, PDF assembly. Both are lazy-loaded on the first export. |
| `xray-logo.png` | Winners logo, cropped and served same-origin so the cover can be rasterised (a Drive-hosted logo taints the canvas). |

Nothing here calls the backend. Every number in the PDF comes from the same
`result` object the page already rendered.

## 4. What the layer changes on the page

1. **Source & Confidence card** inserted as the first card of `#results .grid`:
   - pills: verification level (`salary.source_verification`), source count,
     how many sources carry a publication date, how many source pages were
     actually checked, `salary.evidence_grade`;
   - one row per section (company identity / pay ranges / employee sentiment)
     with the confidence **the server returned** and the evidence behind it;
   - `S1…Sn` chips that jump to the matching source in "Sources Used";
   - an audit footnote: figures extracted / kept / rejected, the rejection
     reasons, and the source date span.
2. **No more fake 0%.** When the server returns `confidence_score: null`
   (company, feedback), the value now reads `Not scored` and the bar is hidden,
   with a sentence saying why. Salary keeps its real score (60% in the test run).
3. **ESTIMATED tag** on the benchmark hero figure, plus a line under the salary
   card naming the benchmark basis (matched title, level, "internal benchmark,
   not a public survey").
4. **Publication dates** under every source in "Sources Used"
   (`Published 2026-12-08` / `Publication date not available`).
5. **Toolbar**: `Export PDF`, `Copy summary`, `Print` (with a print stylesheet).
6. One figure when `min === max` (`12,500 EGP / MONTH`, not `12,500 – 12,500`).

Re-running the report replaces the layer cleanly (verified: identical node
counts after two runs).

## 5. The JSON the tool returns

`POST /api/xray` with `{fn:"runCompanyXRay", args:[request]}` returns
`{ok:true, result:{...}}`. `request` is:

```json
{"company":"","sector":"","country":"","city":"","jobTitle":"","experienceLevel":"","depth":"quick|professional|deep"}
```

`result` (real capture, Vodafone Egypt / HR Business Partner / Cairo / quick):

```jsonc
{
  "success": true,
  "request": { ...echo of the input... },
  "company": {
    "identity_status": "LIKELY|CONFIRMED|AMBIGUOUS|UNVERIFIED",   (raw backend value; the layer never shows it as a state)
    "confidence_score": null,              // null in every run so far
    "canonical_name": "Vodafone Egypt",
    "aliases": [], "country": "Egypt",
    "industry": null, "company_size_range": null,
    "main_location": "Cairo", "official_website": null,
    "evidence_ids": [1,2,4,7,8,9,13,17,21,22,24],   // -> sources[].id
    "notes": "Identity inferred from 11 public search-result page(s). ..."
  },
  "salary": {
    "status": "COMPLETED|INSUFFICIENT_...",
    "currency": "EGP",
    "confidence_score": 60,
    "evidence_grade": "WINNERS_TWO_TIER_BENCHMARK",
    "source_verification": "SEARCH_SNIPPET_ONLY",
    "source_date_span": {"earliest": null, "latest": null},
    "most_probable_offer":     {"min":12500,"max":12500,"period":"monthly","pay_basis_label":"Net","tier":"SMEs & local companies"},
    "strong_candidate_range":  {"min":12500,"max":15000,"period":"monthly","pay_basis_label":"Net"},
    "confirmed_company_salary":{"available":false,"min":null,"max":null},
    "market_range":            {"min":10000,"max":15000,"period":"monthly","pay_basis_label":"Net"},
    "salary_tiers": {"local":{...},"mid":{...},"large":{...},"large_net":{...}},
    "winners_benchmark": {"label":"Winners Market Benchmark","matched_title":"HR Senior","experience_band":"mid","public_signals":3,"public_median":17500,"sector":"Telecommunications","sector_factor":1},
    "evidence_audit": {
      "extracted_count":16,"observed_count":3,"excluded_count":13,
      "reason_counts":{"OLD_OR_UNDATED_SOURCE":2,"PAY_BASIS_NOT_COMPARABLE":1,"PARSER_SANITY_FLOOR":3,
                       "AMOUNT_NOT_VERIFIABLE_IN_SOURCE_SNIPPET":7,"CURRENCY_MISMATCH":1,
                       "SENIORITY_MISMATCH":1,"ROLE_NOT_VERIFIABLE_IN_ORIGINAL_SOURCE":1},
      "observed_public_signals":[{"evidence_id":20,"monthly_min":70000,"monthly_max":80000,
        "currency":"EGP","pay_basis":"UNKNOWN","publication_date":"2026-12-08",
        "location_verified":true,"page_content_verified":false,"source_title":"...","url":"https://..."}],
      "verification_limit":"Search snippets can differ from the live source page; ..."
    },
    "presentation": {
      "headline_status":"PUBLIC_SALARY_MENTIONS_ONLY",
      "market_range_valid": false,
      "published_salary_mentions":[{"evidence_id":20,"monthly_min":70000,"monthly_max":80000,
        "currency":"EGP","pay_basis":"UNKNOWN","source_title":"...","source_url":"https://...",
        "publication_date":"2026-12-08","current_source_page_verified":false,
        "market_eligible":false,"evidence_grade":"CONTEXT_ONLY","limitation":"PAY_BASIS_NOT_COMPARABLE"}],
      "published_mentions_count":1,"unit":"EGP","key_disclosure":"..."
    },
    "benefits":[{"benefit":"Employee Benefits Portfolio","verification":"LIKELY|CONFIRMED","evidence_ids":[1],"note":"..."}],   (raw backend value; the layer never shows it as a state)
    "regulatory_context":{"country":"Egypt","reference":"National Wages Council private-sector minimum",
      "amount_egp":7000,"effective_date":"2025-03-01","source_url":"https://sis.gov.eg/..."},
    "methodology_notes":["...16 strings..."]
  },
  "feedback": {
    "status":"INSUFFICIENT_PUBLIC_FEEDBACK|COMPLETED",
    "overall_signal":"INSUFFICIENT|POSITIVE|NEGATIVE|MIXED",
    "confidence_score": null,
    "evidence_grade":"INSUFFICIENT",
    "survey_classification":"NOT_AN_EMPLOYEE_SURVEY",
    "categories":{"management":"INSUFFICIENT","compensation_benefits":"INSUFFICIENT","career_growth":"INSUFFICIENT",
                  "work_environment":"INSUFFICIENT","work_life_balance":"INSUFFICIENT","recruitment_interview":"INSUFFICIENT"},
    "positive_themes":[],"negative_themes":[],"repeated_signals":[],
    "limitations":["Insufficient public employee-review evidence."]
  },
  "sources": [{"id":1,"title":"...","url":"https://...","domain":"egypt.tanqeeb.com",
               "sourceType":"JOB_BOARD|PROFESSIONAL_NETWORK|SALARY_PLATFORM|EMPLOYEE_REVIEW|SOCIAL_MEDIA|...",
               "date":null,"snippet":"..."}],           // 24 items in this run
  "research": {"depth":"quick","searchProvider":"Serper","searchesExecuted":5,"successfulSearches":5,
               "uniqueEvidenceItems":24,"geminiModel":"gemini-3.6-flash","geminiFallbackUsed":false,
               "durationSeconds":97,"warning":null}
}
```

Notes that matter for any further work:

- `sources[].date` is **null for most sources** (5 of 24 had one). The layer
  says "Publication date not available" instead of inventing a date.
- `company.confidence_score` and `feedback.confidence_score` are `null`; only
  `salary.confidence_score` is a number. That is the "0%" the user was seeing.
- `evidence_ids` on company/benefits and `evidence_id` on salary mentions are
  the join keys to `sources[].id`.
- Everything is already monthly and in `salary.currency`.

## 6. What still has to happen in Apps Script

None of this can be fixed in the layer without faking data.

1. **Glassdoor salary parsing.** In this run Glassdoor produced
   `"EGP 24,167 per year"` and a `"EGP 12 per hour"` conversion from the same
   snippet; 3 figures died on `PARSER_SANITY_FLOOR` and 1 on
   `CURRENCY_MISMATCH`. Fix: read the period token next to the number and only
   accept `per month` / `monthly` / `شهري`; treat `per year`, `per hour`,
   `per day` as context only, never as a monthly figure; never let the model
   convert between periods. Glassdoor's Egypt pages also mix country pages
   (`glassdoor.fr`, `glassdoor.co.in`) — restrict the domain to
   `glassdoor.com` / `glassdoor.com.eg` and drop cross-country mirrors.
2. **"Upstream error" (roughly 1 run in 3).** That string is produced by
   `proxy()` in `functions/_lib.js`, not by the tool: it fires when the Apps
   Script response is not JSON. The Apps Script side needs to (a) always return
   `JSON.stringify({ok:false,error:...})` from `doPost`, including inside a
   `try/catch` and for quota/timeout errors, and (b) keep the run under the
   6-minute execution limit (the test run took 97 s at `quick`; `deep` is
   longer). Log the raw upstream text once so the real cause is visible.
3. **Company identity confidence.** `company.confidence_score` is always null
   even when `identity_status` is `LIKELY` with 11 evidence ids. Either compute
   a score (share of evidence ids whose domain is the company's own site, plus
   whether `official_website` was resolved) or keep it null — the layer already
   renders null as "Not scored", so nothing breaks either way.
4. **Optional, bigger:** move the whole /xray UI from Apps Script into this
   repo (`xray/index.html`) and keep `/api/xray` as the only backend call. Then
   the layer stops depending on the page's function names (see §8) and the
   page becomes editable in git. This is a product decision, not a bug fix.

## 7. Deploy and test

```bash
git push origin xray-evidence-pdf        # needs token access to winners-tools
# Cloudflare Pages: create a preview deployment from the branch first
# (Pages project -> Deployments -> the branch), or merge to main to publish.
```

Env vars are unchanged (`XRAY_URL`, `CV_URL`, `PROXY_KEY`).

To test locally without touching the live tool: serve the fetched page HTML
with the shim, inject the two tags, and point `/api/xray` at a saved payload.
That is exactly how this branch was verified (Chromium 159, 1280 px and 390 px,
plus a real 6-page PDF).

Checklist used: evidence card on desktop and phone; `Not scored` on company and
feedback; ESTIMATED tag; source dates; chips jump to the right source; export
produces a 6-page PDF (cover, summary, evidence, salary, mentions, feedback,
benefits, sources, methodology) with page numbers, generation date and footer
disclaimer; a second run does not duplicate anything.

## 8. Known limits

- The layer works by wrapping the page's globals: `renderResult`,
  `salaryRangeText`. It also reads `#companyConfidence`, `#salaryContext`,
  `#feedbackConfidence`, `#sourcesList`. If those are renamed in Apps Script,
  the layer stops applying and fails quietly (by design: it never breaks the
  page).
- The PDF is raster (2x, ~192 dpi) with real link annotations on top, so text
  inside it is not selectable. Vector text would mean rebuilding the report
  with jsPDF text calls, which breaks Arabic shaping.
- A source date that the search provider returns as relative text
  ("1 day ago") is printed as returned.
- `xray-pdf.js` uses `html-to-image`, which serialises the DOM into an SVG
  `foreignObject`. If a future CSP blocks `data:` images or inline SVG, the
  export stops working; the Print button still works.

## 9. Multiple target roles (added 19 Dec 2026)

### What ships now, without touching Apps Script

The form gets a "Compare more than one role" block under **Target Job Title**
(`#xp-roles`): the first role stays in the tool's own `#jobTitle` field and runs
through the normal path; up to **3 more** roles are added as chips (cap: 4
roles total, `MAX_ROLES` in `xray-pro.js`).

When the user runs the report, `xray-pro.js`:

1. captures the role list (`roleList()` = `#jobTitle` + chips),
2. lets the page run the primary role exactly as before,
3. after that result renders, calls the same endpoint once per extra role:

```js
google.script.run
  .withSuccessHandler(resolve)
  .withFailureHandler(reject)
  .runCompanyXRay({ company, sector, country, city, experienceLevel, depth, jobTitle: role });
```

4. shows a progress line (`#xp-progress`), then renders the **Role comparison**
   card (one row per role: monthly range, annual, public mentions, confidence,
   sources) and passes the same rows to the PDF, which gets a **Role
   comparison** section at the top of its own page.

Cost, stated plainly: one full research run per role. At `quick` that was 97 s
in the test run, so four roles is roughly 6 to 7 minutes and four Gemini +
Serper calls. Roles run sequentially on purpose: Apps Script serialises
execution anyway, and a parallel fan-out would multiply the chance of the
6-minute limit being hit.

### Backend contract to move to (spec for Claude)

The loop above is a client-side workaround. The clean shape is one call:

**Request**

```json
{
  "company": "Vodafone Egypt",
  "sector": "Telecommunications",
  "country": "Egypt",
  "city": "Cairo",
  "experienceLevel": "3-5 years",
  "depth": "quick",
  "roles": ["HR Business Partner", "HR Manager", "Talent Acquisition Specialist"]
}
```

- `roles`: array of 1 to 4 strings, required when salary intelligence is
  wanted. Keep accepting `jobTitle` (string) and treat it as `roles:[jobTitle]`
  so old callers and the current page keep working.
- Trim, de-duplicate (case-insensitive), drop empties, and reject more than 4
  with `{ok:false, error:"TOO_MANY_ROLES"}`.

**Response**

```jsonc
{
  "success": true,
  "request": { ...echo, with roles[]... },
  "company": { ...one company identity block, shared by every role... },
  "sources": [ ...one deduplicated source list for the whole run, ids stable... ],
  "results": [
    {
      "jobTitle": "HR Business Partner",
      "salary":   { ...the salary object documented in section 5, with target_role set... },
      "feedback": { ...one feedback block per role, or the company-level one repeated... }
    }
  ],
  "research": { "depth":"quick", "searchesExecuted":5, "durationSeconds":97, "perRole": {...} }
}
```

Rules for the implementation:

- **One company identity per run.** Identity verification is about the company,
  not the role; do not re-run it per role. `company.evidence_ids` and the
  deduplicated `sources[]` are shared, so the source chips stay stable.
- **Salary and feedback are per role.** Each `results[i].salary` must carry its
  own `most_probable_offer`, `salary_tiers`, `confidence_score`,
  `evidence_audit` and `presentation.published_salary_mentions`, because the
  benchmark match and the public mentions differ by title.
- **Execution time.** Four roles inside one Apps Script execution will not fit
  the 6-minute ceiling at `deep`. Either cap `depth` per role (quick for
  comparisons), or return `{ok:true, jobId:"..."}` immediately and expose a
  `getCompanyXRayJob(jobId)` the client polls. The layer only needs one thing
  from whichever route is chosen: a promise per role that resolves to that
  role's result object.
- **Keep the single-role shape working.** If `results` has one entry, the page
  must render exactly as it does today.

**What changes in the layer when this lands:** only `fetchRole()` and
`runExtraRoles()` in `xray-pro.js`. `comparisonRows()` already builds one row
per role from a result object, and `xray-pdf.js` already renders
`opts.roles`. Everything else stays.

## Update: extra roles now run as one background job (v4)

The sequential loop above is replaced. The primary role still runs through the page's own
`runCompanyXRay` call. The extra roles (2 to 4 total, never more than 4) go to the backend as one job:

1. 1 extra role: `runCompanyXRay` once. 2 or more: `startCompanyXRayJob({...request, roles:[extras]})`
   then `getCompanyXRayJob(jobId)` every 4 s (one poll in flight, ceiling 12 minutes).
2. `runCompanyXRay` with more than one role answers `USE_JOB_API` (routing signal, HTTP 200, not an
   error). The layer switches to the job path with no failed row and no error toast.
3. If `startCompanyXRayJob` itself fails (for example `Unsupported`), the layer falls back once to one
   call per role and never retries the start.
4. A status card lists each extra role: Waiting, Queued, Researching with elapsed seconds, Done with
   its range, or Failed with the message and a Retry button. Retry is manual only and runs that one role.
5. Replies are read through `normalize()`: bare or `{ok, result}` shapes are both accepted, and the
   `result` inside a job status payload is never unwrapped.
6. A new run cancels the old polling and removes the status card, comparison table and provenance nodes.
7. Exporting a PDF while roles are still running exports the finished ones and says how many were pending.
8. The backend researches the company (identity, feedback, benefits) once per job and reuses it for the
   other roles. The primary role's run is separate, so a report with extras costs two company passes in
   total, not one per role.

---

## Handoff v5 update (20 December 2026, branch `xray-layer`)

- `serveUi(env, urlVar, apiPath, request, ctx)` still has **five** arguments.
- `LAYERS` has one entry: `const LAYERS = { '/api/xray': { css: '/xray-pro.css', js: '/xray-pro.js' } };`
  `/api/cv` has no entry and is served as before.
- `shim(apiPath, rich)` takes a second argument. `rich` is true only when `LAYERS[apiPath]` exists. The rich shim reads `error.message` and sets `error.code`. The `/cv` shim is byte-identical to the old one.
- `proxy()` aborts the upstream call at 125 s. For `/api/xray` it always answers JSON: `{ok:true,result}` or `{ok:false,error:{code,message}}` (`UPSTREAM_TIMEOUT`, `UPSTREAM_NON_JSON`, `UPSTREAM_UNREACHABLE`, `UPSTREAM_ERROR`, `FORBIDDEN`, `BAD_REQUEST`, `UNSUPPORTED`). `/cv` keeps its old shape.
- The page shows at most **2** roles (`MAX_ROLES = 2`). The backend limit stays 4.
- Salary figures come from `benchmark_v7.json` (v1.0.2), read as given. The layer draws them from `salary.benchmark_view`; no figure is computed or rounded in the browser or the PDF.
- Evidence states are words only, three of them: Single source, Estimated, Insufficient. The tool never opens company pages, so there is no higher state. No percentages anywhere.
- Retry is click-only and runs one role.

---

## Outlook 2027 and Market sources tabs (20 December 2026, branch `xray-layer`)

The salary block now has three tabs: **Benchmark** (unchanged, from `benchmark_v7.json` v1.0.2), **Outlook 2027** and **Market sources**.

- `xray-market.js` sets `window.XRayMarket`. It is generated: `node tools/build_market.js /path/to/benchmark_v7.json > xray-market.js`. The layer loads it by script tag at runtime. If it fails to load, the page shows the benchmark alone, as before. `functions/_lib.js` is not touched and `/cv` is not affected.
- **Outlook 2027 is a modelled scenario, not a measured figure.** It is the compiled data carried through published pay-movement factors:
  - Large and multinational: `base_2024 gross` x 1.20 (Mercer Egypt, 2025 actual) x 1.17 (the benchmark's recorded 2026 actual) x 1.157 (Korn Ferry Global Rewards Pulse, June 2026, Egypt 2027 forecast). Chain multiplier 1.624428.
  - SME and local: the December 2026 ads x 1.157 only.
  - Net comes from the benchmark's own conversion table, applied to the rounded outlook gross. Every outlook gross is checked to be at or above the 8,500 statutory floor from 1 January 2027.
  - The Outlook sits beside the locked chain (x 1.3689). It does not replace it and no benchmark figure is changed.
- **Market sources** lists other published sources per role, with their range, basis and date, and says where the benchmark gross sits against each one (inside, overlaps, above, below). Paylab is used for HR Manager and HR Business Partner directly, HR Generalist as the nearest title for HR Specialist, and Personnel Manager as a weak proxy for HR Director. Titles with no source say so. Glassdoor, MaxisHR and Playroll are shown as reference only and feed no band.
- The three pay-movement sources (Mercer 2025 and 2026 expectation, Korn Ferry 2027) are listed with what each measures. They are not the same measure and are not presented as one series.
- The PDF does not include the two new tabs.

### Benchmark v1.0.3: net corrected (20 December 2026, approved by the owner)
- Large `band_2026` net cells were `base_2024 net` x 1.3689 in v1.0.2. They are now the 2026 gross taken through the conversion table, as the file's own basis says.
- The conversion now applies Article 8 (Law 7 of 2024) in full: above 600,000 of annual net income the lower slices fall away class by class, and annual net income is rounded down to the nearest 10. v1.0.2 used one table for every income, which overstated net above about 54,000 gross a month. Two independent sources give the same class tables. The Gazette text itself was not opened.
- 34 net cells changed (largest fall 3.2 percent, HR Manager and TA/Recruitment Manager Large ceilings). No gross, factor or ad band changed. Orderings and floors re-checked. Deployed as Apps Script Version 23.
- Income tax brackets and the 20,000 exemption are unchanged since Law 7 of 2024. What changes on 1 January 2027 is employee insurance: 11.5 percent on a monthly insurable wage cap of 19,300. The benchmark (2026 basis) keeps 11 percent and 16,700; the Outlook 2027 tab uses the 2027 figures.
- `build_market.js` reproduces all 61 gross-to-net pairs in the file exactly.
- The 17 percent 2026 actual is taken from the benchmark's review log and was not re-checked against its original article.

### Tests
`/tmp/jt/t3.js` (base suite) and `/tmp/jt/t5.js` (tabs: outlook numbers recomputed independently, source ranges, link attributes, no percent signs, keyboard, re-render, missing-data fallback).

## PDF: Outlook 2027 and Market sources

`xray-pdf.js` now adds a section after the per-role benchmark pages when `xray-market.js` is loaded: Outlook 2027 per role (benchmark now beside the modelled outlook, net and gross), how the outlook was built, Market sources per role (cross-checks, none enters a band), and Pay movement sources. Contents numbering moves to 07 in that case. Without market data the PDF is exactly as before. Two methodology lines were added. No percent sign appears in the new text. Figures are read from `xray-market.js`, nothing is computed in the PDF code.

## Benchmark file reader (branch xray-v81, not merged)

- `benchmark_v8_2.json` is served as a static file and read by `xray-bench.js`. No title or role name is written in the code. Swap the file and the titles, levels, market references and the insurance block change with it. The reader accepts any `release` or `version` string.
- A title in the file is shown as it is. A title not in the file goes to an AI mapper (`mapBenchmarkTitle`, source in `tools/TitleMap.gs`); when the mapper is missing or fails, a local nearest-title match is used. Either way the result carries the label "مطابقة تقديرية", the requested title, the nearest title, the level and one line of reason. Nothing at all in the file gives one plain line, "مفيش داتا كافية".
- The seven anchored roles keep the live cells (gross and net, Outlook, Market sources). The file's own market references and the insurance and tax block sit beside them.
- The word Unknown is not printed. A company that cannot be classified shows both segments as numbers and one line saying so.
- The insurance and tax block is information only. No cost-to-company figure is computed or printed.
- `xray-ui.js` carries the six parked interface fixes. Print, Copy summary and Export PDF come from this layer, so the copy of those buttons in `xray-ui.js` stays off when the layer is present.
- Backend: `tools/TitleMap.gs` is written and tested against a mock. It is NOT deployed: `Proxy.gs` has to name it and a new Apps Script version has to be published.

## v8.2 (one base)

- `benchmark_v8_2.json` replaces v8.1. Every net figure (7 roles, 7 levels, 99 titles, market postings) is the gross taken through one table: Article 8 of Law 91/2005 as replaced by Law 7 of 2024, six columns chosen by annual taxable income after the 20,000 exemption, annual base rounded down to 10. `tools/bench_lib.py` holds that function and `tools/build_v82.py` rebuilds the file from v8.1.
- Net on the 2027 insurance cap (19,300) is stated in `conversion_table.computed_on`. The 2026 cap (16,700) stays only as a dated comparison in `social_insurance.cap_schedule` and is shown beside the numbers. Switching the basis to 2027 is a decision, not a default.
- Method change from v8.1: large and multinational 2026 net was 2024 net times 1.3689; it is now 2026 gross converted by the table. The survey publishes gross only.

### v8.2 follow-up (2027 basis, headcount)
- Insurance basis is 2027 for every net cell: employee 11.5 percent, insured wage cap 19,300 a month (labelled official, with the circular date and the reporting links). The 2026 cap (16,700) appears only as a dated comparison. Switch back in one line: `EMP` in `tools/bench_lib.py`, then rebuild.
- Backend benchmark v1.0.4 carries the same recomputed nets (Apps Script Version 27).
- Company size: the backend reads a stated headcount from the company's own site first and from LinkedIn only as the fallback. The report and the PDF show the number and its source. The large-company line is 250 employees (parameter `XR_HC_LARGE_AT_` in `Headcount.gs`). With no number the company stays unclassified and both segments are shown.
- The "Confidence: N percent" fragment is removed from the salary-context card.
