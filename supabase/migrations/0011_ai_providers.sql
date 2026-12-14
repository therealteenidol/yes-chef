-- =====================================================================
-- Varios proveedores de IA por familia (Claude, Gemini, ChatGPT).
--
-- public.family_ai_keys: una API key cifrada por familia y proveedor.
--   Como family_secrets, sin acceso desde el navegador: solo la Edge
--   Function "ai" (service_role) la lee y la escribe.
-- families.ai_provider: la IA que usa la familia ('anthropic', 'google', 'openai').
-- families.ai_key_hints: pista de cada key guardada para mostrarla
--   ({"anthropic": "sk-ant-api…abcd", "google": "AIzaSy…wxyz"}).
--
-- Copia la key de Claude que ya tuviera cada familia. family_secrets se
-- deja como estaba (ya no se usa) por si hubiera que volver atrás.
--
-- Se puede ejecutar varias veces sin romper nada.
-- =====================================================================

alter table public.families add column if not exists ai_provider text not null default 'anthropic';
alter table public.families add column if not exists ai_key_hints jsonb not null default '{}'::jsonb;

alter table public.families drop constraint if exists families_ai_provider_check;
alter table public.families add constraint families_ai_provider_check
  check (ai_provider in ('anthropic', 'google', 'openai'));

create table if not exists public.family_ai_keys (
  family_id   uuid not null references public.families on delete cascade,
  provider    text not null check (provider in ('anthropic', 'google', 'openai')),
  api_key_enc text not null,
  updated_at  timestamptz not null default now(),
  primary key (family_id, provider)
);

alter table public.family_ai_keys enable row level security;
revoke all on public.family_ai_keys from anon, authenticated;
grant all on public.family_ai_keys to service_role;

-- La key de Claude de antes pasa a la tabla nueva
insert into public.family_ai_keys (family_id, provider, api_key_enc, updated_at)
select family_id, 'anthropic', api_key_enc, updated_at from public.family_secrets
on conflict (family_id, provider) do nothing;

update public.families
   set ai_key_hints = ai_key_hints || jsonb_build_object('anthropic', api_key_hint)
 where api_key_hint is not null and not (ai_key_hints ? 'anthropic');

-- Ajustes de la familia con la IA elegida. El modelo puede ser uno de la
-- lista de la app o uno escrito a mano; la función "ai" comprueba que es
-- de ese proveedor y si no usa el recomendado.
create or replace function public.update_family(
  p_name text, p_ai_provider text, p_ai_model text, p_servings int, p_meals text[]
)
returns void language plpgsql security definer set search_path = public as $$
declare fid uuid := public.assert_admin();
begin
  if p_ai_provider not in ('anthropic', 'google', 'openai') then raise exception 'IA no válida'; end if;
  if p_ai_model is null or p_ai_model !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{1,80}$' then raise exception 'Modelo no válido'; end if;
  if p_meals is null or cardinality(p_meals) = 0 or not (p_meals <@ array['desayuno','comida','cena']) then
    raise exception 'Elige al menos una comida del día';
  end if;
  update public.families
     set name = coalesce(nullif(trim(p_name), ''), name),
         ai_provider = p_ai_provider,
         ai_model = p_ai_model,
         servings = greatest(0, least(20, coalesce(p_servings, 0))),
         meals = p_meals
   where id = fid;
end $$;

revoke all on function public.update_family(text, text, text, int, text[]) from public, anon;
grant execute on function public.update_family(text, text, text, int, text[]) to authenticated;

notify pgrst, 'reload schema';
