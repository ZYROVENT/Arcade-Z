-- ============================================================================
-- JUSTICE RIVALS 3D — MIGRACIÓN v3: SKINS + INVITACIONES DE CLAN
-- Ejecutar en Supabase -> SQL Editor -> Run (después de justice-rivals.sql)
-- Idempotente: se puede re-ejecutar.
--
-- Qué añade:
--   1. Autocompleta/valida profiles.cosmetics (helmet, suit, killEffect,
--      shirt y shirtColor) para que la skin que elige el jugador sobreviva
--      al login y el servidor la reparta al resto de la sala.
--   2. clan_invites: ya no te unes a un clan viendo la lista; un miembro te
--      invita dentro de una partida y tú aceptas o rechazas.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. COSMÉTICOS: forma estable en la base de datos
-- ----------------------------------------------------------------------------
create or replace function public.normalize_cosmetics()
returns trigger
language plpgsql
as $$
declare
    c jsonb; color text; pcolor text; gcolor text; hcolor text;
begin
  c := case when jsonb_typeof(new.cosmetics) = 'object' then new.cosmetics else '{}'::jsonb end;
  color := coalesce(c ->> 'shirtColor', '#38BDF8');
  if color !~ '^#[0-9A-Fa-f]{6}$' then
    color := '#38BDF8';
  end if;
  pcolor := coalesce(c ->> 'pantsColor', '#243447');
  if pcolor !~ '^#[0-9A-Fa-f]{6}$' then
    pcolor := '#243447';
  end if;
  gcolor := coalesce(c ->> 'glovesColor', '#1F2937');
  if gcolor !~ '^#[0-9A-Fa-f]{6}$' then
    gcolor := '#1F2937';
  end if;
  hcolor := coalesce(c ->> 'hairColor', '#2B2118');
  if hcolor !~ '^#[0-9A-Fa-f]{6}$' then
    hcolor := '#2B2118';
  end if;

  new.cosmetics := jsonb_build_object(
    'helmet', coalesce(nullif(c ->> 'helmet', ''), 'tactical'),
    'suit', coalesce(nullif(c ->> 'suit', ''), 'cobalt'),
    'killEffect', coalesce(nullif(c ->> 'killEffect', ''), 'default'),
    'shirt', coalesce(nullif(c ->> 'shirt', ''), 'plain'),
    'shirtColor', upper(color),
    'vest', coalesce((c ->> 'vest')::boolean, true),
    'pants', coalesce(nullif(c ->> 'pants', ''), 'tactical'),
    'pantsColor', upper(pcolor),
    'gloves', coalesce(nullif(c ->> 'gloves', ''), 'tactical'),
    'glovesColor', upper(gcolor),
    'outfit', coalesce(nullif(c ->> 'outfit', ''), 'tactical'),
    'hair', coalesce(nullif(c ->> 'hair', ''), 'none'),
    'hairColor', upper(hcolor),
    'glasses', coalesce(nullif(c ->> 'glasses', ''), 'goggles'),
    'face', coalesce(nullif(c ->> 'face', ''), 'classic')
  );
  return new;
end;
$$;

drop trigger if exists trg_profiles_cosmetics on public.profiles;
create trigger trg_profiles_cosmetics
  before insert or update of cosmetics on public.profiles
  for each row execute function public.normalize_cosmetics();

-- Rellena las skins ya existentes (no rompe las que ya tengan forma válida)
update public.profiles
set cosmetics = (
  select jsonb_build_object(
    'helmet', coalesce(nullif(cosmetics ->> 'helmet', ''), 'tactical'),
    'suit', coalesce(nullif(cosmetics ->> 'suit', ''), 'cobalt'),
    'killEffect', coalesce(nullif(cosmetics ->> 'killEffect', ''), 'default'),
    'shirt', coalesce(nullif(cosmetics ->> 'shirt', ''), 'plain'),
    'shirtColor', coalesce(nullif(cosmetics ->> 'shirtColor', ''), '#38BDF8'),
    'vest', coalesce((cosmetics ->> 'vest')::boolean, true),
    'pants', coalesce(nullif(cosmetics ->> 'pants', ''), 'tactical'),
    'pantsColor', coalesce(nullif(cosmetics ->> 'pantsColor', ''), '#243447'),
    'gloves', coalesce(nullif(cosmetics ->> 'gloves', ''), 'tactical'),
    'glovesColor', coalesce(nullif(cosmetics ->> 'glovesColor', ''), '#1F2937'),
    'outfit', coalesce(nullif(cosmetics ->> 'outfit', ''), 'tactical'),
    'hair', coalesce(nullif(cosmetics ->> 'hair', ''), 'none'),
    'hairColor', coalesce(nullif(cosmetics ->> 'hairColor', ''), '#2B2118'),
    'glasses', coalesce(nullif(cosmetics ->> 'glasses', ''), 'goggles'),
    'face', coalesce(nullif(cosmetics ->> 'face', ''), 'classic')
  )
)
where cosmetics is not null;

-- ----------------------------------------------------------------------------
-- 2. INVITACIONES DE CLAN
-- ----------------------------------------------------------------------------
create table if not exists public.clan_invites (
  id uuid primary key default gen_random_uuid(),
  clan_id text not null references public.clans(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  invited_by uuid references public.profiles(id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'expired')),
  match_ref text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create unique index if not exists uq_clan_invites_pending
  on public.clan_invites (clan_id, user_id) where status = 'pending';
create index if not exists idx_clan_invites_user
  on public.clan_invites (user_id, status, created_at desc);

alter table public.clan_invites enable row level security;

drop policy if exists "clan_invites_own_read" on public.clan_invites;
create policy "clan_invites_own_read" on public.clan_invites
  for select to authenticated
  using (user_id = auth.uid());

revoke all on public.clan_invites from anon, authenticated;
grant select on public.clan_invites to authenticated;

-- El servidor (service_role) crea la invitación cuando un miembro invita a
-- otro jugador dentro de la partida.
create or replace function public.create_clan_invite(
  p_clan_id text,
  p_user_id uuid,
  p_invited_by uuid,
  p_match_ref text default null
)
returns public.clan_invites
language plpgsql
security definer
set search_path = public
as $$
declare
  v_invite public.clan_invites;
begin
  if not exists (select 1 from public.clans where id = p_clan_id) then
    raise exception 'Clan no encontrado';
  end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then
    raise exception 'Jugador no encontrado';
  end if;
  if exists (
    select 1 from public.clan_members where user_id = p_user_id and clan_id = p_clan_id
  ) then
    raise exception 'Ese jugador ya está en el clan';
  end if;

  insert into public.clan_invites (clan_id, user_id, invited_by, match_ref)
  values (p_clan_id, p_user_id, p_invited_by, substr(coalesce(p_match_ref, 'partida'), 1, 64))
  on conflict (clan_id, user_id) where status = 'pending'
  do update set invited_by = excluded.invited_by, created_at = now(), match_ref = excluded.match_ref
  returning * into v_invite;

  return v_invite;
end;
$$;

-- Aceptar: entra al clan y marca la invitación como aceptada
create or replace function public.accept_clan_invite(p_invite_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  v_invite public.clan_invites;
begin
  if uid is null then
    raise exception 'Debes iniciar sesión';
  end if;

  select * into v_invite
  from public.clan_invites
  where id = p_invite_id and user_id = uid and status = 'pending';

  if not found then
    raise exception 'Invitación no válida o ya resuelta';
  end if;

  perform public.join_clan(v_invite.clan_id);

  update public.clan_invites
  set status = 'accepted', resolved_at = now()
  where id = p_invite_id;

  -- El resto de invitaciones pendientes del jugador quedan canceladas
  update public.clan_invites
  set status = 'expired', resolved_at = now()
  where user_id = uid and status = 'pending' and id <> p_invite_id;
end;
$$;

create or replace function public.decline_clan_invite(p_invite_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Debes iniciar sesión';
  end if;

  update public.clan_invites
  set status = 'declined', resolved_at = now()
  where id = p_invite_id and user_id = uid and status = 'pending';

  if not found then
    raise exception 'Invitación no válida o ya resuelta';
  end if;
end;
$$;

revoke all on function public.create_clan_invite(text, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.create_clan_invite(text, uuid, uuid, text) to service_role;

revoke all on function public.accept_clan_invite(uuid) from public, anon, authenticated;
grant execute on function public.accept_clan_invite(uuid) to authenticated, service_role;

revoke all on function public.decline_clan_invite(uuid) from public, anon, authenticated;
grant execute on function public.decline_clan_invite(uuid) to authenticated, service_role;
