-- ============================================================================
-- JUSTICE RIVALS · SKINS POR BANDO
-- ----------------------------------------------------------------------------
-- Pega TODO este archivo en Supabase → SQL Editor → Run.
-- Es idempotente: puedes ejecutarlo las veces que quieras.
--
-- Formato guardado en profiles.cosmetics:
--
--   {
--     "ct": { helmet, suit, killEffect, shirt, shirtColor, vest, pants,
--             pantsColor, gloves, glovesColor, outfit, hair, hairColor,
--             glasses, face },
--     "t":  { ...los mismos campos... }
--   }
--
-- Los perfiles viejos (skin plana) se siguen leyendo y se convierten solos
-- la próxima vez que el jugador guarde.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Normalizador de UNA skin
-- ----------------------------------------------------------------------------
create or replace function public.normalize_skin(c jsonb)
returns jsonb
language plpgsql
immutable
as $$
declare
  src    jsonb;
  color  text;
  pcolor text;
  gcolor text;
  hcolor text;
begin
  src := case when jsonb_typeof(c) = 'object' then c else '{}'::jsonb end;

  color := coalesce(src ->> 'shirtColor', '#38BDF8');
  if color !~ '^#[0-9A-Fa-f]{6}$' then color := '#38BDF8'; end if;

  pcolor := coalesce(src ->> 'pantsColor', '#243447');
  if pcolor !~ '^#[0-9A-Fa-f]{6}$' then pcolor := '#243447'; end if;

  gcolor := coalesce(src ->> 'glovesColor', '#1F2937');
  if gcolor !~ '^#[0-9A-Fa-f]{6}$' then gcolor := '#1F2937'; end if;

  hcolor := coalesce(src ->> 'hairColor', '#2B2118');
  if hcolor !~ '^#[0-9A-Fa-f]{6}$' then hcolor := '#2B2118'; end if;

  return jsonb_build_object(
    'helmet',      coalesce(nullif(src ->> 'helmet', ''), 'tactical'),
    'suit',        coalesce(nullif(src ->> 'suit', ''), 'cobalt'),
    'killEffect',  coalesce(nullif(src ->> 'killEffect', ''), 'default'),
    'shirt',       coalesce(nullif(src ->> 'shirt', ''), 'plain'),
    'shirtColor',  upper(color),
    'vest',        coalesce((src ->> 'vest')::boolean, true),
    'pants',       coalesce(nullif(src ->> 'pants', ''), 'tactical'),
    'pantsColor',  upper(pcolor),
    'gloves',      coalesce(nullif(src ->> 'gloves', ''), 'tactical'),
    'glovesColor', upper(gcolor),
    'outfit',      coalesce(nullif(src ->> 'outfit', ''), 'tactical'),
    'hair',        coalesce(nullif(src ->> 'hair', ''), 'none'),
    'hairColor',   upper(hcolor),
    'glasses',     coalesce(nullif(src ->> 'glasses', ''), 'goggles'),
    'face',        coalesce(nullif(src ->> 'face', ''), 'classic'),
    'mask',        coalesce(nullif(src ->> 'mask', ''), 'none'),
    'beard',       coalesce(nullif(src ->> 'beard', ''), 'none')
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 2. Trigger: admite {ct,t} y el formato plano antiguo
-- ----------------------------------------------------------------------------
create or replace function public.normalize_cosmetics()
returns trigger
language plpgsql
as $$
declare
  c jsonb;
begin
  c := case when jsonb_typeof(new.cosmetics) = 'object' then new.cosmetics else '{}'::jsonb end;

  if c ? 'ct' or c ? 't' then
    new.cosmetics := jsonb_build_object(
      'ct', public.normalize_skin(coalesce(c -> 'ct', '{}'::jsonb)),
      't',  public.normalize_skin(coalesce(c -> 't',  '{}'::jsonb))
    );
  else
    new.cosmetics := public.normalize_skin(c);
  end if;

  return new;
end;
$$;

drop trigger if exists trg_profiles_cosmetics on public.profiles;

create trigger trg_profiles_cosmetics
  before insert or update of cosmetics on public.profiles
  for each row execute function public.normalize_cosmetics();

-- ----------------------------------------------------------------------------
-- 3. Pasa las skins planas existentes a formato {ct,t}
-- ----------------------------------------------------------------------------
update public.profiles
set cosmetics = jsonb_build_object(
  'ct', public.normalize_skin(cosmetics),
  't',  public.normalize_skin(cosmetics)
)
where cosmetics is not null
  and not (cosmetics ? 'ct' or cosmetics ? 't');

-- ----------------------------------------------------------------------------
-- 4. Comprobación: cada skin debe traer los 15 campos
-- ----------------------------------------------------------------------------
select
  username,
  jsonb_array_length(jsonb_path_query_array(cosmetics -> 'ct', '$.*')) as campos_ct,
  jsonb_array_length(jsonb_path_query_array(cosmetics -> 't',  '$.*')) as campos_t,
  cosmetics -> 'ct' ->> 'shirt'   as camiseta_policia,
  cosmetics -> 't'  ->> 'shirt'   as camiseta_malandro,
  cosmetics -> 'ct' ->> 'helmet'  as gorro_policia,
  cosmetics -> 't'  ->> 'helmet'  as gorro_malandro
from public.profiles
order by username;
