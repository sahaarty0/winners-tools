Cloudflare Pages: article + proxied tools (/xray, /cv).
Env vars (encrypted): XRAY_URL, CV_URL, PROXY_KEY.

serveUi(env, urlVar, apiPath, request, ctx) takes 5 arguments. Optional per-tool front-end layers are
registered in the LAYERS map in functions/_lib.js, keyed by apiPath. Only /api/xray has one
(/xray-pro.css + /xray-pro.js, plus /xray-pdf.js, /xray-logo.png and /vendor/* loaded on demand).
/cv has no entry and is served unchanged.
