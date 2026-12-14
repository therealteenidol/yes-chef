// Junta los ingredientes del menú para la lista de la compra, sumando cantidades si las unidades coinciden.
// Además junta el mismo producto escrito de formas distintas ("muslo de pollo troceado" = "muslo de pollo",
// "pan de barra" = "barra de pan") con productKey(), y admite un mapa de nombres que manda la IA.

const UNITS = {
  "": ["ud", 1], u: ["ud", 1], ud: ["ud", 1], uds: ["ud", 1], unidad: ["ud", 1], unidades: ["ud", 1],
  g: ["g", 1], gr: ["g", 1], grs: ["g", 1], gramo: ["g", 1], gramos: ["g", 1],
  kg: ["g", 1000], kilo: ["g", 1000], kilos: ["g", 1000],
  ml: ["ml", 1], cl: ["ml", 10], l: ["ml", 1000], litro: ["ml", 1000], litros: ["ml", 1000],
};

// Unidades sueltas ("dientes", "latas"…): se suman en singular y se muestran en plural si hace falta
function unitKey(u) {
  return u.length > 3 && u.endsWith("s") ? u.slice(0, -1) : u;
}

export function parseQty(q) {
  const m = String(q).trim().toLowerCase().match(/^(\d+(?:[.,]\d+)?)\s*([a-záéíóúñ]*)\.?$/u);
  if (!m) return null;
  const n = parseFloat(m[1].replace(",", "."));
  const u = UNITS[m[2]];
  return u ? [n * u[1], u[0]] : [n, unitKey(m[2])];
}

function fmt(n) {
  return (Math.round(n * 100) / 100).toString().replace(".", ",");
}

export function formatQty(n, unit) {
  if (unit === "g" && n >= 1000) return `${fmt(n / 1000)} kg`;
  if (unit === "ml" && n >= 1000) return `${fmt(n / 1000)} l`;
  if (unit && !["ud", "g", "ml"].includes(unit) && n > 1 && !unit.endsWith("s")) {
    return `${fmt(n)} ${/[aeiouáéíóú]$/.test(unit) ? unit + "s" : unit + "es"}`;
  }
  return unit ? `${fmt(n)} ${unit}` : fmt(n);
}

// Palabras que describen cómo se prepara o se presenta algo, no un producto distinto
const PREP = new Set([
  "troceado", "troceada", "trozo", "trozos", "picado", "picada", "rallado", "rallada", "cortado", "cortada",
  "fileteado", "fileteada", "filete", "filetes", "dado", "dados", "taco", "tacos", "rodaja", "rodajas",
  "laminado", "laminada", "lamina", "laminas", "tira", "tiras", "fresco", "fresca", "limpio", "limpia",
  "pelado", "pelada", "deshuesado", "deshuesada", "entero", "entera", "mediano", "mediana", "grande",
  "pequeno", "pequena", "natural",
]);
const STOP = new Set(["de", "del", "en", "la", "el", "los", "las", "a", "al", "y", "con", "para"]);

// Solo sirve para comparar: "limones"/"limón" → "limon", "tomates"/"tomate" → "tomate", "nueces"/"nuez" → "nuez"
function singular(w) {
  if (w.length <= 3) return w;
  if (w.endsWith("s")) w = w.slice(0, -1);
  if (/[^aeiou]ce$/.test(w) || /[aeiou]ce$/.test(w) && w.length > 4) return w.slice(0, -2) + "z";
  if (/[lnrdjy]e$/.test(w)) return w.slice(0, -1);
  return w;
}

// Clave para reconocer el mismo producto: sin tildes, mayúsculas, plurales, preparaciones ni orden de palabras
export function productKey(name) {
  const words = String(name).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/\(.*?\)/g, " ").split(/[^a-zñ0-9]+/).filter(Boolean)
    .map(singular).filter((w) => !STOP.has(w) && !PREP.has(w));
  return words.length ? [...new Set(words)].sort().join(" ") : String(name).trim().toLowerCase();
}

// rename: Map opcional "nombre original" (o su productKey) → "nombre a usar" (lo que junta la IA al consolidar)
export function aggregateIngredients(list, rename) {
  const groups = new Map();
  for (const i of list) {
    const raw = String(i.name || "").trim();
    if (!raw) continue;
    const name = (rename?.get(raw) || rename?.get(productKey(raw)) || raw).trim();
    const key = productKey(name);
    if (!groups.has(key)) groups.set(key, { names: new Map(), section: i.section || "Otros", sums: new Map(), other: [] });
    const g = groups.get(key);
    g.names.set(name, (g.names.get(name) || 0) + 1);
    const q = String(i.quantity || "").trim();
    if (!q) continue;
    const p = parseQty(q);
    if (p) g.sums.set(p[1], (g.sums.get(p[1]) || 0) + p[0]);
    else if (!g.other.includes(q)) g.other.push(q);
  }
  return [...groups.values()].map((g) => ({
    name: bestName(g.names),
    section: g.section,
    quantity: [...[...g.sums].map(([u, n]) => formatQty(n, u)), ...g.other].join(" + "),
  }));
}

// El nombre que más se repite; a igualdad, el más corto (sin "troceado", "rallado"…)
function bestName(names) {
  return [...names].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0];
}

// ---------- Compra anterior ----------

// ¿Es el mismo producto? Igual clave, o las palabras de uno están todas en el otro
// ("aceite de oliva" = "aceite de oliva virgen extra", "huevos" = "huevos camperos")
export function sameProduct(a, b) {
  const ka = productKey(a).split(" ");
  const kb = productKey(b).split(" ");
  const [small, big] = ka.length <= kb.length ? [ka, kb] : [kb, ka];
  return small.every((w) => big.includes(w));
}

// Lo que suele durar más de una semana: se pregunta si aún queda antes de volver a comprarlo
const DURABLE_SECTIONS = new Set(["Despensa", "Bebidas", "Droguería y limpieza", "Congelados"]);
const DURABLE_WORDS = new Set([
  "aceite", "vinagre", "sal", "azucar", "harina", "arroz", "pasta", "macarron", "espagueti", "fideo", "lenteja",
  "garbanzo", "alubia", "judion", "huevo", "ajo", "cebolla", "patata", "pimienta", "pimenton", "oregano", "comino",
  "laurel", "canela", "perejil", "especia", "caldo", "pastilla", "levadura", "mantequilla", "mostaza", "mayonesa",
  "ketchup", "soja", "miel", "cafe", "cacao", "leche", "tomate frito", "tomate triturado", "pan rallado",
  "maicena", "conserva", "atun", "lata", "galleta", "cereal", "chocolate", "nuez", "almendra", "pinon", "pasa",
  "queso rallado", "queso curado", "parmesano", "colacao", "infusion", "te",
]);
export function isDurable(name, section) {
  if (DURABLE_SECTIONS.has(section)) return true;
  const key = " " + productKey(name) + " ";
  const plain = " " + String(name).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "") + " ";
  for (const w of DURABLE_WORDS) {
    if (w.includes(" ") ? plain.includes(w) : key.includes(" " + w + " ")) return true;
  }
  return false;
}

// Lo fresco que puede sobrar de una semana para otra (pollo, verdura, yogures…)
const FRESH_SECTIONS = new Set(["Carne", "Pescado", "Frutas y verduras", "Lácteos y huevos", "Panadería"]);
export function isFresh(name, section) {
  return FRESH_SECTIONS.has(section) && !isDurable(name, section);
}

// Último apunte de cada producto del historial (lista ordenada de más nuevo a más viejo)
export function latestByProduct(history) {
  const seen = new Map();
  for (const h of history) {
    const k = productKey(h.name);
    if (!seen.has(k)) seen.set(k, h);
  }
  return [...seen.values()];
}

// Preguntas al pasar el menú a la lista:
//  - lo que dijisteis que os quedaba al crear el menú de la semana (pantry) → marcado "ya lo tenemos"
//  - lo duradero que ya se compró (history) → sin marcar, "¿os sigue quedando?"
export function stockQuestions(agg, history, pantry = []) {
  const latest = latestByProduct(history);
  const out = [];
  for (const a of agg) {
    const left = pantry.find((p) => sameProduct(p, a.name));
    if (left) { out.push({ name: a.name, have: true, leftover: left }); continue; }
    if (!isDurable(a.name, a.section)) continue;
    const prev = latest.find((h) => sameProduct(h.name, a.name));
    if (prev) out.push({ name: a.name, have: false, bought: prev });
  }
  return out;
}
