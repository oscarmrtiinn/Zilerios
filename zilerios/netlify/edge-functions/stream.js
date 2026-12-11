// >>> PEGA AQUÍ TU CLAVE DE GOOGLE ENTRE LAS COMILLAS <<<
const CLAVE = "AQ.Ab8RN6LOfwrxsli_jBie6QRXvAoYeVVb9J9OZ6l6aKOrI7uqWg";

const MODEL = "gemini-3.5-flash-lite";
const LIMIT = 40;
const hits = new Map();
const json = (code, obj) => new Response(JSON.stringify(obj), { status: code, headers: { "Content-Type": "application/json" } });

export default async (request, context) => {
  if (request.method !== "POST") return json(405, { error: "Método no permitido" });
  let KEY = CLAVE;
  try { const e = Netlify.env.get("GEMINI_API_KEY"); if (e) KEY = e; } catch {}
  if (!KEY || KEY === "PEGA_AQUI_TU_CLAVE") return json(500, { error: "Falta pegar la clave dentro del archivo stream.js." });

  const ip = String((context && context.ip) || "x");
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 60000);
  if (arr.length >= LIMIT) return json(429, { error: "Demasiadas peticiones. Espera un minuto." });
  arr.push(now); hits.set(ip, arr);

  let body;
  try { body = await request.json(); } catch { return json(400, { error: "Petición no válida" }); }

  const contents = [];
  for (const m of (body.messages || []).slice(-40)) {
    const role = m.role === "assistant" ? "model" : "user";
    const text = String(m.content || "").slice(0, 60000);
    if (!text) continue;
    if (contents.length && contents[contents.length - 1].role === role) contents[contents.length - 1].parts[0].text += "\n\n" + text;
    else contents.push({ role, parts: [{ text }] });
  }
  while (contents.length && contents[0].role !== "user") contents.shift();
  if (!contents.length || contents[contents.length - 1].role !== "user") return json(400, { error: "Mensaje vacío" });

  const imgs = (body.images || []).slice(0, 4).filter(d => typeof d === "string" && d.length < 4e6);
  const pdfs = (body.pdfs || []).slice(0, 1).filter(d => typeof d === "string" && d.length < 4.5e6);
  const last = contents[contents.length - 1];
  last.parts = [...pdfs.map(data => ({ inlineData: { mimeType: "application/pdf", data } })), ...imgs.map(data => ({ inlineData: { mimeType: "image/jpeg", data } })), ...last.parts];

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:streamGenerateContent?alt=sse`;
  const go = (payload) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": KEY }, body: JSON.stringify(payload) });
  const cfg = { temperature: 0.5, maxOutputTokens: 8192 };

  let r;
  try {
    r = body.search ? await go({ contents, tools: [{ google_search: {} }], generationConfig: cfg }) : await go({ contents, generationConfig: cfg });
    if (!r.ok && body.search) r = await go({ contents, generationConfig: cfg });
  } catch { return json(502, { error: "No se pudo contactar con el modelo." }); }

  if (!r.ok) {
    let j = {}; try { j = await r.json(); } catch {}
    if (r.status === 429) return json(429, { error: "Zilerios ha llegado al límite gratuito de Google por ahora." });
    return json(502, { error: (j.error && j.error.message) || "Error del modelo" });
  }

  const dec = new TextDecoder(), enc = new TextEncoder();
  let buf = "";
  const tr = new TransformStream({
    transform(chunk, ctrl) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith("data:")) continue;
        try {
          const j = JSON.parse(line.slice(5));
          const parts = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
          const t = parts.map(p => p.text || "").join("");
          if (t) ctrl.enqueue(enc.encode(t));
        } catch {}
      }
    }
  });
  return new Response(r.body.pipeThrough(tr), { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
};

export const config = { path: "/api/chat" };