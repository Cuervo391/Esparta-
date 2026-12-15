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
    if (new URL(request.url).pathname !== "/api/ai") return json({ error: "Ruta no encontrada." }, 404, allowed);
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
        const model = env.GEMINI_MODEL || "gemini-2.5-flash";
        upstream = "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent?key=" + encodeURIComponent(key);
        payload = { contents: body.contents, generationConfig: body.generationConfig || { temperature: 0.7 } };
      } else if (provider === "groq" || provider === "openai") {
        key = provider === "groq" ? env.GROQ_API_KEY : env.OPENAI_API_KEY;
        if (!key) return json({ error: "Falta configurar la clave del proveedor elegido en Cloudflare." }, 503, allowed);
        const model = provider === "groq" ? (env.GROQ_MODEL || "meta-llama/llama-4-scout-17b-16e-instruct") : (env.OPENAI_MODEL || "gpt-4.1-mini");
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
  }
};
