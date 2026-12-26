// ESPARTA private AI gateway — Cloudflare Workers
// Configure secrets: ESPARTA_ACCESS_TOKEN, GEMINI_API_KEY, GROQ_API_KEY, OPENAI_API_KEY.
// Optional vars: ALLOWED_ORIGIN, DEFAULT_PROVIDER, GEMINI_MODEL, GROQ_MODEL, OPENAI_MODEL.
const corsHeaders = origin => ({
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-ESPARTA-Provider",
  "Vary": "Origin"
});
function json(data, status, origin) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...corsHeaders(origin) } });
}
function equalSecret(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0; for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function partsToOpenAI(contents) {
  return (contents || []).map(c => ({
    role: c.role === "model" ? "assistant" : "user",
    content: (c.parts || []).map(p => {
      if (p.text) return { type: "text", text: p.text };
      if (p.inlineData) {
        const url = "data:" + p.inlineData.mimeType + ";base64," + p.inlineData.data;
        if ((p.inlineData.mimeType || "").startsWith("image/")) return { type: "image_url", image_url: { url } };
        throw new Error("Este proveedor solo admite imágenes. Para analizar vídeo selecciona Gemini.");
      }
      return null;
    }).filter(Boolean)
  }));
}
export default {
  async fetch(request, env) {
    const allowed = (env.ALLOWED_ORIGIN || "https://cuervo391.github.io").trim().replace(/\/+$/, "");
    const origin = (request.headers.get("Origin") || "").trim().replace(/\/+$/, "");
    if (origin && origin !== allowed) return new Response("Origin not allowed", { status: 403 });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(allowed) });
    const path = new URL(request.url).pathname;
    if (path.startsWith("/api/push/")) return handlePush(request,env,allowed,path);
    if (path !== "/api/ai") return json({ error: "Ruta no encontrada." }, 404, allowed);
    if (request.method !== "POST") return json({ error: "Método no permitido." }, 405, allowed);
    const auth = request.headers.get("Authorization") || "";
    const supplied = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!equalSecret(supplied, env.ESPARTA_ACCESS_TOKEN || "")) return json({ error: "Acceso privado no autorizado." }, 401, allowed);
    const length = Number(request.headers.get("Content-Length") || 0);
    if (length > 26 * 1024 * 1024) return json({ error: "Solicitud demasiado grande. Reduce el tamaño del archivo." }, 413, allowed);
    let body;
    try { body = await request.json(); } catch { return json({ error: "El contenido enviado no es JSON válido." }, 400, allowed); }
    if (!Array.isArray(body.contents)) return json({ error: "Falta el contenido de la solicitud." }, 400, allowed);
    const provider = request.headers.get("X-ESPARTA-Provider") || env.DEFAULT_PROVIDER || "groq";
    try {
      let upstream, payload, key;
      if (provider === "gemini") {
        key = env.GEMINI_API_KEY;
        if (!key) return json({ error: "Falta configurar GEMINI_API_KEY en los secretos de Cloudflare." }, 503, allowed);
        const model = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
        upstream = "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent?key=" + encodeURIComponent(key);
        payload = { contents: body.contents, generationConfig: body.generationConfig || { temperature: 0.7 } };
      } else if (provider === "groq" || provider === "openai") {
        key = provider === "groq" ? env.GROQ_API_KEY : env.OPENAI_API_KEY;
        if (!key) return json({ error: "Falta configurar la clave del proveedor elegido en Cloudflare." }, 503, allowed);
        const model = provider === "groq" ? (env.GROQ_MODEL || "openai/gpt-oss-120b") : (env.OPENAI_MODEL || "gpt-4.1-mini");
        upstream = provider === "groq" ? "https://api.groq.com/openai/v1/chat/completions" : "https://api.openai.com/v1/chat/completions";
        payload = { model, messages: partsToOpenAI(body.contents), temperature: body.generationConfig?.temperature ?? 0.7, max_tokens: 1800 };
      } else return json({ error: "Proveedor no reconocido. Elige Groq, Gemini u OpenAI." }, 400, allowed);
      const upstreamHeaders = { "Content-Type": "application/json" }; if (provider !== "gemini") upstreamHeaders.Authorization = "Bearer " + key;
      const response = await fetch(upstream, { method: "POST", headers: upstreamHeaders, body: JSON.stringify(payload) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) return json({ error: result.error?.message || result.error?.type || "El proveedor de IA devolvió un error." }, response.status, allowed);
      const answer = provider === "gemini"
        ? (result.candidates?.[0]?.content?.parts || []).map(p => p.text || "").join("")
        : result.choices?.[0]?.message?.content;
      const text = Array.isArray(answer) ? answer.map(x => x.text || "").join("") : (answer || "");
      return json({ text }, 200, allowed);
    } catch (error) {
      return json({ error: error.message || "Error interno del servidor ESPARTA." }, 500, allowed);
    }
  },
  async scheduled(event,env,ctx) {
    ctx.waitUntil(runPushSchedule(env));
  }
};


// ---- ESPARTA Web Push + D1 ----
function b64uBytes(s,label="dato") {
  if(typeof s!=="string"||!s.length) throw new Error(label+" falta o está vacío en la configuración de Push.");
  const b = atob(s.replace(/-/g,"+").replace(/_/g,"/") + "=".repeat((4-s.length%4)%4));
  return Uint8Array.from(b,c=>c.charCodeAt(0));
}
function bytesB64u(bytes) {
  let s=""; for (const b of bytes) s+=String.fromCharCode(b);
  return btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
function concatBytes(...arrays) {
  const out=new Uint8Array(arrays.reduce((n,a)=>n+a.length,0)); let p=0;
  for(const a of arrays){out.set(a,p);p+=a.length;} return out;
}
async function hmac(key,data) {
  const k=await crypto.subtle.importKey("raw",key,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC",k,data));
}
async function hkdfExpand(prk,info,length) {
  let t=new Uint8Array(0), out=new Uint8Array(0), counter=1;
  while(out.length<length){t=await hmac(prk,concatBytes(t,info,new Uint8Array([counter++])));out=concatBytes(out,t);}
  return out.slice(0,length);
}
function utf8(s){return new TextEncoder().encode(s);}
function u32(n){return new Uint8Array([(n>>>24)&255,(n>>>16)&255,(n>>>8)&255,n&255]);}
async function vapidToken(endpoint,env) {
  const url=new URL(endpoint), now=Math.floor(Date.now()/1000);
  const head=bytesB64u(utf8(JSON.stringify({typ:"JWT",alg:"ES256"})));
  const claims=bytesB64u(utf8(JSON.stringify({aud:url.origin,exp:now+43200,sub:env.VAPID_SUBJECT||"mailto:admin@esparta.app"})));
  const input=head+"."+claims;
  const raw=b64uBytes(env.VAPID_PRIVATE_KEY,"VAPID_PRIVATE_KEY");
  const pub=b64uBytes(env.VAPID_PUBLIC_KEY,"VAPID_PUBLIC_KEY");
  if(raw.length!==32||pub.length!==65||pub[0]!==4) throw new Error("Las claves VAPID deben ser P-256 válidas.");
  const key=await crypto.subtle.importKey("jwk",{
    kty:"EC",crv:"P-256",d:bytesB64u(raw),
    x:bytesB64u(pub.slice(1,33)),y:bytesB64u(pub.slice(33,65)),ext:true
  },{name:"ECDSA",namedCurve:"P-256"},false,["sign"]);
  const sig=new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key,utf8(input)));
  return input+"."+bytesB64u(sig);
}
async function encryptPush(subscription,payload) {
  const keys=subscription.keys||{};
  const uaPub=b64uBytes(keys.p256dh,"clave p256dh de la suscripción");
  const auth=b64uBytes(keys.auth,"clave auth de la suscripción");
  if(uaPub.length!==65||auth.length!==16) throw new Error("Suscripción Push inválida.");
  const receiver=await crypto.subtle.importKey("raw",uaPub,{name:"ECDH",namedCurve:"P-256"},false,[]);
  const sender=await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]);
  const shared=new Uint8Array(await crypto.subtle.deriveBits({name:"ECDH",public:receiver},sender.privateKey,256));
  const asPub=new Uint8Array(await crypto.subtle.exportKey("raw",sender.publicKey));
  const prk=await hmac(auth,shared);
  const info=concatBytes(utf8("WebPush: info\0"),uaPub,asPub);
  const ikm=await hkdfExpand(prk,info,32);
  const salt=crypto.getRandomValues(new Uint8Array(16));
  const prk2=await hmac(salt,ikm);
  const cek=await hkdfExpand(prk2,utf8("Content-Encoding: aes128gcm\0"),16);
  const nonce=await hkdfExpand(prk2,utf8("Content-Encoding: nonce\0"),12);
  const plain=concatBytes(utf8(JSON.stringify(payload)),new Uint8Array([2]));
  const aes=await crypto.subtle.importKey("raw",cek,{name:"AES-GCM"},false,["encrypt"]);
  const cipher=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce,tagLength:128},aes,plain));
  return concatBytes(salt,u32(4096),new Uint8Array([asPub.length]),asPub,cipher);
}
async function sendWebPush(subscription,payload,env) {
  const body=await encryptPush(subscription,payload);
  const token=await vapidToken(subscription.endpoint,env);
  return fetch(subscription.endpoint,{method:"POST",headers:{
    "Authorization":"vapid t="+token+", k="+env.VAPID_PUBLIC_KEY,
    "Content-Encoding":"aes128gcm","Content-Type":"application/octet-stream",
    "TTL":"86400","Urgency":"normal"
  },body});
}
async function handlePush(request,env,origin,path) {
  const auth=request.headers.get("Authorization")||"";
  const supplied=auth.startsWith("Bearer ")?auth.slice(7):"";
  if(!equalSecret(supplied,env.ESPARTA_ACCESS_TOKEN||"")) return json({error:"Acceso privado no autorizado."},401,origin);
  if(request.method!=="POST") return json({error:"Método no permitido."},405,origin);
  let body; try{body=await request.json();}catch{return json({error:"JSON inválido."},400,origin);}
  if(path==="/api/push/subscribe") {
    const sub=body.subscription;
    if(!sub?.endpoint||!sub?.keys?.p256dh||!sub?.keys?.auth||!sub.endpoint.startsWith("https://")) return json({error:"Suscripción Push incompleta."},400,origin);
    const old=await env.DB.prepare("SELECT id FROM push_subscriptions WHERE endpoint=?").bind(sub.endpoint).first();
    let id;
    if(old){id=old.id;await env.DB.prepare("UPDATE push_subscriptions SET subscription_json=?,created_at=CURRENT_TIMESTAMP WHERE id=?").bind(JSON.stringify(sub),id).run();}
    else {const row=await env.DB.prepare("INSERT INTO push_subscriptions(endpoint,subscription_json) VALUES(?,?) RETURNING id").bind(sub.endpoint,JSON.stringify(sub)).first();id=row.id;}
    return json({ok:true,subscriptionId:id},200,origin);
  }
  if(path==="/api/push/settings") {
    const id=Number(body.subscriptionId);
    if(!Number.isInteger(id)||id<1) return json({error:"Falta el identificador de suscripción."},400,origin);
    const exists=await env.DB.prepare("SELECT id FROM push_subscriptions WHERE id=?").bind(id).first();
    if(!exists) return json({error:"No se encontró la suscripción Push."},404,origin);
    const validTime=v=>typeof v==="string"&&/^([01]\d|2[0-3]):[0-5]\d$/.test(v);
    const n=body.notifications||{};
    for(const k of ["training","water","sleep"]) if(!n[k]||typeof n[k].enabled!=="boolean"||!validTime(n[k].time)) return json({error:"Configuración de horarios inválida."},400,origin);
    const timezone=typeof body.timezone==="string"&&body.timezone.length<80?body.timezone:"America/New_York";
    const prior=await env.DB.prepare("SELECT id FROM notification_settings WHERE subscription_id=?").bind(id).first();
    const vals=[n.training.enabled?1:0,n.training.time,n.water.enabled?1:0,n.water.time,n.sleep.enabled?1:0,n.sleep.time,timezone];
    if(prior) await env.DB.prepare("UPDATE notification_settings SET training_enabled=?,training_time=?,water_enabled=?,water_time=?,sleep_enabled=?,sleep_time=?,timezone=? WHERE id=?").bind(...vals,prior.id).run();
    else await env.DB.prepare("INSERT INTO notification_settings(subscription_id,training_enabled,training_time,water_enabled,water_time,sleep_enabled,sleep_time,timezone) VALUES(?,?,?,?,?,?,?,?)").bind(id,...vals).run();
    return json({ok:true},200,origin);
  }
  if(path==="/api/push/diagnostics") {
    const rows=await env.DB.prepare("SELECT s.id AS sid,n.training_enabled,n.training_time,n.water_enabled,n.water_time,n.sleep_enabled,n.sleep_time,n.timezone,n.last_training_date,n.last_water_date,n.last_sleep_date FROM notification_settings n JOIN push_subscriptions s ON s.id=n.subscription_id ORDER BY s.id").all();
    const now=new Date();
    const schedules=(rows.results||[]).map(row=>{
      let local={};
      try{local=new Intl.DateTimeFormat("en-CA",{timeZone:row.timezone,hour:"2-digit",minute:"2-digit",year:"numeric",month:"2-digit",day:"2-digit",hourCycle:"h23"}).formatToParts(now).reduce((a,p)=>(a[p.type]=p.value,a),{});}catch{}
      return {subscriptionId:row.sid,timezone:row.timezone,localTime:local.hour&&local.minute?local.hour+":"+local.minute:null,today:local.year&&local.month&&local.day?local.year+"-"+local.month+"-"+local.day:null,training:{enabled:!!row.training_enabled,time:row.training_time,lastSent:row.last_training_date},water:{enabled:!!row.water_enabled,time:row.water_time,lastSent:row.last_water_date},sleep:{enabled:!!row.sleep_enabled,time:row.sleep_time,lastSent:row.last_sleep_date}};
    });
    return json({ok:true,serverTime:now.toISOString(),subscriptions:(await env.DB.prepare("SELECT COUNT(*) AS count FROM push_subscriptions").first())?.count||0,schedules},200,origin);
  }
  if(path==="/api/push/test") {
    const rows=await env.DB.prepare("SELECT id,subscription_json FROM push_subscriptions").all();
    let sent=0,failed=0;
    const diagnostics=[];
    for(const row of rows.results||[]) {
      try {
        const res=await sendWebPush(JSON.parse(row.subscription_json),{title:"⚔️ ESPARTA",body:"¡Las notificaciones Push están funcionando!",tag:"esparta-test"},env);
        if(res.ok) sent++;
        else { failed++; diagnostics.push({id:row.id,status:res.status,detail:(await res.text()).slice(0,300)}); }
      } catch(e) { failed++; diagnostics.push({id:row.id,error:String(e?.message||e).slice(0,300)}); }
    }
    return json({ok:sent>0,sent,failed,diagnostics},200,origin);
  }
  return json({error:"Ruta Push no encontrada."},404,origin);
}
async function runPushSchedule(env) {
  const rows=await env.DB.prepare("SELECT s.id AS sid,s.subscription_json,n.* FROM notification_settings n JOIN push_subscriptions s ON s.id=n.subscription_id WHERE n.training_enabled=1 OR n.water_enabled=1 OR n.sleep_enabled=1").all();
  const now=new Date();
  for(const row of rows.results||[]) {
    let local;
    try{local=new Intl.DateTimeFormat("en-CA",{timeZone:row.timezone,hour:"2-digit",minute:"2-digit",year:"numeric",month:"2-digit",day:"2-digit",hourCycle:"h23"}).formatToParts(now).reduce((a,p)=>(a[p.type]=p.value,a),{});}catch{continue;}
    const hhmm=local.hour+":"+local.minute, today=local.year+"-"+local.month+"-"+local.day;
    const jobs=[
      ["training",row.training_enabled,row.training_time,row.last_training_date,"⚽ ESPARTA · Entrenamiento","¡Es hora de tu entrenamiento! Calienta y cumple tu sesión con buena técnica."],
      ["water",row.water_enabled,row.water_time,row.last_water_date,"💧 ESPARTA · Hidratación","Tómate un momento para beber agua."],
      ["sleep",row.sleep_enabled,row.sleep_time,row.last_sleep_date,"🌙 ESPARTA · Descanso","Es hora de prepararte para dormir y cuidar tu recuperación."]
    ];
    for(const [key,on,time,last,title,body] of jobs) {
      if(!on||time!==hhmm||last===today) continue;
      try {
        const res=await sendWebPush(JSON.parse(row.subscription_json),{title,body,tag:"esparta-"+key},env);
        if(res.status===404||res.status===410) await env.DB.prepare("DELETE FROM push_subscriptions WHERE id=?").bind(row.sid).run();
        else if(res.ok) await env.DB.prepare("UPDATE notification_settings SET last_"+key+"_date=? WHERE id=?").bind(today,row.id).run();
      } catch(e) { console.error("ESPARTA push schedule error",key,e); }
    }
  }
}
