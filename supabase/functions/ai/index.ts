// Edge Function "ai": todo lo que necesita una API key de IA (Claude, Gemini o ChatGPT) pasa
// por aquí, para que las keys nunca lleguen al navegador.
//
// Acciones (POST JSON { action, ... }):
//   save_api_key   { provider, api_key }       (solo admin) guarda cifrada la key de un proveedor
//                                               (anthropic, google, openai; "" para borrarla)
//   generate_week  { week_start, instructions, variants, leftovers } genera los platos de la semana
//                                               (variants: permite platos distintos por miembro;
//                                               leftovers: lo que sobró de la compra anterior)
//   ingredients    { week_start }               calcula ingredientes de hasta 6 platos pendientes
//   regenerate     { item_id, hint }            cambia un plato (común o de un miembro) por otro
//   recipe         { item_id }                  escribe la receta de un plato que ya tiene ingredientes
//                                               (los platos nuevos ya la traen con "ingredients" y "regenerate")
//   merge_list     { names }                    junta productos repetidos de la lista de la compra
//   save_supermarket   { id?, name, url, username, password?, clear_password?, is_main }
//                                               (solo admin) crea o edita un supermercado; la contraseña
//                                               se guarda cifrada y nunca se devuelve
//   delete_supermarket { id }                   (solo admin) borra un supermercado y su contraseña
//   market_login       { id }                   (cualquier miembro de la familia) usuario y contraseña de un
//                                               supermercado, para que la app Android rellene el formulario
//                                               de entrada de la web del súper
//   ai_status                                   IA en uso, si tiene key propia y, si no, los usos de prueba del mes
//
// La IA que se usa es families.ai_provider con su modelo families.ai_model (se eligen con la
// función SQL update_family). Si usa Claude y no tiene key, las acciones de IA usan la clave de prueba
// (secreto ANTHROPIC_API_KEY_DEFAULT) con límite de usos: ver "Clave de prueba" más abajo.

import Anthropic from "npm:@anthropic-ai/sdk@1.7.0";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.119.0";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SECTIONS = [
  "Frutas y verduras", "Carne", "Pescado", "Lácteos y huevos", "Panadería",
  "Despensa", "Congelados", "Bebidas", "Droguería y limpieza", "Otros",
];
const MEALS = ["desayuno", "comida", "cena"];
const DAY_NAMES = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];

const SYSTEM =
  "Eres un planificador de menús familiares en España. Propones platos caseros, realistas, variados y " +
  "equilibrados, con ingredientes fáciles de encontrar en un supermercado español (por ejemplo Dia). " +
  "Las alergias e intolerancias son obligatorias: nunca incluyas un ingrediente al que alguien sea alérgico. " +
  "Ten en cuenta lo que gusta y lo que no gusta a cada miembro. " +
  "Escribe los nombres de los platos en español, cortos y claros.";

class UserError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

type Family = {
  id: string; name: string; ai_model: string; servings: number; meals: string[]; tips: string;
};
type Ingredient = { name: string; quantity: string; section: string };
type Recipe = { minutes: number; steps: string[] };
type MenuItem = {
  id: number; day: number; meal: string; dish: string; notes: string; ingredients: Ingredient[] | null;
  members: string[] | null; recipe?: Recipe | null;
};
type Member = { id: string; name: string; notes: string; label: string; portions: number };

// ---------- Cifrado de la API key (AES-GCM) ----------

async function cryptoKey(): Promise<CryptoKey> {
  const hex = Deno.env.get("APP_ENCRYPTION_KEY") ?? "";
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new UserError(
      "Falta configurar el secreto APP_ENCRYPTION_KEY de la función (64 caracteres hexadecimales). Mira el README.",
      500,
    );
  }
  const raw = new Uint8Array(hex.match(/../g)!.map((b) => parseInt(b, 16)));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function encrypt(plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await cryptoKey(), new TextEncoder().encode(plain)),
  );
  return `v1:${b64(iv)}:${b64(ct)}`;
}

async function decrypt(stored: string): Promise<string> {
  const [v, iv, ct] = stored.split(":");
  if (v !== "v1") throw new Error("formato de cifrado desconocido");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await cryptoKey(), unb64(ct));
  return new TextDecoder().decode(pt);
}

// ---------- Proveedores de IA (Claude, Gemini, ChatGPT) ----------
//
// Cada familia puede guardar una key por proveedor (tabla family_ai_keys, cifradas) y elige
// cuál usar en families.ai_provider + families.ai_model. Todas las acciones piden un JSON con
// esquema; cada proveedor tiene su forma de pedir "responde con este JSON".

type Provider = "anthropic" | "google" | "openai";
type AiKey = { provider: Provider; key: string };

const PROVIDERS: Record<Provider, { name: string; models: string[]; keyRe: RegExp; keyHelp: string }> = {
  anthropic: {
    name: "Claude",
    models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
    keyRe: /^sk-ant-[A-Za-z0-9_\-]{20,}$/,
    keyHelp: "Eso no parece una API key de Claude (empieza por sk-ant-)",
  },
  google: {
    name: "Gemini",
    models: ["gemini-3.8-flash", "gemini-4-argon", "gemini-3.5-flash-lite"],
    keyRe: /^[A-Za-z0-9_.\-]{30,}$/,
    keyHelp: "Eso no parece una API key de Gemini (se crea en aistudio.google.com, suele empezar por AIza)",
  },
  openai: {
    name: "ChatGPT",
    models: ["gpt-6.2-sol", "gpt-6.3-astra", "gpt-6-luna"],
    keyRe: /^sk-[A-Za-z0-9_\-]{20,}$/,
    keyHelp: "Eso no parece una API key de OpenAI (empieza por sk-)",
  },
};
const PROVIDER_IDS = Object.keys(PROVIDERS) as Provider[];
const isProvider = (p: unknown): p is Provider => typeof p === "string" && PROVIDER_IDS.includes(p as Provider);
// Para compatibilidad con el código de antes (prueba y modelos de Claude)
const MODELS = PROVIDERS.anthropic.models;

// Modelo a usar: el elegido si es de ese proveedor (o uno escrito a mano que no sea de otro);
// si no, el primero de la lista del proveedor.
function modelFor(provider: Provider, model: string): string {
  const m = String(model ?? "").trim();
  const def = PROVIDERS[provider].models[0];
  if (!/^[A-Za-z0-9][A-Za-z0-9._:\-]{1,80}$/.test(m)) return def;
  if (PROVIDERS[provider].models.includes(m)) return m;
  const prefixes: Record<Provider, RegExp> = { anthropic: /^claude-/, google: /^(gemini|gemma)-/, openai: /^(gpt-|o\d|chatgpt-)/ };
  for (const p of PROVIDER_IDS) if (p !== provider && prefixes[p].test(m)) return def;
  return m;
}

async function aiJson<T>(
  ai: AiKey, family: Family, prompt: string, schema: Record<string, unknown>,
  effort: "low" | "medium", maxTokens: number,
): Promise<T> {
  const model = modelFor(ai.provider, family.ai_model);
  const name = PROVIDERS[ai.provider].name;
  const text = ai.provider === "anthropic"
    ? await claudeText(ai.key, model, prompt, schema, effort, maxTokens)
    : ai.provider === "google"
    ? await geminiText(ai.key, model, prompt, schema, maxTokens)
    : await openaiText(ai.key, model, prompt, schema, maxTokens);
  try {
    return JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, "")) as T;
  } catch {
    throw new UserError(`${name} devolvió una respuesta que no se entiende. Inténtalo de nuevo.`, 502);
  }
}

// Errores HTTP comunes de Gemini y OpenAI, en castellano
function httpError(name: string, status: number, msg: string, model: string): UserError {
  if (status === 401 || (status === 400 && /api[ _-]?key/i.test(msg))) return new UserError(`La API key de ${name} no es válida.`, 400);
  if (status === 403) return new UserError(`La API key de ${name} no tiene permiso para usar ${model}.`, 400);
  if (status === 404) return new UserError(`${name} no tiene el modelo "${model}". Elige otro en Familia > Inteligencia artificial.`, 400);
  if (status === 429) {
    if (/quota|billing|credit|insufficient/i.test(msg)) return new UserError(`La cuenta de ${name} no tiene saldo o cuota suficiente.`, 400);
    return new UserError(`Se alcanzó el límite de uso de ${name}. Prueba en un minuto.`, 429);
  }
  if (status >= 500) return new UserError(`${name} está fallando ahora mismo. Inténtalo de nuevo.`, 502);
  return new UserError(`${name} rechazó la petición: ${msg}`, 400);
}

// fetch con 2 reintentos si el servidor del proveedor falla o está saturado
async function postJson(name: string, model: string, url: string, headers: Record<string, string>, body: unknown) {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    } catch {
      if (attempt < 2) continue;
      throw new UserError(`No se pudo conectar con ${name}. Inténtalo de nuevo.`, 502);
    }
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    if ((res.status >= 500 || (res.status === 429 && !/quota|billing/i.test(JSON.stringify(data)))) && attempt < 2) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    throw httpError(name, res.status, String(data?.error?.message ?? res.statusText), model);
  }
}

async function claudeText(
  apiKey: string, model: string, prompt: string, schema: Record<string, unknown>,
  effort: "low" | "medium", maxTokens: number,
): Promise<string> {
  const client = new Anthropic({ apiKey, maxRetries: 2 });
  // En Opus y Sonnet activamos "fallbacks": si el modelo rechaza la petición por precaución,
  // la API la reintenta sola con otro modelo. Haiku (y modelos escritos a mano) no.
  const withFallback = model === "claude-opus-5-5" || model === "claude-sonnet-5-5";
  let response;
  try {
    response = await client.beta.messages.create({
      model,
      max_tokens: maxTokens,
      system: SYSTEM,
      messages: [{ role: "user", content: prompt }],
      output_config: { effort, format: { type: "json_schema", schema } },
      ...(withFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } : {}),
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new UserError("La API key de Claude no es válida.", 400);
    if (e instanceof Anthropic.PermissionDeniedError) throw new UserError("La API key de Claude no tiene permiso para este modelo.", 400);
    if (e instanceof Anthropic.NotFoundError) throw new UserError(`Claude no tiene el modelo "${model}". Elige otro en Familia > Inteligencia artificial.`, 400);
    if (e instanceof Anthropic.RateLimitError) throw new UserError("Se alcanzó el límite de uso de Claude. Prueba en un minuto.", 429);
    if (e instanceof Anthropic.BadRequestError) {
      const msg = String(e.message);
      if (/credit/i.test(msg)) throw new UserError("La cuenta de Claude no tiene saldo suficiente.", 400);
      throw new UserError("Claude rechazó la petición: " + msg, 400);
    }
    if (e instanceof Anthropic.APIConnectionError) throw new UserError("No se pudo conectar con Claude. Inténtalo de nuevo.", 502);
    if (e instanceof Anthropic.APIError) throw new UserError("Error de Claude: " + e.message, 502);
    throw e;
  }
  if (response.stop_reason === "refusal") {
    throw new UserError("Claude no ha querido generar esta respuesta. Prueba a cambiar las indicaciones.", 422);
  }
  if (response.stop_reason === "max_tokens") {
    throw new UserError("La respuesta de Claude se cortó por longitud. Inténtalo de nuevo.", 502);
  }
  return response.content
    .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
}

// Gemini (API de Google AI Studio): generateContent con salida JSON según esquema
async function geminiText(
  apiKey: string, model: string, prompt: string, schema: Record<string, unknown>, maxTokens: number,
): Promise<string> {
  const data = await postJson(
    "Gemini", model,
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    { "x-goog-api-key": apiKey },
    {
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseJsonSchema: schema,
        // En Gemini el razonamiento interno cuenta dentro de este límite: damos margen
        maxOutputTokens: maxTokens * 2,
      },
    },
  );
  if (data?.promptFeedback?.blockReason) {
    throw new UserError("Gemini no ha querido generar esta respuesta. Prueba a cambiar las indicaciones.", 422);
  }
  const cand = data?.candidates?.[0];
  const reason = String(cand?.finishReason ?? "");
  if (reason === "MAX_TOKENS") throw new UserError("La respuesta de Gemini se cortó por longitud. Inténtalo de nuevo.", 502);
  if (reason && reason !== "STOP") {
    throw new UserError("Gemini no ha querido generar esta respuesta. Prueba a cambiar las indicaciones.", 422);
  }
  const text = (cand?.content?.parts ?? [])
    .filter((p: { text?: string; thought?: boolean }) => typeof p.text === "string" && !p.thought)
    .map((p: { text: string }) => p.text).join("");
  if (!text) throw new UserError("Gemini no devolvió nada. Inténtalo de nuevo.", 502);
  return text;
}

// ChatGPT (API de OpenAI): Chat Completions con Structured Outputs (json_schema estricto)
async function openaiText(
  apiKey: string, model: string, prompt: string, schema: Record<string, unknown>, maxTokens: number,
): Promise<string> {
  const data = await postJson(
    "ChatGPT", model, "https://api.openai.com/v1/chat/completions",
    { Authorization: `Bearer ${apiKey}` },
    {
      model,
      messages: [{ role: "system", content: SYSTEM }, { role: "user", content: prompt }],
      response_format: { type: "json_schema", json_schema: { name: "respuesta", strict: true, schema } },
      // El razonamiento interno cuenta dentro de este límite: damos margen
      max_completion_tokens: maxTokens * 2,
    },
  );
  const choice = data?.choices?.[0];
  if (choice?.message?.refusal) {
    throw new UserError("ChatGPT no ha querido generar esta respuesta. Prueba a cambiar las indicaciones.", 422);
  }
  if (choice?.finish_reason === "length") throw new UserError("La respuesta de ChatGPT se cortó por longitud. Inténtalo de nuevo.", 502);
  if (choice?.finish_reason === "content_filter") {
    throw new UserError("ChatGPT no ha querido generar esta respuesta. Prueba a cambiar las indicaciones.", 422);
  }
  const text = String(choice?.message?.content ?? "");
  if (!text) throw new UserError("ChatGPT no devolvió nada. Inténtalo de nuevo.", 502);
  return text;
}

// ---------- Contexto de la familia ----------

async function familyContext(db: SupabaseClient, family: Family) {
  const { data: members, error } = await db
    .from("profiles").select("id, name, notes, double_portion").eq("family_id", family.id).order("created_at");
  if (error) throw error;
  const { data: prefs, error: e2 } = await db.from("preferences").select("user_id, kind, item").order("item");
  if (e2) throw e2;
  // Nombres únicos para que Claude pueda decir para quién es cada plato
  const list: Member[] = [];
  const used = new Set<string>();
  for (const m of members ?? []) {
    const base = String(m.name || "Sin nombre").trim().slice(0, 60);
    let label = base, n = 2;
    while (used.has(label.toLowerCase())) label = `${base} (${n++})`;
    used.add(label.toLowerCase());
    list.push({ id: m.id, name: m.name, notes: m.notes, label, portions: m.double_portion ? 2 : 1 });
  }
  const lines = ["Miembros de la familia:"];
  for (const m of list) {
    const mine = (k: string) => (prefs ?? []).filter((p) => p.user_id === m.id && p.kind === k).map((p) => p.item);
    const like = mine("like"), dislike = mine("dislike"), allergy = mine("allergy");
    lines.push(
      `- ${m.label}${m.notes ? ` (${m.notes})` : ""}${m.portions > 1 ? " (come ración doble)" : ""}: le gusta: ${like.join(", ") || "—"}; ` +
        `NO le gusta: ${dislike.join(", ") || "—"}; ALERGIAS/INTOLERANCIAS: ${allergy.join(", ") || "ninguna"}`,
    );
  }
  const servings = family.servings > 0 ? family.servings : Math.max(1, list.reduce((n, m) => n + m.portions, 0));
  lines.push("", `Raciones por comida: ${servings}`);
  const tips = (family.tips ?? "").split("\n").map((t) => t.trim()).filter(Boolean);
  if (tips.length) lines.push("", "Indicaciones permanentes de la familia:", ...tips.map((t) => `- ${t}`));
  return { text: lines.join("\n"), servings, members: list };
}

// Raciones de un plato: los platos propios, las de sus miembros (2 si come el doble); el común, el resto.
function dishServings(item: MenuItem, week: MenuItem[], total: number, portions: Map<string, number>): number {
  const sum = (ids: Iterable<string>) => [...ids].reduce((n, id) => n + (portions.get(id) ?? 0), 0);
  if ((item.members ?? []).length) return sum(new Set(item.members));
  const covered = new Set<string>();
  for (const w of week) {
    if (w.day !== item.day || w.meal !== item.meal || !(w.members ?? []).length || !w.dish) continue;
    for (const id of w.members!) covered.add(id);
  }
  return Math.max(0, total - sum(covered));
}

function namesOf(ids: string[] | null, members: Member[]): string {
  return (ids ?? []).map((id) => members.find((m) => m.id === id)?.label).filter(Boolean).join(", ");
}

const ingredientSchema = {
  type: "array",
  items: {
    type: "object",
    properties: {
      name: {
        type: "string",
        description: 'Producto tal como se compra en el súper, genérico y en singular, sin cómo se prepara ' +
          '(p.ej. "tomate", "pechuga de pollo", "queso rallado"; no "pechuga de pollo troceada")',
      },
      quantity: { type: "string", description: 'Cantidad total para las raciones indicadas, p.ej. "500 g", "2 ud", "1 l"' },
      section: { type: "string", enum: SECTIONS },
    },
    required: ["name", "quantity", "section"],
    additionalProperties: false,
  },
};

// Reglas para que la lista de la compra no repita el mismo producto con nombres distintos
const NAME_RULES =
  "Nombres de ingredientes: escribe el producto tal como se compra en el supermercado, genérico y en singular, " +
  'sin cómo se prepara (nada de "troceado", "picado", "en dados", "fileteado"; eso va en la receta, no en la compra). ' +
  "Usa siempre el mismo nombre para el mismo producto en todos los platos " +
  '(no mezcles "muslo de pollo" y "muslo de pollo troceado", "pan de barra" y "barra de pan", ' +
  '"queso parmesano rallado" y "queso rallado": elige uno y repítelo). ' +
  "Solo usa nombres distintos si en la tienda son productos distintos (tomate y tomate triturado, leche y leche de coco).";

// Receta de cada plato: se pide junto con los ingredientes para que use justo lo que se compra
const recipeSchema = {
  type: "object",
  properties: {
    minutes: { type: "integer", description: "Tiempo total aproximado en minutos" },
    steps: {
      type: "array",
      description: "Pasos en orden, de 3 a 10, cada uno una o dos frases",
      items: { type: "string" },
    },
  },
  required: ["minutes", "steps"],
  additionalProperties: false,
};

const RECIPE_RULES =
  "Receta: pasos cortos y claros para una cocina de casa, en orden, con cantidades, tiempos y fuego cuando importe " +
  '(p.ej. "Sofríe la cebolla 5 min a fuego medio"). Usa SOLO los ingredientes de la lista del plato, más agua, sal, ' +
  "aceite de oliva y especias básicas que hay en cualquier casa; si un paso necesita algo más, añádelo a la lista. " +
  "Aquí sí va cómo se prepara cada cosa (picado, troceado, en dados). " +
  "Las cantidades son para las raciones indicadas del plato.";

function cleanRecipe(r: unknown): Recipe | null {
  const o = r as { minutes?: unknown; steps?: unknown } | null;
  const steps = (Array.isArray(o?.steps) ? o!.steps : [])
    .map((t) => String(t ?? "").trim().slice(0, 500)).filter(Boolean).slice(0, 15);
  if (!steps.length) return null;
  const minutes = Math.round(Number(o?.minutes));
  return { minutes: minutes > 0 && minutes < 24 * 60 ? minutes : 0, steps };
}

// Si falta la columna "recipe", el mensaje dice qué migración ejecutar
function checkRecipeColumn(error: { message?: string } | null) {
  if (!error) return;
  if (/recipe/i.test(error.message ?? "")) {
    throw new UserError("Falta ejecutar la migración 0009_recipes.sql en Supabase (mira el README).", 500);
  }
  throw error;
}

// Nombres que ya salen en otros platos de la semana, para que Claude los reutilice tal cual
function usedNames(week: MenuItem[], skip?: number): string {
  const names = new Map<string, string>();
  for (const w of week) {
    if (w.id === skip) continue;
    for (const i of w.ingredients ?? []) {
      const n = String(i?.name ?? "").trim();
      if (n && !names.has(n.toLowerCase())) names.set(n.toLowerCase(), n);
    }
  }
  const list = [...names.values()].slice(0, 200);
  return list.length
    ? "\nIngredientes que ya están en la lista de esta semana; si necesitas el mismo producto, usa exactamente este nombre: " +
      list.join("; ") + "."
    : "";
}

function cleanIngredients(list: unknown): Ingredient[] {
  if (!Array.isArray(list)) return [];
  return list
    .map((i) => ({
      name: String(i?.name ?? "").trim().slice(0, 120),
      quantity: String(i?.quantity ?? "").trim().slice(0, 60),
      section: SECTIONS.includes(i?.section) ? i.section : "Otros",
    }))
    .filter((i) => i.name);
}

function mondayOf(dateStr: unknown): string {
  const s = String(dateStr ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new UserError("Fecha no válida");
  const d = new Date(s + "T12:00:00Z");
  const dow = (d.getUTCDay() + 6) % 7; // 0 = lunes
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

// ---------- Acciones ----------

async function generateWeek(db: SupabaseClient, family: Family, ai: AiKey, body: Record<string, unknown>) {
  const week = mondayOf(body.week_start);
  const instructions = String(body.instructions ?? "").trim().slice(0, 2000);
  const leftovers = (Array.isArray(body.leftovers) ? body.leftovers : [])
    .map((x) => String(x).trim().slice(0, 120)).filter(Boolean).slice(0, 40);
  const meals = (family.meals ?? []).filter((m) => MEALS.includes(m));
  if (!meals.length) meals.push("comida", "cena");

  const from = new Date(week + "T12:00:00Z");
  from.setUTCDate(from.getUTCDate() - 21);
  const { data: recent } = await db
    .from("menu_items").select("dish").eq("family_id", family.id)
    .gte("week_start", from.toISOString().slice(0, 10)).lt("week_start", week).neq("dish", "");
  const recentDishes = [...new Set((recent ?? []).map((r) => r.dish))];

  const ctx = await familyContext(db, family);
  const variants = body.variants !== false && ctx.members.length > 1;
  let prompt = ctx.text + "\n\n";
  if (recentDishes.length) {
    prompt += "Platos de las últimas semanas (evita repetirlos salvo que se pida):\n- " + recentDishes.join("\n- ") + "\n\n";
  }
  if (instructions) prompt += "Indicaciones para ESTA semana:\n" + instructions + "\n\n";
  if (leftovers.length) {
    prompt +=
      "Les queda en casa de la compra anterior:\n- " + leftovers.join("\n- ") + "\n" +
      "Aprovéchalo en platos que encajen con los gustos de la familia, poniendo primero (lunes a miércoles) lo fresco " +
      "que caduca antes (carne, pescado, verdura, lácteos). En la nota de esos platos pon \"aprovecha el/la …\". " +
      "No fuerces algo que no pegue con nadie.\n\n";
  }
  prompt +=
    `Planifica el menú de lunes (day 0) a domingo (day 6) con estas comidas cada día: ${meals.join(", ")}. ` +
    'Cumple las indicaciones de frecuencia (por ejemplo "pescado 2 veces" significa exactamente dos platos de pescado en la semana). ' +
    'En "notes" pon una nota muy breve (acompañamiento, o "aprovecha sobras del martes"), o deja cadena vacía.';
  if (variants) {
    prompt +=
      "\n\nCada comida tiene un plato común (\"dish\") y, si hace falta, platos distintos para algunos miembros (\"variants\"). " +
      "El plato común lo come todo el que no aparezca en una variante. Reglas:\n" +
      "- Siempre que los gustos encajen, un solo plato común para todos (variants vacío). Es lo normal.\n" +
      "- Si el plato choca con una alergia, con algo que no le gusta a alguien o con sus notas (p. ej. vegetariana), " +
      "dale a esa persona una variante: mejor una versión del mismo plato (sin ese ingrediente, otra proteína…) que un plato totalmente distinto.\n" +
      "- Que nadie coma siempre lo que eligen los demás: reparte a lo largo de la semana los platos favoritos de cada miembro, " +
      "y si a alguien le encanta algo que a otros no, puede tener su variante.\n" +
      "- Las variantes son trabajo extra en la cocina: úsalas solo cuando aporten, normalmente no más de una por comida.\n" +
      "- Nunca pongas a la misma persona en dos variantes de la misma comida.";
  } else {
    prompt += "\nUn solo plato por comida para toda la familia: evita lo que no gusta a algún miembro y prioriza lo que gusta a varios.";
  }

  const variantSchema = {
    type: "array",
    description: "Platos distintos para algunos miembros; vacío si todos comen el plato común",
    items: {
      type: "object",
      properties: {
        for: { type: "array", items: { type: "string", enum: ctx.members.map((m) => m.label) } },
        dish: { type: "string" },
        notes: { type: "string" },
      },
      required: ["for", "dish", "notes"],
      additionalProperties: false,
    },
  };
  const schema = {
    type: "object",
    properties: {
      days: {
        type: "array",
        items: {
          type: "object",
          properties: {
            day: { type: "integer", description: "0 = lunes ... 6 = domingo" },
            meals: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  meal: { type: "string", enum: meals },
                  dish: { type: "string", description: "Plato común" },
                  notes: { type: "string" },
                  ...(variants ? { variants: variantSchema } : {}),
                },
                required: variants ? ["meal", "dish", "notes", "variants"] : ["meal", "dish", "notes"],
                additionalProperties: false,
              },
            },
          },
          required: ["day", "meals"],
          additionalProperties: false,
        },
      },
    },
    required: ["days"],
    additionalProperties: false,
  };
  type VariantOut = { for: string[]; dish: string; notes: string };
  type WeekOut = {
    days: { day: number; meals: { meal: string; dish: string; notes: string; variants?: VariantOut[] }[] }[];
  };
  const idByLabel = new Map(ctx.members.map((m) => [m.label, m.id]));
  const out = await aiJson<WeekOut>(ai, family, prompt, schema, "medium", 16000);

  const rows: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const d of out.days ?? []) {
    if (!(d.day >= 0 && d.day <= 6)) continue;
    for (const m of d.meals ?? []) {
      const key = `${d.day}-${m.meal}`;
      if (!meals.includes(m.meal) || seen.has(key)) continue;
      seen.add(key);
      const taken = new Set<string>();
      const extra: Record<string, unknown>[] = [];
      for (const v of m.variants ?? []) {
        const ids = [...new Set((v.for ?? []).map((l) => idByLabel.get(l)).filter((id): id is string => !!id))]
          .filter((id) => !taken.has(id));
        const dish = String(v.dish ?? "").trim().slice(0, 200);
        if (!ids.length || !dish || dish === m.dish) continue;
        ids.forEach((id) => taken.add(id));
        extra.push({
          family_id: family.id, week_start: week, day: d.day, meal: m.meal, members: ids,
          dish, notes: String(v.notes ?? "").slice(0, 500), ingredients: null,
        });
      }
      // Si las variantes cubren a todos, el plato común sobra
      if (taken.size < ctx.members.length || !extra.length) {
        rows.push({
          family_id: family.id, week_start: week, day: d.day, meal: m.meal, members: [],
          dish: String(m.dish ?? "").slice(0, 200), notes: String(m.notes ?? "").slice(0, 500), ingredients: null,
        });
      }
      rows.push(...extra);
    }
  }
  if (!rows.length) throw new UserError("La IA no devolvió ningún plato. Inténtalo de nuevo.", 502);
  const del = await db.from("menu_items").delete().eq("family_id", family.id).eq("week_start", week);
  if (del.error) throw del.error;
  const ins = await db.from("menu_items").insert(rows);
  if (ins.error) throw ins.error;
  return { ok: true, count: rows.length };
}

async function fillIngredients(db: SupabaseClient, family: Family, ai: AiKey, body: Record<string, unknown>) {
  const week = mondayOf(body.week_start);
  const { data: weekRows, error } = await db
    .from("menu_items").select("id, day, meal, dish, notes, ingredients, members")
    .eq("family_id", family.id).eq("week_start", week).order("day").order("id");
  if (error) throw error;
  const all = (weekRows ?? []) as MenuItem[];
  const ctx = await familyContext(db, family);
  const portions = new Map(ctx.members.map((m) => [m.id, m.portions] as [string, number]));
  const withServings = all
    .filter((p) => p.dish && p.ingredients === null)
    .map((p) => ({ ...p, servings: dishServings(p, all, ctx.servings, portions) }));

  // Platos que no come nadie (p. ej. todos tienen su plato propio): sin ingredientes
  for (const p of withServings.filter((p) => p.servings === 0)) {
    const up = await db.from("menu_items").update({ ingredients: [] }).eq("id", p.id).is("ingredients", null);
    if (up.error) throw up.error;
  }
  const pending = withServings.filter((p) => p.servings > 0).slice(0, 5);
  if (!pending.length) return { ok: true, remaining: 0 };

  const prompt =
    ctx.text + "\n\n" +
    "Para cada plato, calcula la lista de ingredientes para comprar y escribe su receta, para las raciones que se " +
    "indican en cada uno (algunos platos son solo para algún miembro). " +
    "No incluyas agua, sal ni aceite de oliva salvo cantidades grandes. Usa cantidades de compra realistas.\n" +
    NAME_RULES + "\n" + RECIPE_RULES + usedNames(all) + "\n\nPlatos:\n" +
    pending.map((p) => {
      const who = (p.members ?? []).length ? `, solo para ${namesOf(p.members, ctx.members)}` : "";
      return `- id ${p.id} (${p.servings} ${p.servings === 1 ? "ración" : "raciones"}${who}): ${p.dish}${p.notes ? ` (${p.notes})` : ""}`;
    }).join("\n");
  const schema = {
    type: "object",
    properties: {
      dishes: {
        type: "array",
        items: {
          type: "object",
          properties: { id: { type: "integer" }, ingredients: ingredientSchema, recipe: recipeSchema },
          required: ["id", "ingredients", "recipe"],
          additionalProperties: false,
        },
      },
    },
    required: ["dishes"],
    additionalProperties: false,
  };
  const out = await aiJson<{ dishes: { id: number; ingredients: unknown; recipe: unknown }[] }>(
    ai, family, prompt, schema, "low", 20000,
  );
  const byId = new Map(out.dishes.map((d) => [Number(d.id), d]));
  for (const p of pending) {
    // Si Claude se salta un plato lo dejamos con lista vacía para no entrar en bucle
    const got = byId.get(Number(p.id));
    const ingredients = cleanIngredients(got?.ingredients ?? []);
    const up = await db.from("menu_items").update({ ingredients, recipe: cleanRecipe(got?.recipe) })
      .eq("id", p.id).is("ingredients", null);
    checkRecipeColumn(up.error);
  }
  const { count } = await db
    .from("menu_items").select("id", { count: "exact", head: true })
    .eq("family_id", family.id).eq("week_start", week).is("ingredients", null).neq("dish", "");
  return { ok: true, remaining: count ?? 0 };
}

async function regenerate(db: SupabaseClient, family: Family, ai: AiKey, body: Record<string, unknown>) {
  const { data: item, error } = await db.from("menu_items").select("*").eq("id", Number(body.item_id)).maybeSingle();
  if (error) throw error;
  if (!item) throw new UserError("Plato no encontrado", 404);
  const { data: weekData } = await db
    .from("menu_items").select("id, day, meal, dish, notes, ingredients, members")
    .eq("family_id", family.id).eq("week_start", item.week_start);
  const week = (weekData ?? []) as MenuItem[];
  const hint = String(body.hint ?? "").trim().slice(0, 500);
  const ctx = await familyContext(db, family);
  const portions = new Map(ctx.members.map((m) => [m.id, m.portions] as [string, number]));
  let prompt = ctx.text + "\n\nMenú actual de la semana:\n";
  for (const w of week) {
    if (w.id === item.id || !w.dish) continue;
    const who = (w.members ?? []).length ? ` (solo ${namesOf(w.members, ctx.members)})` : "";
    prompt += `- ${DAY_NAMES[w.day]} ${w.meal}: ${w.dish}${who}\n`;
  }
  const own = (item.members ?? []).length > 0;
  const others = week.filter((w) => w.day === item.day && w.meal === item.meal && w.id !== item.id && w.dish);
  const covered = others.flatMap((w) => w.members ?? []);
  let forWhom = "";
  if (own) {
    const common = others.find((w) => !(w.members ?? []).length);
    forWhom = ` SOLO para ${namesOf(item.members, ctx.members)} (piensa en sus gustos y alergias` +
      (common ? `; los demás comen "${common.dish}", puede ser una versión de ese plato` : "") + ")";
  } else if (covered.length) {
    const rest = ctx.members.filter((m) => !covered.includes(m.id)).map((m) => m.label).join(", ");
    forWhom = ` para ${rest || "el resto"} (los demás tienen ya su plato propio)`;
  }
  prompt +=
    `\nPropón un plato NUEVO para el ${DAY_NAMES[item.day]} (${item.meal})${forWhom}` +
    (item.dish ? ` que sustituya a "${item.dish}"` : "") + " y no repita lo que ya hay en la semana.";
  if (hint) prompt += `\nPetición concreta: ${hint}`;
  const servings = Math.max(1, dishServings(item as MenuItem, week, ctx.servings, portions));
  prompt += `\nIncluye los ingredientes a comprar y la receta, para ${servings} ${servings === 1 ? "ración" : "raciones"} (sin agua ni sal en los ingredientes). En notes, una nota muy breve o cadena vacía.`;
  prompt += "\n" + NAME_RULES + "\n" + RECIPE_RULES + usedNames(week, item.id);
  const schema = {
    type: "object",
    properties: {
      dish: { type: "string" }, notes: { type: "string" }, ingredients: ingredientSchema, recipe: recipeSchema,
    },
    required: ["dish", "notes", "ingredients", "recipe"],
    additionalProperties: false,
  };
  const out = await aiJson<{ dish: string; notes: string; ingredients: unknown; recipe: unknown }>(
    ai, family, prompt, schema, "low", 10000,
  );
  const up = await db.from("menu_items").update({
    dish: String(out.dish).slice(0, 200), notes: String(out.notes ?? "").slice(0, 500),
    ingredients: cleanIngredients(out.ingredients), recipe: cleanRecipe(out.recipe),
  }).eq("id", item.id);
  checkRecipeColumn(up.error);
  return { ok: true };
}

// Receta de un plato que ya tiene sus ingredientes (platos de antes de que hubiera recetas):
// se escribe con esos ingredientes para que cuadre con lo que se ha comprado
async function writeRecipe(db: SupabaseClient, family: Family, ai: AiKey, body: Record<string, unknown>) {
  const { data: item, error } = await db.from("menu_items").select("*").eq("id", Number(body.item_id)).maybeSingle();
  if (error) throw error;
  if (!item || item.family_id !== family.id) throw new UserError("Plato no encontrado", 404);
  if (!item.dish) throw new UserError("Este plato está vacío");
  const ingredients = (item.ingredients ?? []) as Ingredient[];
  if (!ingredients.length) throw new UserError("Calcula antes los ingredientes de este plato.");
  const { data: weekData } = await db
    .from("menu_items").select("id, day, meal, dish, notes, ingredients, members")
    .eq("family_id", family.id).eq("week_start", item.week_start);
  const ctx = await familyContext(db, family);
  const portions = new Map(ctx.members.map((m) => [m.id, m.portions] as [string, number]));
  const servings = Math.max(1, dishServings(item as MenuItem, (weekData ?? []) as MenuItem[], ctx.servings, portions));
  const who = (item.members ?? []).length ? `, solo para ${namesOf(item.members, ctx.members)}` : "";
  const prompt =
    ctx.text + "\n\n" +
    `Escribe la receta de "${item.dish}"${item.notes ? ` (${item.notes})` : ""} para ${servings} ` +
    `${servings === 1 ? "ración" : "raciones"}${who}.\n` + RECIPE_RULES + "\n\nIngredientes comprados:\n" +
    ingredients.map((i) => `- ${i.name}${i.quantity ? ` (${i.quantity})` : ""}`).join("\n");
  const out = await aiJson<{ recipe: unknown }>(ai, family, prompt, {
    type: "object", properties: { recipe: recipeSchema }, required: ["recipe"], additionalProperties: false,
  }, "low", 6000);
  const recipe = cleanRecipe(out.recipe);
  if (!recipe) throw new UserError("La IA no devolvió la receta. Inténtalo de nuevo.", 502);
  const up = await db.from("menu_items").update({ recipe }).eq("id", item.id);
  checkRecipeColumn(up.error);
  return { ok: true, recipe };
}

// Repaso final de la lista: Claude dice qué nombres son el mismo producto y la app suma las cantidades
async function mergeList(family: Family, ai: AiKey, body: Record<string, unknown>) {
  const names = (Array.isArray(body.names) ? body.names : [])
    .map((n) => String(n ?? "").trim().slice(0, 150)).filter(Boolean).slice(0, 300);
  if (names.length < 2) return { ok: true, groups: [] };
  const prompt =
    "Esta es una lista de la compra numerada. Busca los productos que están repetidos con nombres distintos y " +
    "que en el supermercado son el mismo producto (p.ej. \"muslo de pollo\" y \"muslo de pollo troceado\"; " +
    "\"queso parmesano rallado\" y \"queso rallado\"; \"pan de barra\" y \"barra de pan\"). " +
    "No juntes productos que se compran por separado (tomate y tomate triturado, leche y leche de coco, ajo y ajo en polvo, cebolla y cebolla morada). " +
    "Devuelve solo los grupos de 2 o más elementos, con el nombre a usar en la lista (corto, como se compra) " +
    "y los números de sus elementos. Si no hay repetidos, devuelve una lista vacía.\n\n" +
    names.map((n, i) => `${i}. ${n}`).join("\n");
  const schema = {
    type: "object",
    properties: {
      groups: {
        type: "array",
        items: {
          type: "object",
          properties: { name: { type: "string" }, items: { type: "array", items: { type: "integer" } } },
          required: ["name", "items"],
          additionalProperties: false,
        },
      },
    },
    required: ["groups"],
    additionalProperties: false,
  };
  const out = await aiJson<{ groups: { name: string; items: number[] }[] }>(
    ai, family, prompt, schema, "low", 8000,
  );
  const seen = new Set<number>();
  const groups = (out.groups ?? []).map((g) => ({
    name: String(g.name ?? "").trim().slice(0, 150),
    items: [...new Set((g.items ?? []).map(Number))]
      .filter((i) => Number.isInteger(i) && i >= 0 && i < names.length && !seen.has(i) && (seen.add(i), true))
      .map((i) => names[i]),
  })).filter((g) => g.name && g.items.length >= 2);
  return { ok: true, groups };
}

// ---------- Supermercados (usuario y contraseña para el agente de compra) ----------

async function supermarketAction(
  admin: SupabaseClient, familyId: string, action: string, body: Record<string, unknown>,
) {
  const id = body.id ? String(body.id) : null;
  if (id) {
    const { data: own } = await admin.from("supermarkets").select("id").eq("id", id).eq("family_id", familyId).maybeSingle();
    if (!own) throw new UserError("Ese supermercado no existe", 404);
  }

  if (action === "delete_supermarket") {
    if (!id) throw new UserError("Falta el supermercado a borrar");
    const del = await admin.from("supermarkets").delete().eq("id", id).eq("family_id", familyId);
    if (del.error) throw del.error;
    return { ok: true };
  }

  const name = String(body.name ?? "").trim().slice(0, 80);
  let url = String(body.url ?? "").trim();
  const username = String(body.username ?? "").trim().slice(0, 200);
  const password = String(body.password ?? "");
  const clearPassword = body.clear_password === true;
  const isMain = body.is_main === true;
  if (!name) throw new UserError("Ponle un nombre al supermercado");
  if (url && !/^https?:\/\//i.test(url)) url = "https://" + url;
  try {
    const u = new URL(url);
    if (!["http:", "https:"].includes(u.protocol) || !u.hostname.includes(".")) throw new Error();
  } catch {
    throw new UserError("La web no es válida (p. ej. https://www.dia.es)");
  }
  if (url.length > 300) throw new UserError("La web es demasiado larga");
  if (password.length > 200) throw new UserError("La contraseña es demasiado larga");

  // Solo uno puede ser el principal
  if (isMain) {
    let q = admin.from("supermarkets").update({ is_main: false }).eq("family_id", familyId).eq("is_main", true);
    if (id) q = q.neq("id", id);
    const r = await q;
    if (r.error) throw r.error;
  }

  const fields: Record<string, unknown> = { name, url, username, is_main: isMain };
  let smId = id;
  if (smId) {
    const r = await admin.from("supermarkets").update(fields).eq("id", smId).eq("family_id", familyId);
    if (r.error) throw r.error;
  } else {
    const { count } = await admin.from("supermarkets").select("id", { count: "exact", head: true }).eq("family_id", familyId);
    if ((count ?? 0) >= 20) throw new UserError("Como mucho 20 supermercados por familia");
    const r = await admin.from("supermarkets").insert({ ...fields, family_id: familyId }).select("id").single();
    if (r.error) throw r.error;
    smId = r.data.id;
  }

  if (password) {
    const r = await admin.from("supermarket_secrets").upsert({
      supermarket_id: smId, password_enc: await encrypt(password), updated_at: new Date().toISOString(),
    });
    if (r.error) throw r.error;
    await admin.from("supermarkets").update({ has_password: true }).eq("id", smId);
  } else if (clearPassword) {
    await admin.from("supermarket_secrets").delete().eq("supermarket_id", smId);
    await admin.from("supermarkets").update({ has_password: false }).eq("id", smId);
  }
  return { ok: true, id: smId };
}

// Usuario y contraseña de un supermercado de la familia, para rellenar su formulario de entrada.
// Solo de la familia de quien llama (familyId sale de su sesión, no del cuerpo).
async function marketLogin(admin: SupabaseClient, familyId: string, body: Record<string, unknown>) {
  const id = String(body.id ?? "");
  if (!id) throw new UserError("Falta el supermercado");
  const { data: sm } = await admin.from("supermarkets").select("id, username, has_password")
    .eq("id", id).eq("family_id", familyId).maybeSingle();
  if (!sm) throw new UserError("Ese supermercado no existe", 404);
  let password = "";
  if (sm.has_password) {
    const { data: sec } = await admin.from("supermarket_secrets").select("password_enc").eq("supermarket_id", sm.id).maybeSingle();
    if (sec) {
      try {
        password = await decrypt(sec.password_enc);
      } catch {
        throw new UserError("No se pudo descifrar la contraseña. Vuelve a guardarla en Familia > Supermercados.", 409);
      }
    }
  }
  return { username: sm.username || "", password };
}

// ---------- Servidor ----------

// ---------- Clave de prueba (por defecto) ----------
//
// Secretos de la función (Edge Functions > Secrets), todos opcionales salvo la clave:
//   ANTHROPIC_API_KEY_DEFAULT  clave de Claude que se usa si la familia no ha puesto la suya
//   AI_TRIAL_FAMILY_LIMIT      llamadas a la IA al mes por familia (por defecto 60)
//   AI_TRIAL_GLOBAL_LIMIT      llamadas al mes entre todas las familias (por defecto 1000; 0 = sin límite)
//   AI_TRIAL_UNTIL             último día de la prueba, AAAA-MM-DD (vacío = sin fecha de fin)
//   AI_TRIAL_MODEL             modelo para la prueba (vacío = el que elija la familia)

type Trial = { key: string; familyLimit: number; globalLimit: number; until: string; model: string };

function trialConfig(): Trial | null {
  const key = (Deno.env.get("ANTHROPIC_API_KEY_DEFAULT") ?? "").trim();
  if (!key) return null;
  const num = (name: string, def: number) => {
    const v = Number(Deno.env.get(name));
    return Number.isFinite(v) && (Deno.env.get(name) ?? "").trim() !== "" ? Math.floor(v) : def;
  };
  const familyLimit = num("AI_TRIAL_FAMILY_LIMIT", 60);
  if (familyLimit <= 0) return null;
  const until = (Deno.env.get("AI_TRIAL_UNTIL") ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(until) && new Date().toISOString().slice(0, 10) > until) return null;
  const model = (Deno.env.get("AI_TRIAL_MODEL") ?? "").trim();
  return {
    key, familyLimit, globalLimit: Math.max(0, num("AI_TRIAL_GLOBAL_LIMIT", 1000)), until,
    model: MODELS.includes(model) ? model : "",
  };
}

// Keys guardadas de la familia (descifradas solo cuando hace falta)
async function familyKeys(admin: SupabaseClient, familyId: string) {
  const { data, error } = await admin.from("family_ai_keys").select("provider, api_key_enc").eq("family_id", familyId);
  if (error) {
    console.error(error);
    throw new UserError("Falta ejecutar la migración 0011_ai_providers.sql en Supabase (mira el README).", 500);
  }
  return (data ?? []).filter((r) => isProvider(r.provider)) as { provider: Provider; api_key_enc: string }[];
}

function activeProvider(family: { ai_provider?: string }): Provider {
  return isProvider(family.ai_provider) ? family.ai_provider : "anthropic";
}

// Para que la app sepa si puede usar la IA y cuántos usos de prueba quedan.
// La prueba (clave de Claude por defecto) solo vale si se usa Claude y la familia no tiene su key.
async function aiStatus(admin: SupabaseClient, family: Family & { ai_provider?: string }) {
  const keys = await familyKeys(admin, family.id);
  const provider = activeProvider(family);
  const own = keys.some((k) => k.provider === provider);
  const trial = trialConfig();
  const base = { provider, own_key: own, providers: keys.map((k) => k.provider), model: modelFor(provider, family.ai_model) };
  if (own || !trial || provider !== "anthropic") return { ...base, trial: null };
  const month = new Date().toISOString().slice(0, 7) + "-01";
  const { data: row } = await admin.from("ai_trial_usage").select("calls").eq("family_id", family.id).eq("month", month).maybeSingle();
  return { ...base, trial: { used: row?.calls ?? 0, limit: trial.familyLimit, until: trial.until || null } };
}

// Guarda (o borra, con api_key "") la key de un proveedor. Si la familia estaba usando un
// proveedor sin key, pasa a usar este; si borra la key del que usa, pasa a otro que tenga key.
async function saveApiKey(admin: SupabaseClient, family: Family & { ai_provider?: string; ai_key_hints?: Record<string, string> }, body: Record<string, unknown>) {
  const provider: Provider = body.provider === undefined ? "anthropic" : (body.provider as Provider);
  if (!isProvider(provider)) throw new UserError("Proveedor de IA desconocido");
  const key = String(body.api_key ?? "").trim();
  const keys = await familyKeys(admin, family.id);
  const hints: Record<string, string> = { ...(family.ai_key_hints ?? {}) };
  const active = activeProvider(family);
  const update: Record<string, unknown> = {};
  if (!key) {
    const del = await admin.from("family_ai_keys").delete().eq("family_id", family.id).eq("provider", provider);
    if (del.error) throw del.error;
    delete hints[provider];
    const other = keys.find((k) => k.provider !== provider);
    if (provider === active && other) {
      update.ai_provider = other.provider;
      update.ai_model = PROVIDERS[other.provider].models[0];
    }
  } else {
    if (!PROVIDERS[provider].keyRe.test(key)) throw new UserError(PROVIDERS[provider].keyHelp);
    const up = await admin.from("family_ai_keys").upsert({
      family_id: family.id, provider, api_key_enc: await encrypt(key), updated_at: new Date().toISOString(),
    });
    if (up.error) throw up.error;
    hints[provider] = `${key.slice(0, provider === "anthropic" ? 10 : 6)}…${key.slice(-4)}`;
    if (provider !== active && !keys.some((k) => k.provider === active)) {
      update.ai_provider = provider;
      update.ai_model = PROVIDERS[provider].models[0];
    }
  }
  update.ai_key_hints = hints;
  // Pista antigua (solo Claude), para versiones viejas de la app que aún estén en caché
  if (provider === "anthropic") update.api_key_hint = hints.anthropic ?? null;
  const fu = await admin.from("families").update(update).eq("id", family.id);
  if (fu.error) throw fu.error;
  return { ok: true, hints, provider: (update.ai_provider as Provider) ?? active };
}

const AI_ACTIONS = ["generate_week", "ingredients", "regenerate", "recipe", "merge_list"];

function runAction(action: string, db: SupabaseClient, family: Family, ai: AiKey, body: Record<string, unknown>) {
  switch (action) {
    case "generate_week": return generateWeek(db, family, ai, body);
    case "ingredients": return fillIngredients(db, family, ai, body);
    case "regenerate": return regenerate(db, family, ai, body);
    case "recipe": return writeRecipe(db, family, ai, body);
    case "merge_list": return mergeList(family, ai, body);
    default: throw new UserError("Acción desconocida", 404);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json" } });

  try {
    if (req.method !== "POST") throw new UserError("Método no permitido", 405);
    const url = Deno.env.get("SUPABASE_URL")!;
    const authHeader = req.headers.get("Authorization") ?? "";
    // Cliente con los permisos del usuario (respeta RLS: solo ve su familia)
    const db = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false },
    });
    // Cliente de servicio: solo para leer/escribir la key cifrada
    const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

    const { data: userData } = await db.auth.getUser(authHeader.replace(/^Bearer\s+/i, ""));
    const user = userData?.user;
    if (!user) throw new UserError("Tienes que iniciar sesión", 401);
    const { data: profile } = await db.from("profiles").select("id, family_id, role").eq("id", user.id).maybeSingle();
    if (!profile?.family_id) throw new UserError("Primero crea una familia o únete a una", 409);
    const { data: family } = await db.from("families").select("*").eq("id", profile.family_id).single();

    const body = await req.json().catch(() => ({}));
    const action = String(body.action ?? "");

    if (action === "save_api_key") {
      if (profile.role !== "admin") throw new UserError("Solo el administrador puede cambiar las API keys", 403);
      return json(await saveApiKey(admin, family, body));
    }

    if (action === "save_supermarket" || action === "delete_supermarket") {
      if (profile.role !== "admin") throw new UserError("Solo el administrador puede cambiar los supermercados", 403);
      return json(await supermarketAction(admin, family.id, action, body));
    }

    if (action === "market_login") return json(await marketLogin(admin, family.id, body));

    if (action === "ai_status") return json(await aiStatus(admin, family));
    if (!AI_ACTIONS.includes(action)) throw new UserError("Acción desconocida", 404);

    const provider = activeProvider(family);
    const pname = PROVIDERS[provider].name;
    const secret = (await familyKeys(admin, family.id)).find((k) => k.provider === provider);
    if (secret) {
      let key: string;
      try {
        key = await decrypt(secret.api_key_enc);
      } catch {
        throw new UserError(`No se pudo descifrar la API key de ${pname}. Vuelve a guardarla en Familia.`, 409);
      }
      return json(await runAction(action, db, family, { provider, key }, body));
    }
    if (provider !== "anthropic") {
      throw new UserError(`Falta la API key de ${pname}. Añádela en Familia > Inteligencia artificial o elige otra IA.`, 409);
    }

    // Sin clave propia: clave de prueba, con límite de usos
    const trial = trialConfig();
    if (!trial) throw new UserError("Falta la API key de la IA (Claude, Gemini o ChatGPT). Añádela en Familia > Inteligencia artificial.", 409);
    const { data: used, error: rpcError } = await admin.rpc("reserve_ai_trial_call", {
      fid: family.id, family_limit: trial.familyLimit, global_limit: trial.globalLimit,
    });
    if (rpcError) {
      console.error(rpcError);
      throw new UserError("Falta ejecutar la migración 0006_ai_trial.sql en Supabase (mira el README).", 500);
    }
    if (used === -1) {
      throw new UserError(
        `Habéis usado los ${trial.familyLimit} usos de IA de prueba de este mes. ` +
          "Para seguir, añadid vuestra API key (Claude, Gemini o ChatGPT) en Familia > Inteligencia artificial.", 429,
      );
    }
    if (used === -2) {
      throw new UserError(
        "La IA de prueba ha llegado a su límite este mes. Añadid vuestra API key (Claude, Gemini o ChatGPT) en Familia > Inteligencia artificial.", 429,
      );
    }
    try {
      const out = await runAction(
        action, db, { ...family, ai_model: trial.model || modelFor("anthropic", family.ai_model) },
        { provider: "anthropic", key: trial.key }, body,
      );
      return json({ ...out, trial: { used, limit: trial.familyLimit } });
    } catch (e) {
      await admin.rpc("refund_ai_trial_call", { fid: family.id });
      throw e;
    }
  } catch (e) {
    if (e instanceof UserError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: "Error interno: " + (e instanceof Error ? e.message : String(e)) }, 500);
  }
});
