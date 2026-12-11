// >>> PEGA AQUÍ TU CLAVE DE GOOGLE ENTRE LAS COMILLAS <<<
const CLAVE = "AQ.Ab8RN6LOfwrxsli_jBie6QRXvAoYeVVb9J9OZ6l6aKOrI7uqWg";

const MODEL = process.env.MODEL || "gemini-3.5-flash-lite";
const IMG_MODEL = process.env.IMAGE_MODEL || "gemini-3.1-flash-image";
const LIMIT = 40;
const hits = new Map();
const out = (code, obj) => ({ statusCode: code, headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) });
const url = (m) => `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`;

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return out(405, { error: "Método no permitido" });
  const KEY = process.env.GEMINI_API_KEY || CLAVE;
  if (!KEY || KEY === "PEGA_AQUI_TU_CLAVE") return out(500, { error: "Falta pegar la clave dentro del archivo chat.js." });

  const ip = String(event.headers["x-nf-client-connection-ip"] || "x").split(",")[0];
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 60000);
  if (arr.length >= LIMIT) return out(429, { error: "Demasiadas peticiones. Espera un minuto." });
  arr.push(now); hits.set(ip, arr);

  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return out(400, { error: "Petición no válida" }); }

  const call = async (model, payload) => {
    const r = await fetch(url(model), { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": KEY }, body: JSON.stringify(payload) });
    let j = {}; try { j = await r.json(); } catch {}
    return { r, j };
  };
  const partsOf = (j) => (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
  const textOf = (j) => partsOf(j).map(p => p.text || "").join("");
  const fail = (r, j) => r.status === 429
    ? out(429, { error: "Zilerios ha llegado al límite gratuito de Google por ahora." })
    : out(502, { error: (j.error && j.error.message) || "Error del modelo" });

  try {
    if (body.action === "transcribe") {
      if (typeof body.audio !== "string" || body.audio.length > 4.5e6) return out(400, { error: "Audio no válido" });
      const { r, j } = await call(MODEL, { contents: [{ role: "user", parts: [
        { inlineData: { mimeType: "audio/wav", data: body.audio } },
        { text: "Transcribe literalmente este audio, en el idioma en que se habla. Devuelve solo la transcripción, sin comentarios." }] }] });
      if (!r.ok) return fail(r, j);
      return out(200, { text: textOf(j) });
    }

    if (body.action === "image") {
  const prompt = String(body.prompt || "").trim().slice(0, 4000);

  if (!prompt) {
    return out(400, { error: "Falta la descripción" });
  }

  const imagePrompt = `
Create exactly the image described by the user.

Follow the requested subject, objects, composition,
environment, colors and artistic style.

Do not replace the requested subject with a different one.
Do not add unrelated objects or scenes.
Prioritize visual accuracy, detail, realistic lighting
and high image quality.

User request:
${prompt}
`;

  const r = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/interactions",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": KEY
      },
      body: JSON.stringify({
        model: "gemini-3.1-flash-image",
        input: imagePrompt,
        response_format: {
          type: "image",
          mime_type: "image/png",
          image_size: "2K",
          aspect_ratio: "1:1"
        }
      })
    }
  );

  let j = {};
  try {
    j = await r.json();
  } catch {}

  if (!r.ok) return fail(r, j);

  const data = j.output_image;

  if (!data || !data.data) {
    return out(502, {
      error: "El modelo no ha devuelto ninguna imagen."
    });
  }

  return out(200, {
    image: `data:${data.mime_type || "image/png"};base64,${data.data}`
  });
}

    if (body.action === "title") {
      const t = String(body.text || "").slice(0, 900);
      const { r, j } = await call(MODEL, { contents: [{ role: "user", parts: [{ text:
        "Escribe un título muy corto (máximo 5 palabras, sin comillas ni punto final) que describa de qué trata esta conversación, en el idioma del usuario. Devuelve solo el título.\n\n" + t }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 100 } });
      if (!r.ok) return fail(r, j);
      return out(200, { text: textOf(j).trim() });
    }

    // Chat
    const contents = [];
    for (const m of (body.messages || []).slice(-40)) {
      const role = m.role === "assistant" ? "model" : "user";
      const text = String(m.content || "").slice(0, 60000);
      if (!text) continue;
      if (contents.length && contents[contents.length - 1].role === role) contents[contents.length - 1].parts[0].text += "\n\n" + text;
      else contents.push({ role, parts: [{ text }] });
    }
    while (contents.length && contents[0].role !== "user") contents.shift();
    if (!contents.length || contents[contents.length - 1].role !== "user") return out(400, { error: "Mensaje vacío" });

    const imgs = (body.images || []).slice(0, 4).filter(d => typeof d === "string" && d.length < 4e6);
    const pdfs = (body.pdfs || []).slice(0, 1).filter(d => typeof d === "string" && d.length < 4.5e6);
    const last = contents[contents.length - 1];
    last.parts = [...pdfs.map(data => ({ inlineData: { mimeType: "application/pdf", data } })), ...imgs.map(data => ({ inlineData: { mimeType: "image/jpeg", data } })), ...last.parts];

    const cfg = { temperature: 0.5, maxOutputTokens: 3000 };
    let res;
    if (body.search) {
      res = await call(MODEL, { contents, tools: [{ google_search: {} }], generationConfig: cfg });
      if (!res.r.ok) res = await call(MODEL, { contents, generationConfig: cfg });
    } else res = await call(MODEL, { contents, generationConfig: cfg });
    if (!res.r.ok) return fail(res.r, res.j);
    return out(200, { text: textOf(res.j) || "(sin respuesta)" });
  } catch (e) {
    return out(502, { error: "No se pudo contactar con el modelo." });
  }
};