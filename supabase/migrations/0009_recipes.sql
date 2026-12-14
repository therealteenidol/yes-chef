-- =====================================================================
-- Receta de cada plato del menú.
--
-- La IA la escribe a la vez que los ingredientes, para que use justo lo
-- que va a la lista de la compra. Formato:
--   { "minutes": 30, "steps": ["Pica la cebolla…", "…"] }
-- null = todavía sin receta (platos de antes o escritos a mano).
--
-- Se puede ejecutar varias veces sin romper nada.
-- =====================================================================

alter table public.menu_items add column if not exists recipe jsonb;
