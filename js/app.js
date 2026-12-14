// Yes Chef: app (sin compilación, JavaScript moderno del navegador)
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/+esm";
import { aggregateIngredients, productKey, isFresh, latestByProduct, stockQuestions } from "./shopping.js";
import { MARKETS, marketFor } from "./markets.js";
import { isAndroidApp, shopInDia, APK_URL, applyResults, linesFrom, resultsHtml, bookmarkletHref, pickedAlternatives } from "./dia-run.js";

const SECTIONS = [
  "Frutas y verduras", "Carne", "Pescado", "Lácteos y huevos", "Panadería",
  "Despensa", "Congelados", "Bebidas", "Droguería y limpieza", "Otros",
];
const MEALS = ["desayuno", "comida", "cena"];
const MEAL_LABEL = { desayuno: "Desayuno", comida: "Comida", cena: "Cena" };
const DAYS = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];
// Proveedores de IA: cada familia puede guardar una key de cada uno y elegir cuál usar.
// El primer modelo de cada lista es el recomendado (el mismo orden que en la función "ai").
const AI_PROVIDERS = {
  anthropic: {
    name: "Claude", company: "Anthropic", placeholder: "sk-ant-…",
    where: `Consíguela en <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">console.anthropic.com</a>, en API Keys (hace falta saldo en la cuenta).`,
    models: {
      "claude-opus-5-5": "Claude Opus 5.5 (mejor calidad, recomendado)",
      "claude-sonnet-5-5": "Claude Sonnet 5.5 (más barato)",
      "claude-haiku-5-5": "Claude Haiku 5.5 (el más barato y rápido)",
    },
  },
  google: {
    name: "Gemini", company: "Google", placeholder: "AIza…",
    where: `Consíguela en <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com</a>, en Get API key (tiene un nivel gratis con límites).`,
    models: {
      "gemini-3.8-flash": "Gemini 3.8 Flash (buena calidad y barato, recomendado)",
      "gemini-4-argon": "Gemini 4 Argon (mejor calidad, más caro)",
      "gemini-3.5-flash-lite": "Gemini 3.5 Flash-Lite (el más barato y rápido)",
    },
  },
  openai: {
    name: "ChatGPT", company: "OpenAI", placeholder: "sk-…",
    where: `Consíguela en <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener">platform.openai.com</a>, en API keys (hace falta saldo en la cuenta; la suscripción de ChatGPT no sirve).`,
    models: {
      "gpt-6.2-sol": "GPT-6.2 Sol (calidad y precio equilibrados, recomendado)",
      "gpt-6.3-astra": "GPT-6.3 Astra (mejor calidad, más caro)",
      "gpt-6-luna": "GPT-6 Luna (el más barato y rápido)",
    },
  },
};
const OTHER_MODEL = "__otro";
const aiProvider = () => (AI_PROVIDERS[S.family?.ai_provider] ? S.family.ai_provider : "anthropic");
// Pistas de las keys guardadas ("sk-ant-api…abcd"); antes de la migración 0011 solo había la de Claude
const keyHints = () => S.family?.ai_key_hints || (S.family?.api_key_hint ? { anthropic: S.family.api_key_hint } : {});
const hasOwnKey = () => !!keyHints()[aiProvider()];
const modelLabel = (prov, id) => AI_PROVIDERS[prov]?.models[id] || id;
function modelOptions(prov, current) {
  const models = AI_PROVIDERS[prov].models;
  const custom = current && !models[current] ? current : "";
  return Object.entries(models).map(([id, l]) => `<option value="${id}" ${id === current ? "selected" : ""}>${l}</option>`).join("") +
    `<option value="${OTHER_MODEL}" ${custom ? "selected" : ""}>Otro modelo (escribir su nombre)…</option>`;
}
const BUY_RULES = {
  marca_blanca: "Marca blanca (Dia) o parecido",
  similar: "Lo más parecido, cualquier marca",
  saltar: "Solo si hay uno igual; si no, saltar",
};
const BUY_RULE_SHORT = { similar: "cualquier marca", saltar: "solo si hay uno igual" };
const KINDS = {
  like: { label: "Le gusta" },
  dislike: { label: "No le gusta" },
  allergy: { label: "Alergias e intolerancias" },
};

const $app = document.getElementById("app");
const $modal = document.getElementById("modal");
const $toast = document.getElementById("toast");

const cfg = window.MENUS_CONFIG || {};
if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) {
  $app.innerHTML = `<div class="center-card"><h1>Falta configurar</h1>
    <p>Rellena <code>config.js</code> con la URL y la anon key de tu proyecto de Supabase. Lo tienes explicado en el README.</p></div>`;
  throw new Error("config.js sin rellenar");
}
const sb = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);

// ---------- Estado ----------
const S = {
  user: null, profile: null, family: null, members: [],
  week: mondayOf(new Date()), menu: [], shop: [], prefs: [], markets: [],
  aiBusy: "", channel: null,
  ai: null, // { fam, hint, trial: { used, limit, until } | null } (IA de prueba si no hay key propia)
};

// ---------- Utilidades ----------
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function ymd(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function mondayOf(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return ymd(x);
}
function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return ymd(new Date(y, m - 1, d + n));
}
function weekLabel(w) {
  const f = (s) => new Date(s + "T12:00:00").toLocaleDateString("es-ES", { day: "numeric", month: "short" });
  return `${f(w)} – ${f(addDays(w, 6))}`;
}
function toast(msg, ms = 3500) {
  $toast.textContent = msg;
  $toast.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => ($toast.hidden = true), ms);
}
function fail(e) {
  console.error(e);
  let msg = e?.message || String(e);
  if (/members/.test(msg) && /column|schema cache/i.test(msg)) {
    msg = "Falta actualizar la base de datos: ejecuta supabase/migrations/0004_menu_variants.sql en Supabase (mira el README).";
  } else if (/(add_member|update_member|member_link_code|claim_member)/.test(msg) && /function|schema cache/i.test(msg)) {
    msg = "Falta actualizar la base de datos: ejecuta supabase/migrations/0007_members_without_account.sql en Supabase (mira el README).";
  }
  toast(msg, 6000);
}
function check({ data, error }) {
  if (error) throw new Error(error.message);
  return data;
}
const isAdmin = () => S.profile?.role === "admin";
// Miembros sin cuenta (hijos…): has_account = false (SQL 0007)
const hasAccount = (m) => m.has_account !== false;
const canRemoveMember = (m) => m.id !== S.user.id && (isAdmin() || (!hasAccount(m) && m.created_by === S.user.id));
const own = (i) => (i.members || []).filter((id) => S.members.some((m) => m.id === id));
const isVariant = (i) => (i.members || []).length > 0;
const memberName = (id) => S.members.find((m) => m.id === id)?.name || "?";
const slotItems = (day, meal) => S.menu.filter((i) => i.day === day && i.meal === meal);
const familyMeals = () => (S.family?.meals?.length ? MEALS.filter((m) => S.family.meals.includes(m)) : ["comida", "cena"]);

async function callAI(body) {
  const { data, error } = await sb.functions.invoke("ai", { body });
  if (error) {
    let msg = error.message;
    try {
      const j = await error.context.json();
      if (j?.error) msg = j.error;
    } catch { /* sin cuerpo JSON */ }
    if (msg === "Acción desconocida") msg = "La función de IA de Supabase está desactualizada: vuelve a desplegarla (mira el README).";
    if (/Failed to send|fetch/i.test(msg)) msg = "No se pudo contactar con la función de IA. ¿Está desplegada en Supabase?";
    throw new Error(msg);
  }
  if (data?.trial && S.ai?.trial) S.ai.trial.used = data.trial.used;
  return data;
}

// ¿Se puede usar la IA? Con key propia, o con la de prueba mientras queden usos
const trialInfo = () => (!hasOwnKey() && aiProvider() === "anthropic" && S.ai?.trial) || null;
const aiReady = () => hasOwnKey() || (!!trialInfo() && trialInfo().used < trialInfo().limit);

function aiNotice() {
  if (aiReady() && !trialInfo()) return "";
  const t = trialInfo();
  const name = AI_PROVIDERS[aiProvider()].name;
  const addKey = isAdmin()
    ? `añade vuestra API key de ${name} (o la de otra IA) en <a href="#/familia">Familia</a>`
    : `el administrador de la familia tiene que añadir la API key de ${name} (o la de otra IA)`;
  if (!t) return `<div class="notice">Para generar menús con IA, ${addKey}.</div>`;
  if (t.used >= t.limit) return `<div class="notice">Habéis gastado los ${t.limit} usos de IA de prueba de este mes. Para seguir, ${addKey}.</div>`;
  return `<div class="notice">Estáis usando la IA de prueba: lleváis ${t.used} de ${t.limit} usos este mes${t.until ? ` (la prueba dura hasta el ${new Date(t.until + "T12:00:00").toLocaleDateString("es-ES", { day: "numeric", month: "long" })})` : ""}.</div>`;
}

async function loadAiStatus() {
  const fam = S.family?.id, hint = aiProvider() + JSON.stringify(keyHints());
  if (!fam || (S.ai && S.ai.fam === fam && S.ai.hint === hint)) return;
  try {
    const r = await callAI({ action: "ai_status" });
    S.ai = { fam, hint, trial: r?.trial || null };
  } catch {
    S.ai = { fam, hint, trial: null }; // función sin actualizar: solo key propia
  }
}

// ---------- Ver/ocultar contraseña (botón del ojo en todos los campos de contraseña) ----------
const EYE = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5C6.5 5 2.7 9.1 1.5 12c1.2 2.9 5 7 10.5 7s9.3-4.1 10.5-7C21.3 9.1 17.5 5 12 5Zm0 11.5A4.5 4.5 0 1 1 12 7.5a4.5 4.5 0 0 1 0 9Zm0-7a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z"/><path class="slash" d="M3.3 2.3 21.7 20.7l-1.4 1.4L1.9 3.7z"/></svg>`;
function addPasswordToggles(root) {
  root.querySelectorAll('input[type="password"]:not([data-eye])').forEach((input) => {
    input.dataset.eye = "";
    const wrap = document.createElement("span");
    wrap.className = "pass-field";
    input.replaceWith(wrap);
    wrap.append(input);
    wrap.insertAdjacentHTML("beforeend",
      `<button type="button" class="pass-eye" aria-label="Mostrar contraseña" aria-pressed="false">${EYE}</button>`);
  });
}
document.addEventListener("click", (e) => {
  const btn = e.target.closest?.(".pass-eye");
  if (!btn) return;
  e.preventDefault();
  e.stopPropagation();
  const input = btn.parentElement.querySelector("input");
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  btn.setAttribute("aria-pressed", String(show));
  btn.setAttribute("aria-label", show ? "Ocultar contraseña" : "Mostrar contraseña");
  input.focus();
}, true);

// ---------- Modal ----------
function openModal(html) {
  $modal.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  addPasswordToggles($modal);
  $modal.hidden = false;
  document.body.classList.add("modal-open");
  $modal.querySelector("input, textarea, select")?.focus();
}
function closeModal() {
  $modal.hidden = true;
  $modal.innerHTML = "";
  document.body.classList.remove("modal-open");
}
$modal.addEventListener("click", (e) => {
  if (e.target === $modal) closeModal();
});

// ---------- Render con conservación de lo que se está escribiendo ----------
function render() {
  const active = document.activeElement;
  const keep = {};
  $app.querySelectorAll("input[id], textarea[id], select[id]").forEach((el) => {
    keep[el.id] = el.type === "checkbox" ? el.checked : el.value;
  });
  $app.innerHTML = view();
  addPasswordToggles($app);
  for (const [id, v] of Object.entries(keep)) {
    const el = document.getElementById(id);
    if (!el || el.dataset.fresh !== undefined) continue;
    if (el.type === "checkbox") el.checked = v;
    else el.value = v;
  }
  if (active?.id) document.getElementById(active.id)?.focus();
}

function route() {
  const h = location.hash.replace(/^#\/?/, "");
  const [name, arg] = h.split("/");
  return { name: name || "menu", arg };
}

function view() {
  const r = route();
  if (!S.user) return authView(r.name === "registro" ? "register" : "login");
  if (!S.profile && S.loadError) {
    return `<div class="center-card"><h1>No se pudo cargar</h1><p class="notice">${esc(S.loadError)}</p>
      <div class="row" style="justify-content:center"><button class="btn primary" data-act="retry">Reintentar</button>
      <button class="btn link" data-act="logout">Cerrar sesión</button></div></div>`;
  }
  if (!S.profile) return `<div class="center-card"><p>Cargando…</p></div>`;
  if (!S.family) return noFamilyView();
  let body = "";
  if (r.name === "compra") body = shopView();
  else if (r.name === "gustos") body = prefsView();
  else if (r.name === "familia") body = familyView();
  else body = menuView();
  const tab = (id, label) =>
    `<a href="#/${id}" class="${(r.name || "menu") === id || (id === "menu" && !["compra", "gustos", "familia"].includes(r.name)) ? "on" : ""}"><span>${label}</span></a>`;
  return `<main class="page">${body}</main>
    <nav class="tabs" aria-label="Secciones">${tab("menu", "Menú")}${tab("compra", "Compra")}${tab("gustos", "Gustos")}${tab("familia", "Familia")}</nav>`;
}

// ---------- Acceso ----------
function authView(mode) {
  const reg = mode === "register";
  const invite = localStorage.getItem("pendingInvite");
  return `<div class="center-card">
    <h1 class="brand"><img class="brand-logo" src="icons/logo.png" width="640" height="519" alt="YES CHEF"></h1>
    <p class="tagline">Planifica la semana con IA y comparte la lista de la compra.</p>
    ${invite ? `<p class="notice">Te han invitado a una familia. ${reg ? "Crea tu cuenta" : "Entra o crea una cuenta"} para unirte.</p>` : ""}
    <form data-form="${reg ? "register" : "login"}" class="stack card">
      ${reg ? `<label>Tu nombre<input id="a-name" name="name" required maxlength="80" autocomplete="name"></label>` : ""}
      <label>Email<input id="a-email" name="email" type="email" required autocomplete="email"></label>
      <label>Contraseña<input id="a-pass" name="password" type="password" required minlength="8" autocomplete="${reg ? "new-password" : "current-password"}"></label>
      <button class="btn primary">${reg ? "Crear cuenta" : "Entrar"}</button>
    </form>
    <p class="small on-bg">${reg ? `¿Ya tienes cuenta? <a href="#/entrar">Entra</a>` : `¿No tienes cuenta? <a href="#/registro">Regístrate</a> · <a href="#" data-act="forgot">¿Olvidaste la contraseña?</a>`}</p>
  </div>`;
}

function noFamilyView() {
  const invite = localStorage.getItem("pendingInvite") || "";
  return `<div class="center-card">
    <h1 class="brand"><img class="brand-logo" src="icons/logo.png" width="640" height="519" alt="YES CHEF"></h1>
    <h2 class="hello">Hola, ${esc(S.profile.name)}</h2>
    <p class="tagline">Para empezar, crea tu familia o únete a la de alguien con su código de invitación. Si ya te habían añadido como miembro sin cuenta, usa tu código de miembro y recuperarás tus gustos.</p>
    <form data-form="join" class="stack card">
      <h2>Unirme a una familia</h2>
      <label>Código de invitación o de miembro<input id="j-code" name="code" value="${esc(invite)}" data-fresh placeholder="P. ej. K7M2QX9A" autocapitalize="characters" required></label>
      <button class="btn primary">Unirme</button>
    </form>
    <form data-form="create" class="stack card">
      <h2>Crear una familia nueva</h2>
      <label>Nombre<input id="c-name" name="name" placeholder="Familia García" maxlength="100"></label>
      <button class="btn">Crear familia</button>
    </form>
    <button class="btn link on-bg" data-act="logout">Cerrar sesión</button>
  </div>`;
}

// ---------- Menú ----------
function menuView() {
  const meals = familyMeals();
  const missing = S.menu.filter((i) => i.dish && i.ingredients === null).length;
  const hasKey = aiReady();
  const today = ymd(new Date());
  let days = "";
  for (let d = 0; d < 7; d++) {
    const date = addDays(S.week, d);
    const label = new Date(date + "T12:00:00").toLocaleDateString("es-ES", { day: "numeric", month: "short" });
    days += `<section class="day ${date === today ? "today" : ""}"><h3>${DAYS[d]} <small>${label}</small>${date === today ? `<span class="badge">Hoy</span>` : ""}</h3>`;
    for (const m of meals) {
      const items = slotItems(d, m);
      const it = items.find((i) => !isVariant(i));
      const vars = items.filter((i) => isVariant(i) && i.dish && own(i).length);
      const pending = items.some((i) => i.dish && i.ingredients === null);
      days += `<button class="meal" data-act="dish" data-day="${d}" data-meal="${m}">
        <span class="meal-name">${MEAL_LABEL[m]}</span>
        ${it?.dish ? `<span class="dish">${esc(it.dish)}</span>${it.notes ? `<span class="notes">${esc(it.notes)}</span>` : ""}` : ""}
        ${vars.map((v) => `<span class="variant"><span class="who">${esc(own(v).map(memberName).join(", "))}</span>
          <span class="dish">${esc(v.dish)}</span></span>`).join("")}
        ${!it?.dish && !vars.length ? `<span class="dish empty">Añadir plato</span>` : ""}
        ${pending ? `<span class="badge">ingredientes pendientes</span>` : ""}
      </button>`;
    }
    days += `</section>`;
  }
  return `<header class="bar">
      <button class="btn small nav-week" data-act="week" data-delta="-7" aria-label="Semana anterior">Anterior</button>
      <div class="bar-title"><h1>Menú</h1><span class="muted">${weekLabel(S.week)}</span></div>
      <button class="btn small nav-week" data-act="week" data-delta="7" aria-label="Semana siguiente">Siguiente</button>
    </header>
    ${S.aiBusy ? `<div class="notice busy"><span class="spinner"></span>${esc(S.aiBusy)}</div>` : ""}
    ${aiNotice()}
    <div class="actions">
      <button class="btn primary" data-act="generate" ${!hasKey || S.aiBusy ? "disabled" : ""}>${S.menu.length ? "Regenerar semana" : "Generar semana con IA"}</button>
      ${missing && hasKey ? `<button class="btn" data-act="ingredients" ${S.aiBusy ? "disabled" : ""}>Calcular ingredientes (${missing})</button>` : ""}
      ${S.menu.some((i) => i.dish) ? `<button class="btn" data-act="to-shop" ${S.aiBusy ? "disabled" : ""}>Pasar a la lista</button>` : ""}
    </div>
    ${days}`;
}

function dishModal(day, meal, addVariant = false) {
  const items = slotItems(day, meal);
  const it = items.find((i) => !isVariant(i));
  const vars = items.filter(isVariant);
  const hasKey = aiReady();
  const covered = new Set(vars.flatMap(own));
  const free = S.members.filter((m) => !covered.has(m.id));
  const canSplit = S.members.length > 1;

  const ingList = (x) => {
    const ing = x?.ingredients;
    if (ing === null && x?.dish) return `<p class="muted small">Ingredientes pendientes de calcular.</p>`;
    return ing?.length
      ? `<details><summary>Ingredientes (${ing.length})</summary><ul class="ing">${ing.map((i) => `<li>${esc(i.name)} <span class="muted">${esc(i.quantity)}</span></li>`).join("")}</ul></details>`
      : "";
  };
  // Receta: la IA la escribe junto con los ingredientes; los platos de antes la piden con un botón
  const recipe = (x) => {
    const r = x?.recipe;
    if (!x?.dish || x.ingredients === null) return "";
    if (r?.steps?.length) {
      return `<details class="recipe" open><summary>Receta${r.minutes ? ` · ${r.minutes} min` : ""}</summary>
        <ol class="steps">${r.steps.map((t) => `<li>${esc(t)}</li>`).join("")}</ol></details>`;
    }
    return x.ingredients?.length && hasKey
      ? `<div class="row"><button type="button" class="btn small" data-act="recipe" data-id="${x.id}" ${S.aiBusy ? "disabled" : ""}>Escribir la receta con IA</button></div>`
      : "";
  };
  const regen = (x) => x && hasKey ? `<form data-form="regen" class="stack card" data-id="${x.id}">
    <h3>Otra idea con IA</h3>
    <label>¿Qué te apetece? (opcional)<input name="hint" placeholder="P. ej. algo con pollo, más ligero, que no lleve horno"></label>
    <button class="btn">Cambiar este plato</button>
  </form>` : "";
  const dishForm = (x, variant) => {
    const mine = new Set(x ? own(x) : []);
    const picks = variant ? `<fieldset><legend>¿Para quién?</legend><div class="member-picks">
      ${S.members.map((m) => {
        const taken = covered.has(m.id) && !mine.has(m.id);
        return `<label class="inline"><input type="checkbox" name="members" value="${m.id}" ${mine.has(m.id) ? "checked" : ""} ${taken ? "disabled" : ""}> ${esc(m.name)}${taken ? ` <span class="muted small">(ya tiene otro)</span>` : ""}</label>`;
      }).join("")}</div></fieldset>` : "";
    const title = variant
      ? "Plato distinto"
      : vars.length ? (free.length ? `Para ${free.map((m) => esc(m.name)).join(", ")}` : "Plato común (ahora nadie lo come)") : "Para todos";
    return `<form data-form="dish" class="stack ${variant ? "card variant-form" : ""}" data-day="${day}" data-meal="${meal}" data-id="${x?.id ?? ""}" ${variant ? "data-variant" : ""}>
      <h3>${title}</h3>
      ${picks}
      <label>Plato<input name="dish" value="${esc(x?.dish)}" maxlength="200" placeholder="${variant ? "P. ej. la misma receta sin gluten" : "P. ej. Lentejas con verduras"}"></label>
      <label>Nota<input name="notes" value="${esc(x?.notes)}" maxlength="500" placeholder="Opcional"></label>
      ${recipe(x)}
      ${ingList(x)}
      <div class="row"><button class="btn primary">Guardar</button>
        ${x ? `<button type="button" class="btn danger" data-act="dish-delete" data-id="${x.id}">Quitar</button>` : ""}
        ${!variant ? `<button type="button" class="btn link" data-act="close">Cerrar</button>` : ""}</div>
    </form>`;
  };

  openModal(`<h2>${DAYS[day]} · ${MEAL_LABEL[meal]}</h2>
    ${dishForm(it, false)}
    ${regen(it)}
    ${vars.map((v) => dishForm(v, true) + regen(v)).join("")}
    ${addVariant ? dishForm(null, true) : ""}
    ${canSplit && !addVariant && free.length ? `<div class="row"><button type="button" class="btn" data-act="variant-new" data-day="${day}" data-meal="${meal}">Plato distinto para alguien</button></div>
      <p class="muted small">Si a alguien no le va el plato común, ponle uno propio. La lista de la compra suma los ingredientes de todos los platos.</p>` : ""}`);
}

// Cuando cambia quién tiene plato propio, el común cambia de raciones: hay que recalcular sus ingredientes
async function invalidateCommon(day, meal) {
  const common = slotItems(day, meal).find((i) => !isVariant(i) && i.dish && i.ingredients !== null);
  if (common) check(await sb.from("menu_items").update({ ingredients: null }).eq("id", common.id));
}

// ---------- Compra anterior ----------
// Historial de lo comprado (lo apunta la base de datos al marcar en la lista). Sin la migración 0010 → vacío.
async function loadHistory(days = 60) {
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const { data, error } = await sb.from("purchase_history").select("name, quantity, section, bought_at")
    .eq("family_id", S.family.id).gte("bought_at", since).order("bought_at", { ascending: false }).limit(400);
  if (error) { console.warn("Sin historial de compras (¿falta la migración 0010?)", error.message); return []; }
  return data;
}
// Lo que dijisteis que os quedaba en casa al crear el menú de esa semana
async function loadPantry(week) {
  const { data, error } = await sb.from("week_pantry").select("items")
    .eq("family_id", S.family.id).eq("week_start", week).maybeSingle();
  if (error) { console.warn("Sin despensa de la semana", error.message); return []; }
  return data?.items || [];
}
async function savePantry(week, items) {
  const { error } = await sb.from("week_pantry")
    .upsert({ family_id: S.family.id, week_start: week, items, updated_at: new Date().toISOString() });
  if (error) console.warn("No se pudo guardar lo que queda en casa", error.message);
}
const dayLabel = (iso) => new Date(iso).toLocaleDateString("es-ES", { weekday: "short", day: "numeric", month: "short" });

// Lo fresco de la última compra (últimos 10 días) que puede haber sobrado
function leftoverCandidates(history) {
  const since = Date.now() - 10 * 864e5;
  return latestByProduct(history.filter((h) => new Date(h.bought_at).getTime() >= since))
    .filter((h) => isFresh(h.name, h.section)).slice(0, 24);
}

async function generateModal() {
  const last = localStorage.getItem("lastInstructions") || "";
  const [history, pantry] = await Promise.all([loadHistory(14), loadPantry(S.week)]);
  const cands = leftoverCandidates(history);
  const had = new Set(pantry.map(productKey));
  const extra = pantry.filter((p) => !cands.some((c) => productKey(c.name) === productKey(p)));
  const leftoversHtml = `<fieldset class="leftovers"><legend>¿Os queda algo de la semana pasada?</legend>
      ${cands.length ? `<p class="muted small">De la última compra. Marca lo que siga en la nevera y la IA lo usará en los primeros días.</p>
      <div class="member-picks">${cands.map((c) => `<label class="inline"><input type="checkbox" name="leftover" value="${esc(c.name)}" ${had.has(productKey(c.name)) ? "checked" : ""}> ${esc(c.name)}</label>`).join("")}</div>` : ""}
      <label>${cands.length ? "Otras cosas que tengáis" : "Cosas que tengáis en casa para aprovechar"} (opcional)
        <input name="leftover_other" value="${esc(extra.join(", "))}" maxlength="500" placeholder="P. ej. medio pollo, calabacín, nata"></label>
    </fieldset>`;
  openModal(`<form data-form="generate" class="stack">
    <h2>Generar la semana</h2>
    <p class="muted small">Se tendrán en cuenta los gustos y alergias de todos y los tips de la familia${S.family.tips ? "" : " (puedes añadir tips en Familia)"}.</p>
    ${S.members.length > 1 ? `<label class="inline"><input type="checkbox" name="variants" ${localStorage.getItem("noVariants") ? "" : "checked"}> Permitir platos distintos para cada uno cuando los gustos no encajen</label>` : ""}
    ${S.menu.length ? `<p class="notice">Se sustituirá el menú actual de esta semana.</p>` : ""}
    ${leftoversHtml}
    <label>Indicaciones solo para esta semana (opcional)
      <textarea name="instructions" rows="3" placeholder="P. ej. el jueves cenamos fuera; pescado 2 veces">${esc(last)}</textarea></label>
    <div class="row"><button class="btn primary">Generar</button><button type="button" class="btn link" data-act="close">Cancelar</button></div>
  </form>`);
}

async function runIngredients() {
  try {
    let remaining = S.menu.filter((i) => i.dish && i.ingredients === null).length;
    let guard = 0;
    while (remaining > 0 && guard++ < 20) {
      S.aiBusy = `Calculando ingredientes… quedan ${remaining} plato(s)`;
      render();
      const r = await callAI({ action: "ingredients", week_start: S.week });
      remaining = r.remaining;
      await loadMenu();
    }
  } finally {
    S.aiBusy = "";
    render();
  }
}

async function menuToShop() {
  const items = S.menu.filter((i) => i.dish);
  if (items.some((i) => i.ingredients === null)) {
    if (!aiReady()) throw new Error("Hay platos sin ingredientes y no hay API key (ni usos de prueba) para calcularlos.");
    await runIngredients();
  }
  const all = S.menu.flatMap((i) => i.ingredients || []);
  if (!all.length) throw new Error("El menú no tiene ingredientes.");
  let agg = aggregateIngredients(all);
  // Repaso con IA: junta el mismo producto con nombres distintos ("queso parmesano rallado" y "queso rallado")
  if (agg.length > 1 && aiReady()) {
    S.aiBusy = "Repasando la lista para no repetir productos…";
    render();
    try {
      const r = await callAI({ action: "merge_list", names: agg.map((a) => a.name) });
      const rename = new Map();
      for (const g of r?.groups || []) for (const n of g.items || []) rename.set(productKey(n), g.name);
      if (rename.size) agg = aggregateIngredients(all, rename);
    } catch (e) {
      console.warn("No se pudo repasar la lista con IA", e); // nos quedamos con la junta automática
    } finally {
      S.aiBusy = "";
      render();
    }
  }
  // Compra anterior: ¿queda de lo que dura más de una semana? ¿y de lo que dijisteis al crear el menú?
  const [history, pantry] = await Promise.all([loadHistory(60), loadPantry(S.week)]);
  const questions = stockQuestions(agg, history, pantry);
  if (questions.length) return stockModal(agg, questions);
  if (!confirm(`Se añadirán ${agg.length} productos a la lista. Lo que vino de un menú anterior y no esté marcado se reemplaza; lo que añadisteis a mano se queda. ¿Seguimos?`)) return;
  await saveMenuList(agg);
}

let pendingAgg = null;
function stockModal(agg, questions) {
  pendingAgg = agg;
  const row = (q, i) => `<label class="inline stock-q"><input type="checkbox" name="have" value="${i}" ${q.have ? "checked" : ""}>
      <span>${esc(q.name)}<small class="sub">${q.have ? `Dijisteis que os quedaba: ${esc(q.leftover)}`
        : `Comprado el ${esc(dayLabel(q.bought.bought_at))}${q.bought.quantity ? ` (${esc(q.bought.quantity)})` : ""}`}</small></span></label>`;
  const left = questions.map((q, i) => [q, i]).filter(([q]) => q.have);
  const durable = questions.map((q, i) => [q, i]).filter(([q]) => !q.have);
  openModal(`<form data-form="to-shop" class="stack">
    <h2>Antes de hacer la lista</h2>
    <p class="muted small">Marca lo que aún tengáis en casa y no se añadirá. Lo demás va a la lista (${agg.length} productos en total).</p>
    ${durable.length ? `<fieldset><legend>¿Os sigue quedando de la compra anterior?</legend><div class="stock-list">${durable.map(([q, i]) => row(q, i)).join("")}</div></fieldset>` : ""}
    ${left.length ? `<fieldset><legend>Lo que os quedaba al crear el menú</legend><div class="stock-list">${left.map(([q, i]) => row(q, i)).join("")}</div></fieldset>` : ""}
    <p class="muted small">Lo que vino de un menú anterior y no esté marcado en la lista se reemplaza; lo que añadisteis a mano se queda.</p>
    <div class="row"><button class="btn primary">Hacer la lista</button><button type="button" class="btn link" data-act="close">Cancelar</button></div>
  </form>`);
  $modal.querySelector("form").dataset.questions = JSON.stringify(questions.map((q) => q.name));
}

async function saveMenuList(agg) {
  if (!agg.length) {
    toast("Ya tenéis todo lo del menú: no hay nada que añadir");
    return;
  }
  check(await sb.from("shopping_items").delete().eq("family_id", S.family.id).eq("source", "menu").eq("checked", false));
  check(await sb.from("shopping_items").insert(agg.map((a) => ({
    family_id: S.family.id, name: a.name.slice(0, 150), quantity: a.quantity.slice(0, 80),
    section: SECTIONS.includes(a.section) ? a.section : "Otros", source: "menu", created_by: S.user.id,
  }))));
  location.hash = "#/compra";
  toast("Lista de la compra actualizada");
}

// ---------- Lista de la compra ----------
function shopView() {
  const pending = S.shop.filter((i) => !i.checked);
  const done = S.shop.filter((i) => i.checked);
  const item = (i) => `<li class="shop-item ${i.checked ? "done" : ""}">
      <label class="check"><input type="checkbox" data-act="toggle" data-id="${i.id}" ${i.checked ? "checked" : ""}>
        <span class="name">${esc(i.name)}${BUY_RULE_SHORT[i.buy_rule] && !i.checked ? `<small class="sub">${BUY_RULE_SHORT[i.buy_rule]}</small>` : ""}${
          i.checked && i.market_note ? `<small class="sub">${esc(i.market_note)}</small>` : ""}</span>${i.quantity ? `<span class="qty">${esc(i.quantity)}</span>` : ""}</label>
      <button class="btn link small" data-act="shop-edit" data-id="${i.id}">Editar</button>
    </li>`;
  let groups = "";
  for (const sec of SECTIONS) {
    const list = pending.filter((i) => (SECTIONS.includes(i.section) ? i.section : "Otros") === sec);
    if (list.length) groups += `<section class="shop-sec"><h3>${sec}</h3><ul>${list.map(item).join("")}</ul></section>`;
  }
  return `<header class="bar"><div class="bar-title"><h1>Lista de la compra</h1><span class="muted">${pending.length} pendiente(s)</span></div></header>
    <form data-form="shop-add" class="add-row">
      <input id="s-name" name="name" placeholder="Añadir producto…" required maxlength="150">
      <input id="s-qty" name="quantity" placeholder="Cant." maxlength="80" class="qty-in">
      <select id="s-sec" name="section">${SECTIONS.map((s) => `<option>${s}</option>`).join("")}</select>
      <button class="btn primary">Añadir</button>
    </form>
    ${pending.length ? diaCard() : ""}
    ${!S.shop.length ? `<p class="empty-state">La lista está vacía. Añade cosas arriba o pásalas desde el <a href="#/menu">menú</a>.</p>` : ""}
    ${groups}
    ${done.length ? `<section class="shop-sec"><h3>En el carro (${done.length}) <button class="btn link small" data-act="clear-done">Borrar comprados</button></h3><ul>${done.map(item).join("")}</ul></section>` : ""}`;
}

function mainMarket() {
  return S.markets.find((m) => m.is_main) || S.markets[0] || null;
}

// Supermercado con el que se compra: el principal, si tiene asistente (si no hay ninguno, Dia)
function shopMarket() {
  const m = mainMarket();
  if (!m) return { preset: MARKETS[0], saved: null };
  return { preset: marketFor(m.url), saved: m };
}

function diaCard() {
  const { preset, saved } = shopMarket();
  if (!preset?.assistant) {
    return saved ? `<div class="dia-card"><div><strong>Compra en ${esc(saved.name)}</strong>
      <p class="muted small">El asistente que llena el carrito todavía no funciona con ${esc(saved.name)}. De momento está disponible para ${MARKETS.filter((x) => x.assistant).map((x) => x.name).join(", ")}.</p></div>
      <a class="btn" href="${esc(saved.url)}" target="_blank" rel="noopener">Abrir ${esc(saved.name)}</a></div>` : "";
  }
  const n = esc(preset.name);
  if (isAndroidApp()) {
    return `<div class="dia-card"><div><strong>Compra en ${n}</strong>
      <p class="muted small">Mete los ${S.shop.filter((i) => !i.checked).length} productos pendientes en tu carrito de ${n}. El pago lo haces tú.</p></div>
      <button class="btn primary" data-act="dia-shop">Llenar carrito de ${n}</button></div>`;
  }
  return `<div class="dia-card"><div><strong>Compra en ${n}</strong>
    <p class="muted small">Yes Chef mete la lista en tu carrito de ${n} y tú solo pagas. En el móvil, con la app de Android; en el ordenador, con un botón en la barra de marcadores.</p></div>
    <div class="row"><a class="btn primary" href="${APK_URL}">App Android</a>
      <button class="btn" data-act="dia-bookmarklet">Botón para el ordenador</button></div></div>`;
}

function bookmarkletModal() {
  const { preset } = shopMarket();
  const m = preset?.assistant ? preset : MARKETS[0];
  const host = new URL(m.url).hostname;
  openModal(`<div class="stack">
    <h2>Botón para el ordenador</h2>
    <p>Funciona en Chrome, Edge y Firefox del ordenador, y con todos los supermercados que tienen asistente (${MARKETS.filter((x) => x.assistant).map((x) => x.name).join(", ")}).</p>
    <ol class="steps">
      <li>Muestra la barra de marcadores (<kbd>Ctrl</kbd>+<kbd>Mayús</kbd>+<kbd>B</kbd>, o <kbd>⌘</kbd>+<kbd>Mayús</kbd>+<kbd>B</kbd> en Mac).</li>
      <li><strong>Arrastra</strong> este botón hasta la barra de marcadores:
        <div class="bm-wrap"><a class="btn primary bm" href="${bookmarkletHref()}" data-bookmarklet>Yes Chef</a></div></li>
      <li>Entra en <a href="${esc(m.url)}" target="_blank" rel="noopener">${esc(host)}</a> con tu cuenta de ${esc(m.name)}.</li>
      <li>Pulsa el marcador <strong>Yes Chef</strong>. Se abre una ventanita de Yes Chef con tu lista: pulsa <strong>Llenar carrito</strong>.</li>
      <li>Al terminar verás qué se ha añadido y qué no; lo añadido pasa a «En el carro». Revisa el carrito y <strong>paga tú</strong>.</li>
    </ol>
    <p class="muted small">Si el navegador bloquea la ventanita, permite las ventanas emergentes de la web del súper. Tienes que haber entrado en Yes Chef en ese mismo navegador. El botón no guarda ni ve tu contraseña del supermercado. Si ya tenías el botón «Yes Chef → Dia», sigue valiendo para Dia.</p>
    <div class="row"><button class="btn link" data-act="close">Cerrar</button></div>
  </div>`);
}

// Sin "lines": toda la lista pendiente. Con "lines": alternativas elegidas en el resumen.
async function diaShop(lines = null) {
  const pending = S.shop.filter((i) => !i.checked);
  if (!pending.length) return toast("No hay nada pendiente en la lista");
  const { preset, saved } = shopMarket();
  // Usuario y contraseña guardados en Familia > Supermercados: la app rellena con ellos la entrada del súper
  let login = null;
  if (saved && (saved.username || saved.has_password)) {
    login = await callAI({ action: "market_login", id: saved.id }).catch((e) => {
      console.warn("market_login:", e.message);
      return saved.username ? { username: saved.username, password: "" } : null;
    });
  }
  const res = await shopInDia(lines || linesFrom(pending), preset || MARKETS[0], login);
  if (res?.type !== "done") {
    if (res?.type === "error") toast(`Dia: ${res.message}`, 6000);
    return;
  }
  await applyResults(sb, pending, res.results, res.market);
  await loadShop();
  render();
  S.diaRes = res;
  openModal(`<div class="stack">
    <h2>Carrito de ${esc(res.market || "Dia")}</h2>
    ${resultsHtml(res, esc)}
    <div class="row"><button class="btn primary" data-act="close">Vale</button></div>
  </div>`);
}

function shopEditModal(id) {
  const i = S.shop.find((x) => x.id === id);
  if (!i) return;
  openModal(`<form data-form="shop-edit" class="stack" data-id="${id}">
    <h2>Editar producto</h2>
    <label>Producto<input name="name" value="${esc(i.name)}" required maxlength="150"></label>
    <label>Cantidad<input name="quantity" value="${esc(i.quantity)}" maxlength="80"></label>
    <label>Sección<select name="section">${SECTIONS.map((s) => `<option ${s === i.section ? "selected" : ""}>${s}</option>`).join("")}</select></label>
    ${"buy_rule" in i ? `<label>Al comprar en el súper<select name="buy_rule">${Object.entries(BUY_RULES)
      .map(([k, l]) => `<option value="${k}" ${k === i.buy_rule ? "selected" : ""}>${l}</option>`).join("")}</select></label>` : ""}
    <div class="row"><button class="btn primary">Guardar</button>
      <button type="button" class="btn danger" data-act="shop-delete" data-id="${id}">Borrar</button>
      <button type="button" class="btn link" data-act="close">Cancelar</button></div>
  </form>`);
}

// ---------- Gustos ----------
function prefsView() {
  const members = [...S.members].sort((a, b) => (a.id === S.user.id ? -1 : b.id === S.user.id ? 1 : 0));
  const cards = members.map((m) => {
    const mine = m.id === S.user.id;
    const groups = Object.entries(KINDS).map(([k, meta]) => {
      const list = S.prefs.filter((p) => p.user_id === m.id && p.kind === k);
      return `<div class="pref-group ${k}">
        <h4>${meta.label}</h4>
        <div class="chips">${list.map((p) => `<button class="chip" data-act="pref-del" data-id="${p.id}" title="Toca para quitar" aria-label="Quitar ${esc(p.item)}">${esc(p.item)}</button>`).join("") || `<span class="muted small">Nada todavía</span>`}</div>
        <form data-form="pref-add" data-kind="${k}" data-user="${m.id}" class="mini-add">
          <input id="p-${m.id}-${k}" name="item" placeholder="Añadir (separa con comas)" maxlength="300">
          <button class="btn small">Añadir</button>
        </form>
      </div>`;
    }).join("");
    return `<article class="card member">
      <h2>${esc(m.name)}${mine ? " <small class='muted'>(tú)</small>" : !hasAccount(m) ? " <small class='muted'>(sin cuenta)</small>" : ""}</h2>
      ${mine
        ? `<form data-form="notes" class="mini-add"><input id="my-notes" name="notes" value="${esc(m.notes)}" placeholder="Notas: vegetariana, niño de 5 años, deportista…" maxlength="500"><button class="btn small">Guardar</button></form>`
        : !hasAccount(m)
        ? `<form data-form="member-notes" data-id="${m.id}" class="mini-add"><input id="n-${m.id}" name="notes" value="${esc(m.notes)}" placeholder="Notas: niño de 5 años, sin gluten…" maxlength="500"><button class="btn small">Guardar</button></form>`
        : m.notes ? `<p class="muted">${esc(m.notes)}</p>` : ""}
      ${groups}
    </article>`;
  }).join("");
  return `<header class="bar"><div class="bar-title"><h1>Gustos de la familia</h1><span class="muted">La IA los tiene en cuenta al hacer el menú. Toca un gusto para quitarlo.</span></div></header>${cards}`;
}

// ---------- Familia y ajustes ----------
function inviteLink() {
  return `${location.origin}${location.pathname}#/unirse/${S.family.invite_code}`;
}

function familyView() {
  const f = S.family;
  const admin = isAdmin();
  return `<header class="bar"><div class="bar-title"><h1>${esc(f.name)}</h1><span class="muted">${S.members.length} miembro(s)</span></div></header>
  <article class="card">
    <h2>Invitar</h2>
    <p class="muted small">Comparte el enlace o el código. Quien lo use entra en la familia y ve todo lo vuestro.</p>
    <div class="code">${esc(f.invite_code)}</div>
    <div class="row"><button class="btn primary" data-act="share">Compartir enlace</button>
    ${admin ? `<button class="btn link" data-act="new-code">Cambiar código</button>` : ""}</div>
  </article>
  <article class="card">
    <h2>Miembros</h2>
    <ul class="members">${S.members.map((m) => {
      const managed = !hasAccount(m);
      const acts = [
        managed ? `<button class="btn link small" data-act="member-edit" data-id="${m.id}">Editar</button>` : "",
        managed ? `<button class="btn link small" data-act="member-code" data-id="${m.id}">Darle su cuenta</button>` : "",
        admin && !managed && m.id !== S.user.id && m.role !== "admin" ? `<button class="btn link small" data-act="make-admin" data-id="${m.id}">Hacer admin</button>` : "",
        canRemoveMember(m) ? `<button class="btn link small danger" data-act="remove-member" data-id="${m.id}">Quitar</button>` : "",
      ].join("");
      return `<li><span>${esc(m.name)} ${m.role === "admin" ? `<span class="badge">admin</span>` : ""}${managed ? `<span class="badge soft">sin cuenta</span>` : ""}</span>
      ${acts ? `<span>${acts}</span>` : ""}
      <label class="inline double"><input type="checkbox" data-act="double" data-id="${m.id}" ${m.double_portion ? "checked" : ""}> Come el doble (cuenta como 2 raciones)</label></li>`;
    }).join("")}</ul>
    <p class="muted small">¿Hijos u otras personas sin móvil? Añádelos sin cuenta: tendrán sus gustos y sus platos. Si un día se hacen una cuenta, toca «Darle su cuenta» y conservarán todo.</p>
    <div class="row"><button class="btn" data-act="member-new">Añadir miembro sin cuenta</button></div>
  </article>
  <article class="card">
    <h2>Tips para la IA</h2>
    <p class="muted small">Uno por línea. Se aplican siempre al generar menús. Cualquier miembro puede editarlos.</p>
    <form data-form="tips" class="stack">
      <textarea id="f-tips" name="tips" rows="5" placeholder="Pescado 2 veces por semana&#10;Cenas ligeras&#10;Legumbres al menos 2 días&#10;Entre semana, platos de menos de 30 minutos">${esc(f.tips)}</textarea>
      <button class="btn">Guardar tips</button>
    </form>
  </article>
  <article class="card">
    <h2>Inteligencia artificial</h2>
    ${admin ? `
    <p class="muted small">Podéis guardar una API key de cada IA y elegir abajo cuál se usa. Se guardan cifradas y nunca vuelven al navegador.</p>
    ${trialInfo() ? `<p class="muted small">Mientras no pongáis una, se usa la IA de prueba (Claude): ${trialInfo().used} de ${trialInfo().limit} usos este mes.</p>` : ""}
    ${Object.entries(AI_PROVIDERS).map(([id, p]) => {
      const hint = keyHints()[id];
      return `<form data-form="apikey" data-provider="${id}" class="stack ai-key">
      <label>API key de ${p.name} <span class="muted small">(${p.company})</span>${hint ? ` <span class="muted small">· guardada: ${esc(hint)}${id === aiProvider() ? " · en uso" : ""}</span>` : ""}
        <input name="api_key" type="password" autocomplete="off" placeholder="${hint ? "Escribe una nueva para cambiarla" : p.placeholder}"></label>
      <p class="muted small">${p.where}</p>
      <div class="row"><button class="btn">Guardar key</button>${hint ? `<button type="button" class="btn link danger" data-act="del-key" data-provider="${id}">Borrar key</button>` : ""}</div>
    </form>`;
    }).join("")}
    <form data-form="settings" class="stack">
      <label>Nombre de la familia<input id="f-name" name="name" value="${esc(f.name)}" maxlength="100"></label>
      <label>IA que se usa<select id="f-provider" name="ai_provider">${Object.entries(AI_PROVIDERS).map(([id, p]) =>
        `<option value="${id}" ${id === aiProvider() ? "selected" : ""}>${p.name}${keyHints()[id] ? "" : id === "anthropic" && S.ai?.trial ? " (prueba)" : " (sin key)"}</option>`).join("")}</select></label>
      <label>Modelo<select id="f-model" name="ai_model">${modelOptions(aiProvider(), f.ai_model)}</select></label>
      <label class="custom-model" ${AI_PROVIDERS[aiProvider()].models[f.ai_model] ? "hidden" : ""}>Nombre del modelo
        <input id="f-model-other" name="ai_model_other" value="${AI_PROVIDERS[aiProvider()].models[f.ai_model] ? "" : esc(f.ai_model)}" maxlength="80" placeholder="Tal como lo escribe ${AI_PROVIDERS[aiProvider()].company}"></label>
      <label>¿Para cuántas personas se cocina?<select id="f-serv" name="servings">${servingsOptions(f.servings)}</select></label>
      <p class="muted small">La IA calcula las cantidades de la lista de la compra para este número de personas. Cámbialo solo si suele comer en casa alguien más (o menos) que los miembros de la familia.</p>
      <fieldset><legend>Comidas a planificar</legend>
        ${MEALS.map((m) => `<label class="inline"><input type="checkbox" name="meals" value="${m}" ${familyMeals().includes(m) ? "checked" : ""}> ${MEAL_LABEL[m]}</label>`).join("")}
      </fieldset>
      <button class="btn">Guardar ajustes</button>
    </form>` : `<p class="muted">IA: ${AI_PROVIDERS[aiProvider()].name} · ${hasOwnKey() ? "API key configurada" : trialInfo() ? `IA de prueba: ${trialInfo().used} de ${trialInfo().limit} usos este mes` : "Falta la API key: pídesela al administrador."} · Modelo: ${esc(modelLabel(aiProvider(), f.ai_model))}</p>`}
  </article>
  ${marketsCard()}
  <article class="card">
    <h2>Mi cuenta</h2>
    <form data-form="myname" class="mini-add"><input id="me-name" name="name" value="${esc(S.profile.name)}" maxlength="80" required><button class="btn small">Cambiar nombre</button></form>
    <p class="muted small">${esc(S.user.email)}</p>
    <form data-form="claim" class="stack">
      <label>¿Te habían añadido antes de tener cuenta? <span class="muted small">Escribe tu código de miembro para quedarte con tus gustos y platos.</span>
        <input id="me-claim" name="code" placeholder="P. ej. K7M2QX9A" autocapitalize="characters" required></label>
      <button class="btn">Vincular</button>
    </form>
    <div class="row"><button class="btn" data-act="logout">Cerrar sesión</button>
    <button class="btn link danger" data-act="leave">Salir de la familia</button></div>
  </article>`;
}

// Raciones de la familia: una por miembro, dos si «come el doble»
function familyPortions() {
  return S.members.reduce((n, m) => n + (m.double_portion ? 2 : 1), 0);
}

// Personas para las que se cocina: 0 = todos los miembros (se adapta si entra o sale alguien)
function servingsOptions(current) {
  const n = familyPortions();
  const opts = [`<option value="0" ${!current ? "selected" : ""}>Todos los miembros (ahora ${n} ${n === 1 ? "ración" : "raciones"})</option>`];
  for (let i = 1; i <= 20; i++) opts.push(`<option value="${i}" ${current === i ? "selected" : ""}>${i} ${i === 1 ? "persona" : "personas"}</option>`);
  return opts.join("");
}

// ---------- Miembros sin cuenta ----------
function memberModal(id) {
  const m = id ? S.members.find((x) => x.id === id) : null;
  if (id && !m) return;
  openModal(`<form data-form="member" class="stack" ${m ? `data-id="${m.id}"` : ""}>
    <h2>${m ? "Editar miembro" : "Nuevo miembro sin cuenta"}</h2>
    ${m ? "" : `<p class="muted small">Para hijos u otras personas que no usan la app. Cualquiera de la familia podrá apuntar sus gustos.</p>`}
    <label>Nombre<input name="name" value="${esc(m?.name || "")}" required maxlength="80" placeholder="Lucía"></label>
    <label>Notas <span class="muted small">(opcional)</span><input name="notes" value="${esc(m?.notes || "")}" maxlength="500" placeholder="Niña de 5 años, sin gluten…"></label>
    <div class="row"><button class="btn primary">${m ? "Guardar" : "Añadir"}</button>
      <button type="button" class="btn link" data-act="close">Cancelar</button></div>
  </form>`);
}

function memberCodeLink(code) {
  return `${location.origin}${location.pathname}#/unirse/${code}`;
}

function memberCodeModal(m, code) {
  openModal(`<div class="stack">
    <h2>Cuenta para ${esc(m.name)}</h2>
    <p>Cuando ${esc(m.name)} se cree una cuenta en Yes Chef, que use este código en «Unirme a una familia» (o el enlace). Se quedará con sus gustos y sus platos del menú.</p>
    <div class="code">${esc(code)}</div>
    <p class="muted small">Sirve una sola vez y caduca en 7 días. Si ya tiene cuenta y está en la familia, puede ponerlo en Familia › Mi cuenta.</p>
    <div class="row"><button class="btn primary" data-act="member-code-share" data-id="${m.id}" data-code="${esc(code)}">Compartir enlace</button>
      <button type="button" class="btn link" data-act="close">Cerrar</button></div>
  </div>`);
}

// ---------- Supermercados ----------
function marketsCard() {
  const admin = isAdmin();
  const list = S.markets.length
    ? `<ul class="markets">${S.markets.map((m) => `<li>
        <div class="market-info">
          <span class="market-name">${esc(m.name)} ${m.is_main ? `<span class="badge">principal</span>` : ""}</span>
          <a class="small" href="${esc(m.url)}" target="_blank" rel="noopener">${esc(m.url.replace(/^https?:\/\//i, "").replace(/\/$/, ""))}</a>
          <span class="muted small">${m.username ? `Usuario: ${esc(m.username)}` : "Sin usuario"} · ${m.has_password ? "contraseña guardada" : "sin contraseña"}</span>
          ${marketFor(m.url) ? "" : `<span class="muted small">Este supermercado no funciona con el asistente. ${admin ? "Edítalo para elegir uno que sí funcione, o bórralo." : ""}</span>`}
        </div>
        ${admin ? `<button class="btn link small" data-act="market-edit" data-id="${m.id}">Editar</button>` : ""}
      </li>`).join("")}</ul>`
    : `<p class="muted">Todavía no hay supermercados.</p>`;
  return `<article class="card">
    <h2>Supermercados</h2>
    <p class="muted small">Dónde hacéis la compra online. El <strong>principal</strong> es donde el asistente llena el carrito (y se para antes de pagar). Solo aparecen los que funcionan con el asistente: ${MARKETS.map((x) => x.name).join(", ")}.
    ${admin ? "Las contraseñas se guardan cifradas y nunca se vuelven a mostrar, ni siquiera a ti." : "Solo el administrador puede añadirlos o cambiarlos."}</p>
    ${list}
    ${admin ? `<div class="row"><button class="btn primary" data-act="market-new">Añadir supermercado</button></div>` : ""}
  </article>`;
}

function marketModal(id) {
  const m = id ? S.markets.find((x) => x.id === id) : null;
  if (id && !m) return;
  const first = !S.markets.length;
  const val = (k, d = "") => esc(m ? m[k] : d);
  // Solo se pueden elegir los súper que funcionan con el asistente (js/markets.js)
  const preset = m ? marketFor(m.url) : null;
  const chosen = preset || MARKETS[0];
  openModal(`<form data-form="market" class="stack" ${m ? `data-id="${m.id}"` : ""}>
    <h2>${m ? "Editar supermercado" : "Nuevo supermercado"}</h2>
    ${m && !preset ? `<p class="muted small">«${esc(m.name)}» no funciona con el asistente. Elige uno de los que sí funcionan.</p>` : ""}
    <label>Supermercado<select name="preset" required>
      ${MARKETS.map((x) => `<option value="${x.key}" ${x === chosen ? "selected" : ""}>${esc(x.name)}</option>`).join("")}
    </select></label>
    <label>Nombre<input name="name" value="${esc(preset ? m.name : chosen.name)}" required maxlength="80" placeholder="${esc(chosen.name)}"></label>
    <input type="hidden" name="url" value="${esc(preset ? m.url : chosen.url)}">
    <label>Usuario o email <span class="muted small">(opcional)</span><input name="username" value="${val("username")}" maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
    <label>Contraseña ${m?.has_password ? `<span class="muted small">(guardada; déjala vacía para no cambiarla)</span>` : `<span class="muted small">(opcional)</span>`}
      <input name="password" type="password" maxlength="200" autocomplete="new-password" placeholder="${m?.has_password ? "••••••••" : ""}"></label>
    ${m?.has_password ? `<label class="inline"><input type="checkbox" name="clear_password"> Borrar la contraseña guardada</label>` : ""}
    <label class="inline"><input type="checkbox" name="is_main" ${(m ? m.is_main : first) ? "checked" : ""}> Supermercado principal</label>
    <p class="muted small">No hace falta la contraseña: el asistente usa la sesión que abras en la web del súper (en la app o en tu navegador). Si la guardas, va cifrada y no se puede volver a ver desde la app.</p>
    <div class="row"><button class="btn primary">Guardar</button>
      ${m ? `<button type="button" class="btn danger" data-act="market-delete" data-id="${m.id}">Borrar</button>` : ""}
      <button type="button" class="btn link" data-act="close">Cancelar</button></div>
  </form>`);
}

// ---------- Carga de datos ----------
async function loadProfile() {
  S.profile = check(await sb.from("profiles").select("*").eq("id", S.user.id).maybeSingle());
}
async function loadFamily() {
  if (!S.profile?.family_id) {
    S.family = null;
    S.members = [];
    return;
  }
  S.family = check(await sb.from("families").select("*").eq("id", S.profile.family_id).maybeSingle());
  S.members = check(await sb.from("profiles").select("*").eq("family_id", S.profile.family_id).order("created_at"));
  await loadAiStatus();
}
async function loadMenu() {
  S.menu = check(await sb.from("menu_items").select("*").eq("family_id", S.family.id).eq("week_start", S.week));
}
async function loadShop() {
  S.shop = check(await sb.from("shopping_items").select("*").eq("family_id", S.family.id).order("name"));
}
async function loadMarkets() {
  // Sin la tabla (SQL 0003 sin ejecutar) la app sigue funcionando
  const { data, error } = await sb.from("supermarkets")
    .select("id, name, url, username, has_password, is_main, created_at")
    .eq("family_id", S.family.id).order("is_main", { ascending: false }).order("created_at");
  if (error) console.warn("supermercados:", error.message);
  S.markets = data ?? [];
}
async function loadPrefs() {
  S.prefs = check(await sb.from("preferences").select("*").order("item"));
}

// Primera carga tras iniciar sesión: si falla, se muestra el error en vez de quedarse "Cargando…"
async function initialLoad() {
  S.loadError = "";
  try {
    await refreshAll();
    if (!S.profile) throw new Error("No se encontró tu perfil. ¿Ejecutaste los SQL de supabase/migrations?");
  } catch (e) {
    console.error(e);
    S.loadError = e?.message || String(e);
    render();
  }
}

async function refreshAll() {
  if (!S.user) return render();
  await loadProfile();
  if (!S.profile) {
    // Perfil aún no creado por el trigger; reintento breve
    await new Promise((r) => setTimeout(r, 800));
    await loadProfile();
  }
  await loadFamily();
  if (S.family) {
    await Promise.all([loadMenu(), loadShop(), loadPrefs(), loadMarkets()]);
    subscribe();
  } else {
    unsubscribe();
  }
  render();
}

// ---------- Tiempo real ----------
let refreshTimer = null;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => refreshAll().catch(fail), 400);
}
function subscribe() {
  if (S.channel) return;
  S.channel = sb.channel("familia");
  for (const table of ["menu_items", "shopping_items", "preferences", "families", "profiles", "supermarkets"]) {
    S.channel.on("postgres_changes", { event: "*", schema: "public", table }, scheduleRefresh);
  }
  S.channel.subscribe();
}
function unsubscribe() {
  if (S.channel) sb.removeChannel(S.channel);
  S.channel = null;
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && S.user) scheduleRefresh();
});
// Por si el tiempo real se corta (redes móviles), refresco suave cada minuto
setInterval(() => {
  if (document.visibilityState === "visible" && S.family && !S.aiBusy && $modal.hidden) scheduleRefresh();
}, 60000);

// ---------- Acciones (clics) ----------
document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-act]");
  if (!el || el.tagName === "INPUT") return;
  const act = el.dataset.act;
  const id = el.dataset.id ? Number(el.dataset.id) || el.dataset.id : null;
  e.preventDefault();
  try {
    switch (act) {
      case "close": return closeModal();
      case "retry": return await initialLoad();
      case "logout":
        unsubscribe();
        await sb.auth.signOut();
        location.hash = "#/";
        return;
      case "forgot": {
        const email = document.getElementById("a-email")?.value || prompt("Tu email:");
        if (!email) return;
        check(await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname }));
        return toast("Te hemos enviado un email para cambiar la contraseña");
      }
      case "week":
        S.week = addDays(S.week, Number(el.dataset.delta));
        await loadMenu();
        return render();
      case "dish": return dishModal(Number(el.dataset.day), el.dataset.meal);
      case "variant-new": return dishModal(Number(el.dataset.day), el.dataset.meal, true);
      case "dish-delete": {
        const gone = S.menu.find((i) => i.id === id);
        check(await sb.from("menu_items").delete().eq("id", id));
        if (gone && isVariant(gone)) await invalidateCommon(gone.day, gone.meal);
        closeModal();
        await loadMenu();
        return render();
      }
      case "generate": return await generateModal();
      case "ingredients": return await runIngredients();
      case "recipe": {
        const x = S.menu.find((i) => i.id === id);
        el.disabled = true;
        el.textContent = "Escribiendo la receta…";
        try {
          await callAI({ action: "recipe", item_id: id });
        } catch (e) {
          el.disabled = false;
          el.textContent = "Escribir la receta con IA";
          throw e;
        }
        await loadMenu();
        render();
        return x && dishModal(x.day, x.meal);
      }
      case "to-shop": return await menuToShop();
      case "shop-edit": return shopEditModal(id);
      case "dia-shop": return await diaShop();
      case "dia-bookmarklet": return bookmarkletModal();
      case "dia-alts": {
        const lines = pickedAlternatives($modal, S.diaRes);
        if (!lines.length) return toast("Elige alguna alternativa");
        closeModal();
        return await diaShop(lines);
      }
      case "market-new": return marketModal(null);
      case "market-edit": return marketModal(el.dataset.id);
      case "market-delete":
        if (!confirm("¿Borrar este supermercado y su contraseña?")) return;
        await callAI({ action: "delete_supermarket", id: el.dataset.id });
        closeModal();
        await refreshAll();
        return toast("Supermercado borrado");
      case "shop-delete":
        check(await sb.from("shopping_items").delete().eq("id", id));
        closeModal();
        await loadShop();
        return render();
      case "clear-done":
        check(await sb.from("shopping_items").delete().eq("family_id", S.family.id).eq("checked", true));
        await loadShop();
        return render();
      case "pref-del":
        check(await sb.from("preferences").delete().eq("id", id));
        await loadPrefs();
        return render();
      case "share": {
        const link = inviteLink();
        const text = `Únete a "${S.family.name}" en Yes Chef (código ${S.family.invite_code})`;
        if (navigator.share) {
          try { await navigator.share({ title: "Yes Chef", text, url: link }); } catch { /* cancelado */ }
        } else {
          await navigator.clipboard.writeText(link);
          toast("Enlace copiado");
        }
        return;
      }
      case "new-code":
        if (!confirm("El código y el enlace actuales dejarán de funcionar. ¿Cambiar?")) return;
        check(await sb.rpc("regenerate_invite_code"));
        return await refreshAll();
      case "member-new": return memberModal(null);
      case "member-edit": return memberModal(el.dataset.id);
      case "member-code": {
        const m = S.members.find((x) => x.id === el.dataset.id);
        if (!m) return;
        const code = check(await sb.rpc("member_link_code", { p_id: m.id }));
        return memberCodeModal(m, code);
      }
      case "member-code-share": {
        const m = S.members.find((x) => x.id === el.dataset.id);
        const code = el.dataset.code, link = memberCodeLink(code);
        const text = `${m ? m.name + ", ya" : "Ya"} puedes tener tu cuenta en Yes Chef y conservar tus gustos (código ${code})`;
        if (navigator.share) {
          try { await navigator.share({ title: "Yes Chef", text, url: link }); } catch { /* cancelado */ }
        } else {
          await navigator.clipboard.writeText(link);
          toast("Enlace copiado");
        }
        return;
      }
      case "make-admin":
        check(await sb.rpc("make_admin", { p_user: el.dataset.id }));
        return await refreshAll();
      case "remove-member":
        if (!confirm(hasAccount(S.members.find((m) => m.id === el.dataset.id) || {})
          ? "¿Quitar a este miembro de la familia?"
          : "¿Borrar a este miembro? Se perderán sus gustos.")) return;
        check(await sb.rpc("remove_member", { p_user: el.dataset.id }));
        return await refreshAll();
      case "leave":
        if (!confirm(S.members.filter(hasAccount).length === 1
          ? "Eres el último miembro: se borrarán la familia, sus menús y su lista. ¿Seguro?"
          : "¿Salir de la familia? Dejarás de ver sus menús y su lista.")) return;
        check(await sb.rpc("leave_family"));
        unsubscribe();
        return await refreshAll();
      case "del-key": {
        const prov = el.dataset.provider || "anthropic";
        if (!confirm(`¿Borrar la API key de ${AI_PROVIDERS[prov].name}? Si tenéis key de otra IA se pasará a usar esa; si no, no se podrán generar menús hasta añadir otra (salvo la IA de prueba, si la hay).`)) return;
        await callAI({ action: "save_api_key", provider: prov, api_key: "" });
        await refreshAll();
        return toast(`API key de ${AI_PROVIDERS[prov].name} borrada`);
      }
    }
  } catch (err) {
    fail(err);
  }
});

document.addEventListener("change", async (e) => {
  const el = e.target;
  // Al elegir un supermercado de la lista, se rellenan nombre y web
  if (el.name === "preset" && el.form?.dataset.form === "market") {
    const p = MARKETS.find((x) => x.key === el.value);
    if (p) {
      el.form.elements.name.value = p.name;
      el.form.elements.url.value = p.url;
    }
    return;
  }
  if (el.form?.dataset.form === "settings" && (el.name === "ai_provider" || el.name === "ai_model")) {
    const prov = el.form.elements.ai_provider.value;
    if (el.name === "ai_provider") el.form.elements.ai_model.innerHTML = modelOptions(prov, Object.keys(AI_PROVIDERS[prov].models)[0]);
    const other = el.form.elements.ai_model.value === OTHER_MODEL;
    const box = el.form.querySelector(".custom-model");
    box.hidden = !other;
    box.querySelector("input").placeholder = `Tal como lo escribe ${AI_PROVIDERS[prov].company}`;
    if (!other) el.form.elements.ai_model_other.value = "";
    return;
  }
  if (el.dataset.act === "double") {
    const m = S.members.find((x) => x.id === el.dataset.id);
    const prev = m?.double_portion;
    if (m) m.double_portion = el.checked;
    render();
    try {
      check(await sb.rpc("set_double_portion", { p_id: el.dataset.id, p_double: el.checked }));
      toast(el.checked ? "Contará como 2 raciones" : "Contará como 1 ración");
    } catch (err) {
      if (m) m.double_portion = prev;
      render();
      fail(err);
    }
    return;
  }
  if (el.dataset.act !== "toggle") return;
  const id = Number(el.dataset.id);
  const item = S.shop.find((i) => i.id === id);
  if (item) item.checked = el.checked;
  render();
  try {
    check(await sb.from("shopping_items").update({ checked: el.checked }).eq("id", id));
  } catch (err) {
    fail(err);
    await loadShop();
    render();
  }
});

// ---------- Formularios ----------
document.addEventListener("submit", async (e) => {
  const form = e.target.closest("form[data-form]");
  if (!form) return;
  e.preventDefault();
  const fd = new FormData(form);
  const v = (k) => String(fd.get(k) ?? "").trim();
  const btn = form.querySelector("button:not([type=button])");
  if (btn) btn.disabled = true;
  try {
    switch (form.dataset.form) {
      case "login":
        check(await sb.auth.signInWithPassword({ email: v("email"), password: String(fd.get("password")) }));
        location.hash = "#/menu";
        break;
      case "register": {
        const data = check(await sb.auth.signUp({
          email: v("email"), password: String(fd.get("password")),
          options: { data: { name: v("name") }, emailRedirectTo: location.origin + location.pathname },
        }));
        if (!data.session) {
          openModal(`<h2>Revisa tu email</h2><p>Te hemos enviado un enlace para confirmar la cuenta. Después, vuelve aquí y entra.</p>
            <button class="btn primary" data-act="close">Vale</button>`);
          location.hash = "#/entrar";
        }
        break;
      }
      case "join":
        check(await sb.rpc("join_family", { p_code: v("code") }));
        localStorage.removeItem("pendingInvite");
        await refreshAll();
        toast("¡Ya estás en la familia!");
        location.hash = "#/gustos";
        break;
      case "create":
        check(await sb.rpc("create_family", { p_name: v("name") }));
        localStorage.removeItem("pendingInvite");
        await refreshAll();
        location.hash = "#/familia";
        break;
      case "dish": {
        const dish = v("dish").slice(0, 200);
        const notes = v("notes").slice(0, 500);
        const id = form.dataset.id ? Number(form.dataset.id) : null;
        const day = Number(form.dataset.day), meal = form.dataset.meal;
        const variant = form.dataset.variant !== undefined;
        const members = variant ? fd.getAll("members").map(String) : [];
        if (variant && !members.length) throw new Error("Marca para quién es este plato.");
        if (variant && !dish && !id) throw new Error("Escribe el plato.");
        const prev = S.menu.find((i) => i.id === id);
        const sameMembers = prev && [...own(prev)].sort().join() === [...members].sort().join();
        if (id && variant && !dish) {
          check(await sb.from("menu_items").delete().eq("id", id));
        } else if (id) {
          const patch = { dish, notes };
          if (variant) patch.members = members;
          if (prev?.dish !== dish || (variant && !sameMembers)) patch.ingredients = null;
          if (prev?.dish !== dish && prev?.recipe) patch.recipe = null;
          check(await sb.from("menu_items").update(patch).eq("id", id));
        } else if (dish) {
          check(await sb.from("menu_items").insert({
            family_id: S.family.id, week_start: S.week, day, meal, members, dish, notes, ingredients: null,
          }));
        }
        if (variant && (!sameMembers || (prev?.dish ? 1 : 0) !== (dish ? 1 : 0))) await invalidateCommon(day, meal);
        closeModal();
        await loadMenu();
        render();
        if (dish && aiReady() && S.menu.some((i) => i.dish && i.ingredients === null)) await runIngredients();
        break;
      }
      case "regen":
        closeModal();
        S.aiBusy = "Buscando otra idea…";
        render();
        try {
          await callAI({ action: "regenerate", item_id: Number(form.dataset.id), hint: v("hint") });
          await loadMenu();
        } finally {
          S.aiBusy = "";
          render();
        }
        break;
      case "generate": {
        const instructions = v("instructions");
        localStorage.setItem("lastInstructions", instructions);
        const variants = S.members.length > 1 && fd.get("variants") === "on";
        if (S.members.length > 1) {
          if (variants) localStorage.removeItem("noVariants");
          else localStorage.setItem("noVariants", "1");
        }
        const leftovers = [...new Set([...fd.getAll("leftover").map(String),
          ...v("leftover_other").split(/[,;\n]/)].map((x) => x.trim().slice(0, 120)).filter(Boolean))].slice(0, 40);
        closeModal();
        await savePantry(S.week, leftovers);
        S.aiBusy = "Pensando el menú de la semana… (puede tardar un minuto)";
        render();
        try {
          await callAI({ action: "generate_week", week_start: S.week, instructions, variants, leftovers });
          await loadMenu();
        } finally {
          S.aiBusy = "";
          render();
        }
        await runIngredients();
        toast("¡Menú listo! Toca un plato para cambiarlo.");
        break;
      }
      case "to-shop": {
        const names = JSON.parse(form.dataset.questions || "[]");
        const skip = new Set(fd.getAll("have").map((i) => names[Number(i)]));
        const agg = (pendingAgg || []).filter((a) => !skip.has(a.name));
        pendingAgg = null;
        closeModal();
        await saveMenuList(agg);
        if (skip.size) toast(`Lista actualizada. No se añaden ${skip.size} producto(s) que ya tenéis.`);
        break;
      }
      case "shop-add":
        check(await sb.from("shopping_items").insert({
          family_id: S.family.id, name: v("name").slice(0, 150), quantity: v("quantity").slice(0, 80),
          section: v("section"), source: "manual", created_by: S.user.id,
        }));
        form.reset();
        form.querySelector("select").value = v("section");
        await loadShop();
        render();
        document.getElementById("s-name")?.focus();
        break;
      case "shop-edit":
        check(await sb.from("shopping_items").update({
          name: v("name").slice(0, 150), quantity: v("quantity").slice(0, 80), section: v("section"),
          ...(form.elements.buy_rule ? { buy_rule: v("buy_rule") } : {}),
        }).eq("id", Number(form.dataset.id)));
        closeModal();
        await loadShop();
        render();
        break;
      case "pref-add": {
        const items = [...new Set(v("item").split(",").map((s) => s.trim().slice(0, 120)).filter(Boolean))];
        if (!items.length) break;
        const user_id = form.dataset.user;
        // Si ya estaba en otra lista (p.ej. "le gusta" → "no le gusta"), se mueve
        check(await sb.from("preferences").delete().eq("user_id", user_id).in("item", items));
        check(await sb.from("preferences").insert(items.map((item) => ({ user_id, kind: form.dataset.kind, item }))));
        form.reset();
        await loadPrefs();
        render();
        break;
      }
      case "notes":
        check(await sb.from("profiles").update({ notes: v("notes").slice(0, 500) }).eq("id", S.user.id));
        await refreshAll();
        toast("Guardado");
        break;
      case "member": {
        if (form.dataset.id) {
          check(await sb.rpc("update_member", { p_id: form.dataset.id, p_name: v("name"), p_notes: v("notes") }));
        } else {
          check(await sb.rpc("add_member", { p_name: v("name"), p_notes: v("notes") }));
        }
        closeModal();
        await refreshAll();
        toast(form.dataset.id ? "Guardado" : "Miembro añadido. Apunta sus gustos en Gustos.");
        break;
      }
      case "member-notes": {
        const m = S.members.find((x) => x.id === form.dataset.id);
        check(await sb.rpc("update_member", { p_id: form.dataset.id, p_name: m?.name || "", p_notes: v("notes") }));
        await refreshAll();
        toast("Guardado");
        break;
      }
      case "claim":
        check(await sb.rpc("claim_member", { p_code: v("code") }));
        await refreshAll();
        toast("¡Listo! Ya tienes tus gustos y platos.");
        location.hash = "#/gustos";
        break;
      case "myname":
        check(await sb.from("profiles").update({ name: v("name").slice(0, 80) }).eq("id", S.user.id));
        await refreshAll();
        toast("Guardado");
        break;
      case "tips":
        check(await sb.rpc("update_family_tips", { p_tips: String(fd.get("tips") ?? "") }));
        await refreshAll();
        toast("Tips guardados");
        break;
      case "apikey": {
        const key = v("api_key");
        if (!key) break;
        const prov = form.dataset.provider || "anthropic";
        const r = await callAI({ action: "save_api_key", provider: prov, api_key: key });
        form.reset();
        await refreshAll();
        toast(r?.provider === prov ? `API key de ${AI_PROVIDERS[prov].name} guardada y en uso` : `API key de ${AI_PROVIDERS[prov].name} guardada`);
        break;
      }
      case "market":
        await callAI({
          action: "save_supermarket", id: form.dataset.id || null,
          name: v("name"), url: v("url"), username: v("username"),
          password: String(fd.get("password") ?? ""),
          clear_password: fd.get("clear_password") === "on", is_main: fd.get("is_main") === "on",
        });
        closeModal();
        await refreshAll();
        toast("Supermercado guardado");
        break;
      case "settings": {
        const prov = v("ai_provider") || "anthropic";
        const model = v("ai_model") === OTHER_MODEL ? v("ai_model_other") : v("ai_model");
        if (!model) throw new Error("Escribe el nombre del modelo, o elige uno de la lista.");
        const res = await sb.rpc("update_family", {
          p_name: v("name"), p_ai_provider: prov, p_ai_model: model, p_servings: Number(v("servings")) || 0,
          p_meals: fd.getAll("meals").map(String),
        });
        if (res.error && /function|schema cache/i.test(res.error.message)) {
          throw new Error("Falta actualizar la base de datos: ejecuta supabase/migrations/0011_ai_providers.sql en Supabase (mira el README).");
        }
        check(res);
        if (prov !== aiProvider() && !keyHints()[prov] && !(prov === "anthropic" && S.ai?.trial)) {
          toast(`Ahora se usa ${AI_PROVIDERS[prov].name}: guarda su API key arriba para poder generar menús.`, 6000);
        }
        await refreshAll();
        toast("Ajustes guardados");
        break;
      }
      case "newpass":
        check(await sb.auth.updateUser({ password: String(fd.get("password")) }));
        closeModal();
        toast("Contraseña cambiada");
        break;
    }
  } catch (err) {
    fail(err);
  } finally {
    if (btn && btn.isConnected) btn.disabled = false;
  }
});

// ---------- Arranque ----------
// Sombra bajo la barra superior solo cuando el contenido pasa por debajo
const onScroll = () => document.body.classList.toggle("scrolled", window.scrollY > 4);
window.addEventListener("scroll", onScroll, { passive: true });
onScroll();

window.addEventListener("hashchange", () => {
  const r = route();
  if (r.name === "unirse" && r.arg) {
    localStorage.setItem("pendingInvite", r.arg.toUpperCase());
    location.hash = S.user ? "#/" : "#/registro";
    return;
  }
  render();
});

sb.auth.onAuthStateChange((event, session) => {
  const prev = S.user?.id;
  S.user = session?.user ?? null;
  if (event === "PASSWORD_RECOVERY") {
    openModal(`<form data-form="newpass" class="stack"><h2>Nueva contraseña</h2>
      <label>Contraseña<input name="password" type="password" minlength="8" required autocomplete="new-password"></label>
      <button class="btn primary">Guardar</button></form>`);
  }
  if (!S.user) {
    S.profile = S.family = null;
    unsubscribe();
    render();
  } else if (S.user.id !== prev) {
    S.profile = null;
    // fuera del callback para no bloquear el cliente de auth
    setTimeout(initialLoad, 0);
  }
});

{
  const r = route();
  if (r.name === "unirse" && r.arg) {
    localStorage.setItem("pendingInvite", r.arg.toUpperCase());
    history.replaceState(null, "", "#/registro");
  }
}
render();

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
