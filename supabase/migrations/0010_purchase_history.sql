-- =====================================================================
-- Compra anterior: historial de lo que se ha comprado y lo que queda en casa.
--
-- purchase_history: cada vez que un producto de la lista se marca como
--   comprado (a mano o desde el asistente del súper) se apunta aquí. Si se
--   desmarca, se quita. Si luego se borra de la lista ("Borrar comprados"),
--   el apunte se queda. La app lo usa para:
--     - al pasar un menú a la lista, preguntar si aún queda de lo que dura
--       más de una semana (huevos, aceite, arroz…) y no comprarlo dos veces;
--     - al crear un menú nuevo, preguntar si sobró algo fresco de la compra
--       anterior (pollo, verduras…) y pedir a la IA que lo aproveche.
--
-- week_pantry: lo que la familia dijo que le quedaba en casa al generar el
--   menú de una semana, para no volver a comprarlo al pasar ese menú a la lista.
--
-- Se puede ejecutar varias veces sin romper nada.
-- =====================================================================

create table if not exists public.purchase_history (
  id               bigint generated always as identity primary key,
  family_id        uuid not null references public.families on delete cascade,
  shopping_item_id bigint unique references public.shopping_items on delete set null,
  name             text not null,
  quantity         text not null default '',
  section          text not null default 'Otros',
  bought_at        timestamptz not null default now()
);
create index if not exists purchase_history_family_idx on public.purchase_history (family_id, bought_at desc);

create table if not exists public.week_pantry (
  family_id  uuid not null references public.families on delete cascade,
  week_start date not null,
  items      text[] not null default '{}',
  updated_at timestamptz not null default now(),
  primary key (family_id, week_start)
);

alter table public.purchase_history enable row level security;
alter table public.week_pantry      enable row level security;

drop policy if exists purchase_history_select on public.purchase_history;
create policy purchase_history_select on public.purchase_history for select to authenticated
  using (family_id = public.my_family_id());
-- Solo lo escribe el trigger; desde la app solo se lee
revoke insert, update, delete on public.purchase_history from authenticated, anon;
grant select on public.purchase_history to authenticated;

drop policy if exists week_pantry_all on public.week_pantry;
create policy week_pantry_all on public.week_pantry for all to authenticated
  using (family_id = public.my_family_id()) with check (family_id = public.my_family_id());
grant select, insert, update, delete on public.week_pantry to authenticated;
grant all on public.purchase_history, public.week_pantry to service_role;

-- Apunta o quita del historial al marcar / desmarcar en la lista
create or replace function public.track_purchase()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.checked and (tg_op = 'INSERT' or not old.checked) then
    insert into public.purchase_history (family_id, shopping_item_id, name, quantity, section)
    values (new.family_id, new.id, new.name, new.quantity, new.section)
    on conflict (shopping_item_id) do update
      set name = excluded.name, quantity = excluded.quantity, section = excluded.section, bought_at = now();
  elsif not new.checked and tg_op = 'UPDATE' and old.checked then
    delete from public.purchase_history where shopping_item_id = new.id;
  elsif new.checked and tg_op = 'UPDATE' then
    -- Ya comprado y se corrige el nombre o la cantidad
    update public.purchase_history set name = new.name, quantity = new.quantity, section = new.section
     where shopping_item_id = new.id;
  end if;
  return new;
end $$;

drop trigger if exists shopping_items_track_purchase on public.shopping_items;
create trigger shopping_items_track_purchase after insert or update on public.shopping_items
  for each row execute function public.track_purchase();

-- Lo que ya está marcado como comprado ahora mismo cuenta como compra anterior
insert into public.purchase_history (family_id, shopping_item_id, name, quantity, section, bought_at)
select family_id, id, name, quantity, section, updated_at from public.shopping_items where checked
on conflict (shopping_item_id) do nothing;

-- Para que los cambios lleguen en directo a los demás miembros
do $$ begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'week_pantry') then
    alter publication supabase_realtime add table public.week_pantry;
  end if;
exception when undefined_object then null; -- proyecto sin publicación realtime
end $$;
