-- ============================================================================
-- JUSTICE RIVALS · SKINS COMPLETAS
-- ----------------------------------------------------------------------------
-- Pega TODO este archivo en Supabase → SQL Editor → Run.
-- Es idempotente: puedes ejecutarlo las veces que quieras.
--
-- Qué hace:
--   1. Reemplaza el trigger que "limpiaba" los cosméticos.
--      La versión vieja borraba vest, pants, gloves, outfit, hair y glasses,
--      por eso la skin volvía a los valores por defecto al recargar.
--   2. Rellena las skins que ya existen con los campos nuevos.
--   3. Deja un SELECT final para comprobar el resultado.
--
-- Campos que se guardan en profiles.cosmetics:
--   helmet, suit, killEffect, shirt, shirtColor,
--   vest, pants, pantsColor, gloves, glovesColor,
--   outfit, hair, hairColor, glasses
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Normalizador
-- ----------------------------------------------------------------------------
create or replace function public.normalize_cosmetics()
returns trigger
language plpgsql
as $$
declare
  c      jsonb;
  color  text;
  pcolor text;
  gcolor text;
  hcolor text;
begin
  c := case when jsonb_typeof(new.cosmetics) = 'object' then new.cosmetics else '{}'::jsonb end;

  -- Colores: hex de 6 dígitos o el valor por defecto
  color := coalesce(c ->> 'shirtColor', '#38BDF8');
  if color !~ '^#[0-9A-Fa-f]{6}$' then color := '#38BDF8'; end if;

  pcolor := coalesce(c ->> 'pantsColor', '#243447');
  if pcolor !~ '^#[0-9A-Fa-f]{6}$' then pcolor := '#243447'; end if;

  gcolor := coalesce(c ->> 'glovesColor', '#1F2937');
  if gcolor !~ '^#[0-9A-Fa-f]{6}$' then gcolor := '#1F2937'; end if;

  hcolor := coalesce(c ->> 'hairColor', '#2B2118');
  if hcolor !~ '^#[0-9A-Fa-f]{6}$' then hcolor := '#2B2118'; end if;

  new.cosmetics := jsonb_build_object(
    'helmet',      coalesce(nullif(c ->> 'helmet', ''), 'tactical'),
    'suit',        coalesce(nullif(c ->> 'suit', ''), 'cobalt'),
    'killEffect',  coalesce(nullif(c ->> 'killEffect', ''), 'default'),
    'shirt',       coalesce(nullif(c ->> 'shirt', ''), 'plain'),
    'shirtColor',  upper(color),
    'vest',        coalesce((c ->> 'vest')::boolean, true),
    'pants',       coalesce(nullif(c ->> 'pants', ''), 'tactical'),
    'pantsColor',  upper(pcolor),
    'gloves',      coalesce(nullif(c ->> 'gloves', ''), 'tactical'),
    'glovesColor', upper(gcolor),
    'outfit',      coalesce(nullif(c ->> 'outfit', ''), 'tactical'),
    'hair',        coalesce(nullif(c ->> 'hair', ''), 'none'),
    'hairColor',   upper(hcolor),
    'glasses',     coalesce(nullif(c ->> 'glasses', ''), 'goggles'),
    'face',        coalesce(nullif(c ->> 'face', ''), 'classic')
  );

  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- 2. Trigger (se recrea para tomar la función nueva)
-- ----------------------------------------------------------------------------
drop trigger if exists trg_profiles_cosmetics on public.profiles;

create trigger trg_profiles_cosmetics
  before insert or update of cosmetics on public.profiles
  for each row execute function public.normalize_cosmetics();

-- ----------------------------------------------------------------------------
-- 3. Rellena las skins existentes
-- ----------------------------------------------------------------------------
update public.profiles
set cosmetics = jsonb_build_object(
  'helmet',      coalesce(nullif(cosmetics ->> 'helmet', ''), 'tactical'),
  'suit',        coalesce(nullif(cosmetics ->> 'suit', ''), 'cobalt'),
  'killEffect',  coalesce(nullif(cosmetics ->> 'killEffect', ''), 'default'),
  'shirt',       coalesce(nullif(cosmetics ->> 'shirt', ''), 'plain'),
  'shirtColor',  coalesce(nullif(cosmetics ->> 'shirtColor', ''), '#38BDF8'),
  'vest',        coalesce((cosmetics ->> 'vest')::boolean, true),
  'pants',       coalesce(nullif(cosmetics ->> 'pants', ''), 'tactical'),
  'pantsColor',  coalesce(nullif(cosmetics ->> 'pantsColor', ''), '#243447'),
  'gloves',      coalesce(nullif(cosmetics ->> 'gloves', ''), 'tactical'),
  'glovesColor', coalesce(nullif(cosmetics ->> 'glovesColor', ''), '#1F2937'),
  'outfit',      coalesce(nullif(cosmetics ->> 'outfit', ''), 'tactical'),
  'hair',        coalesce(nullif(cosmetics ->> 'hair', ''), 'none'),
  'hairColor',   coalesce(nullif(cosmetics ->> 'hairColor', ''), '#2B2118'),
  'glasses',     coalesce(nullif(cosmetics ->> 'glasses', ''), 'goggles'),
  'face',        coalesce(nullif(cosmetics ->> 'face', ''), 'classic')
)
where cosmetics is not null;

-- ----------------------------------------------------------------------------
-- 4. Comprobación: todas las skins deben traer los 14 campos
-- ----------------------------------------------------------------------------
select
  username,
  cosmetics,
  jsonb_array_length(jsonb_path_query_array(cosmetics, '$.*')) as campos_guardados
from public.profiles
order by username;
