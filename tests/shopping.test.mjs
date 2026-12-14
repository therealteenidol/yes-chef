// node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { aggregateIngredients, productKey } from "../js/shopping.js";

const I = (name, quantity) => ({ name, quantity, section: "Otros" });
const byName = (list) => Object.fromEntries(list.map((i) => [i.name, i.quantity]));

test("junta el mismo producto escrito distinto", () => {
  const out = byName(aggregateIngredients([
    I("Muslo de pollo", "500 g"), I("muslo de pollo troceado", "1 kg"),
    I("Pan de barra", "1 ud"), I("Barra de pan", "2"),
    I("Tomate", "3 ud"), I("Tomates", "2"),
    I("Limones", "2"), I("limón", "1"),
    I("Ajo", "2 dientes"), I("ajos", "1 diente"),
  ]));
  assert.deepEqual(out, {
    "Muslo de pollo": "1,5 kg", "Pan de barra": "3 ud", "Tomate": "5 ud", "limón": "3 ud", "Ajo": "3 dientes",
  });
});

test("no junta productos distintos", () => {
  const out = aggregateIngredients([
    I("Leche", "1 l"), I("Leche de coco", "400 ml"), I("Tomate", "2"), I("Tomate triturado", "400 g"),
    I("Ajo", "2"), I("Ajo en polvo", "1 ud"),
  ]);
  assert.equal(out.length, 6);
});

test("aplica los nombres que junta la IA", () => {
  const rename = new Map([["queso rallado", "Queso parmesano rallado"]]);
  const out = byName(aggregateIngredients([I("Queso parmesano rallado", "50 g"), I("queso rallado", "100 g")], rename));
  assert.deepEqual(out, { "Queso parmesano rallado": "150 g" });
});

test("productKey", () => {
  assert.equal(productKey("Nueces"), productKey("nuez"));
  assert.equal(productKey("Pechugas de pollo"), productKey("pechuga de pollo fileteada"));
  assert.notEqual(productKey("Leche"), productKey("Leche de coco"));
});

import { sameProduct, isDurable, isFresh, stockQuestions } from "../js/shopping.js";

test("reconoce el mismo producto con más o menos detalle", () => {
  assert.ok(sameProduct("Aceite de oliva", "aceite de oliva virgen extra"));
  assert.ok(sameProduct("Huevos", "huevo camperos"));
  assert.ok(!sameProduct("Leche", "Pechuga de pollo"));
});

test("distingue lo que dura de lo fresco", () => {
  assert.ok(isDurable("Huevos", "Lácteos y huevos"));
  assert.ok(isDurable("Aceite de oliva", "Otros"));
  assert.ok(isDurable("Arroz redondo", "Despensa"));
  assert.ok(isDurable("Tomate frito", "Otros"));
  assert.ok(!isDurable("Tomate", "Frutas y verduras"));
  assert.ok(!isDurable("Pechuga de pollo", "Carne"));
  assert.ok(isFresh("Pechuga de pollo", "Carne"));
  assert.ok(!isFresh("Huevos", "Lácteos y huevos"));
});

test("pregunta por lo duradero ya comprado y por lo que os queda", () => {
  const agg = [
    { name: "Huevos", section: "Lácteos y huevos" },
    { name: "Aceite de oliva", section: "Despensa" },
    { name: "Pechuga de pollo", section: "Carne" },
    { name: "Arroz", section: "Despensa" },
    { name: "Tomate", section: "Frutas y verduras" },
  ];
  const history = [
    { name: "Huevos camperos", section: "Lácteos y huevos", bought_at: "2026-12-08" },
    { name: "Aceite de oliva virgen extra", section: "Despensa", bought_at: "2026-12-01" },
    { name: "Pechuga de pollo", section: "Carne", bought_at: "2026-12-08" },
    { name: "Tomate", section: "Frutas y verduras", bought_at: "2026-12-08" },
  ];
  const q = stockQuestions(agg, history, ["pollo"]);
  assert.deepEqual(q.map((x) => [x.name, x.have]), [["Huevos", false], ["Aceite de oliva", false], ["Pechuga de pollo", true]]);
});
