// Shared helpers: hide the Apps Script exec URL + shared key behind Cloudflare.
export function decodeJs(s){
  return s.replace(/\\(x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|([\s\S]))/g,(m,a,x,u,c)=>
    x?String.fromCharCode(parseInt(x,16)):u?String.fromCharCode(parseInt(u,16)):({n:'\n',r:'\r',t:'\t'}[c]||c));
}

export function shim(apiPath){
  return '<script>(function(){var API='+JSON.stringify(apiPath)+';'+
  'function R(s,f){var r=new Proxy({},{get:function(_,n){'+
  'if(n==="withSuccessHandler")return function(h){return R(h,f)};'+
  'if(n==="withFailureHandler")return function(h){return R(s,h)};'+
  'if(n==="withUserObject")return function(){return r};'+
  'return function(){var a=[].slice.call(arguments);'+
  'fetch(API,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({fn:n,args:a})})'+
  '.then(function(x){return x.json()}).then(function(j){if(j&&j.ok){if(s)s(j.result)}else{var e=new Error((j&&j.error)||"Request failed");if(f)f(e);else console.error(e)}})'+
  '.catch(function(e){if(f)f(e);else console.error(e)})}}});return r}'+
  'window.google={script:{run:R(null,null),host:{close:function(){},setHeight:function(){},setWidth:function(){},editor:{focus:function(){}}}}};})();</script>';
}

// Optional per-tool layers, keyed by apiPath. serveUi keeps its 5 arguments; a tool with no entry
// (e.g. /api/cv) is served byte-for-byte as before.
const LAYERS = {
  '/api/xray': {css:'/xray-pro.css', js:'/xray-pro.js'}
};

export async function serveUi(env, urlVar, apiPath, request, ctx){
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
  let out = html.replace(/<head[^>]*>/i, (h)=>h+shim(apiPath));
  if(out===html) out = shim(apiPath)+html;
  const layer = LAYERS[apiPath];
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

export async function proxy(env, urlVar, allowed, request){
  const u = new URL(request.url);
  const origin = request.headers.get('Origin');
  if(origin && new URL(origin).host !== u.host) return j({ok:false,error:'Forbidden'},403);
  let b; try{ b = await request.json(); }catch(e){ return j({ok:false,error:'Bad request'},400); }
  if(!b || allowed.indexOf(b.fn) < 0 || !Array.isArray(b.args)) return j({ok:false,error:'Unsupported'},400);
  try{
    const started = Date.now();
    const r = await fetch(env[urlVar], {method:'POST', redirect:'follow',
      headers:{'Content-Type':'text/plain'},
      body: JSON.stringify({key: env.PROXY_KEY, fn: b.fn, args: b.args})});
    const t = await r.text();
    try{ JSON.parse(t); }catch(e){
      // Always answer JSON, with enough detail to tell a gateway timeout from an Apps Script error page.
      const secs = Math.round((Date.now()-started)/1000);
      console.log('xray upstream non-JSON', b.fn, 'status', r.status, 'after', secs+'s', 'body:', t.slice(0,300));
      const timeout = r.status===502 || r.status===504 || r.status===524;
      return j({ok:false, error: timeout ? 'Upstream timeout' : 'Upstream error',
        code: timeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_NON_JSON',
        upstream_status: r.status, elapsed_seconds: secs}, 502);
    }
    return new Response(t, {headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
  }catch(e){
    console.log('xray upstream unreachable', b.fn, String(e && e.message || e));
    return j({ok:false,error:'Upstream unreachable',code:'UPSTREAM_UNREACHABLE'},502);
  }
}
function j(o,s){ return new Response(JSON.stringify(o),{status:s||200,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}}); }
