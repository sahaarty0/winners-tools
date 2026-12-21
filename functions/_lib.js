// Shared helpers: hide the Apps Script exec URL + shared key behind Cloudflare.
export function decodeJs(s){
  return s.replace(/\\(x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|([\s\S]))/g,(m,a,x,u,c)=>
    x?String.fromCharCode(parseInt(x,16)):u?String.fromCharCode(parseInt(u,16)):({n:'\n',r:'\r',t:'\t'}[c]||c));
}

export function shim(apiPath, rich){
  return '<script>(function(){var API='+JSON.stringify(apiPath)+';'+
  'function R(s,f){var r=new Proxy({},{get:function(_,n){'+
  'if(n==="withSuccessHandler")return function(h){return R(h,f)};'+
  'if(n==="withFailureHandler")return function(h){return R(s,h)};'+
  'if(n==="withUserObject")return function(){return r};'+
  'return function(){var a=[].slice.call(arguments);'+
  'fetch(API,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({fn:n,args:a})})'+
  '.then(function(x){return x.json()}).then(function(j){if(j&&j.ok){if(s)s(j.result)}else{var e=new Error('+(rich?'(j&&j.error&&typeof j.error==="object"?j.error.message:j&&j.error)':'(j&&j.error)')+'||"Request failed");'+(rich?'if(j&&j.error&&j.error.code)e.code=j.error.code;':'')+'if(f)f(e);else console.error(e)}})'+
  '.catch(function(e){if(f)f(e);else console.error(e)})}}});return r}'+
  'window.google={script:{run:R(null,null),host:{close:function(){},setHeight:function(){},setWidth:function(){},editor:{focus:function(){}}}}};})();</script>';
}

// Optional per-tool layers, keyed by apiPath. serveUi keeps its 5 arguments; a tool with no entry
// (e.g. /api/cv) is served byte-for-byte as before.
const LAYERS = {
  '/api/xray': {css:'/xray-pro.css', js:'/xray-pro.js'}
};

export async function serveUi(env, urlVar, apiPath, request, ctx, extraScripts){
  const cache = caches.default;
  const key = new Request(new URL(request.url).origin + '/__ui' + apiPath);
  let hit = await cache.match(key);
  if(hit) return hit;
  if(!env[urlVar]) return new Response('Not configured',{status:503});
  const r = await fetch(env[urlVar], {redirect:'follow'});
  const w = await r.text();
  const m = w.match(/goog\.script\.init\("((?:[^"\\]|\\.)*)"/);
  if(!m) return new Response('Tool temporarily unavailable', {status:502});
  const html = JSON.parse(decodeJs(m[1])).userHtml || '';
  const layer = LAYERS[apiPath];
  const extra = (extraScripts||[]).map((src)=>'<script defer src="'+src+'"></script>').join('');
  let out = html.replace(/<head[^>]*>/i, (h)=>h+shim(apiPath, !!layer)+extra);
  if(out===html) out = shim(apiPath, !!layer)+extra+html;
  if(layer){
    const css = '<link rel="stylesheet" href="'+layer.css+'">';
    const js = '<script src="'+layer.js+'" defer></script>';
    out = out.replace(/<\/head>/i, css+'</head>');
    out = /<\/body>/i.test(out) ? out.replace(/<\/body>/i, js+'</body>') : out+js;
  }
  const res = new Response(out, {headers:{
    'Content-Type':'text/html; charset=utf-8',
    'Cache-Control':'public, max-age=300',
    'X-Content-Type-Options':'nosniff',
    'Referrer-Policy':'no-referrer'
  }});
  try{ctx.waitUntil(cache.put(key, res.clone()));}catch(e){}
  return res;
}

// Upstream wait limit. The platform kills a request at ~157 s, so we answer before that.
const UPSTREAM_LIMIT_MS = 125000;

export async function proxy(env, urlVar, allowed, request){
  // X-Ray gets the structured error contract {ok:false,error:{code,message}}; other tools keep the legacy string.
  const rich = urlVar === 'XRAY_URL';
  const fail = (code, msg, legacy, status, extra) => rich
    ? j(Object.assign({ok:false, error:{code:code, message:msg}}, extra||{}), status)
    : j(Object.assign({ok:false, error:legacy, code:code}, extra||{}), status);
  const u = new URL(request.url);
  const origin = request.headers.get('Origin');
  if(origin && new URL(origin).host !== u.host) return rich ? fail('FORBIDDEN','Request not allowed','Forbidden',403) : j({ok:false,error:'Forbidden'},403);
  let b; try{ b = await request.json(); }catch(e){ return rich ? fail('BAD_REQUEST','Malformed request','Bad request',400) : j({ok:false,error:'Bad request'},400); }
  if(!b || allowed.indexOf(b.fn) < 0 || !Array.isArray(b.args)) return rich ? fail('UNSUPPORTED','Unsupported function','Unsupported',400) : j({ok:false,error:'Unsupported'},400);
  const started = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), UPSTREAM_LIMIT_MS);
  try{
    const r = await fetch(env[urlVar], {method:'POST', redirect:'follow', signal: ctl.signal,
      headers:{'Content-Type':'text/plain'},
      body: JSON.stringify({key: env.PROXY_KEY, fn: b.fn, args: b.args})});
    const t = await r.text();
    clearTimeout(timer);
    let parsed;
    try{ parsed = JSON.parse(t); }catch(e){
      const secs = Math.round((Date.now()-started)/1000);
      console.log('xray upstream non-JSON', b.fn, 'status', r.status, 'after', secs+'s', 'body:', t.slice(0,300));
      const timeout = r.status===502 || r.status===504 || r.status===524;
      return timeout
        ? fail('UPSTREAM_TIMEOUT','The research call did not finish in time','Upstream timeout',504,{upstream_status:r.status,elapsed_seconds:secs})
        : fail('UPSTREAM_NON_JSON','The research service returned an unreadable reply','Upstream error',502,{upstream_status:r.status,elapsed_seconds:secs});
    }
    if(rich && parsed && parsed.ok === false && typeof parsed.error === 'string')
      return j({ok:false, error:{code:parsed.code||'UPSTREAM_ERROR', message:parsed.error}}, 502);
    if(rich && !r.ok && !(parsed && parsed.ok))
      return fail('UPSTREAM_ERROR','The research service reported an error','Upstream error',502,{upstream_status:r.status});
    return new Response(t, {headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
  }catch(e){
    clearTimeout(timer);
    const secs = Math.round((Date.now()-started)/1000);
    if(e && e.name === 'AbortError'){
      console.log('xray upstream aborted', b.fn, 'after', secs+'s');
      return fail('UPSTREAM_TIMEOUT','The research call did not finish in time','Upstream timeout',504,{elapsed_seconds:secs});
    }
    console.log('xray upstream unreachable', b.fn, String(e && e.message || e));
    return fail('UPSTREAM_UNREACHABLE','Could not reach the research service','Upstream unreachable',502);
  }
}
function j(o,s){ return new Response(JSON.stringify(o),{status:s||200,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}}); }
