-- ============================================================================
-- JUSTICE RIVALS 3D / KESTREL PROTOCOL — SUPABASE POSTGRESQL SCHEMA
-- Pega y ejecuta este script completo en: Supabase -> SQL Editor -> Run
-- Incluye: Cuentas/Perfiles, Clanes, Banco del Clan, Armas/Cosméticos,
--          Mapas del Editor 3D, Historial de Partidas, Salas en Vivo, RLS y RPCs.
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. CLANES (se crea primero porque profiles referencia active_clan_id)
-- ----------------------------------------------------------------------------
create table if not exists public.clans (
  id text primary key default ('clan_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
  name text not null check (char_length(trim(name)) between 2 and 32),
  tag text not null unique check (tag ~ '^[A-Z0-9]{2,4}$'),
  color text not null default '#38BDF8' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  faction text not null default 'any' check (faction in ('any', 'ct', 't')),
  owner_id uuid references auth.users(id) on delete set null,
  members_count integer not null default 0 check (members_count >= 0),
  bank_cash bigint not null default 5000 check (bank_cash >= 0),
  wins integer not null default 0 check (wins >= 0),
  is_official boolean not null default false,
  created_at timestamptz not null default now()
);

-- Semilla de los 4 clanes oficiales del juego
insert into public.clans (id, name, tag, color, faction, members_count, bank_cash, wins, is_official)
values
  ('clan_swat', 'Fuerza SWAT Alfa', 'SWAT', '#38BDF8', 'ct', 14, 185000, 42, true),
  ('clan_sind', 'Sindicato Dorado', 'SIND', '#F43F5E', 't', 16, 240000, 49, true),
  ('clan_apex', 'Lobos de Ciudad', 'APEX', '#F59E0B', 'any', 11, 132000, 31, true),
  ('clan_vortex', 'Escuadrón Aéreo', 'AERO', '#22D3EE', 'ct', 9, 98000, 24, true)
on conflict (id) do nothing;

-- ----------------------------------------------------------------------------
-- 2. CUENTAS DE JUGADOR (PERFILES, ECONOMÍA, STATS, ARMAS Y COSMÉTICOS)
-- ----------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique check (username ~ '^[A-Za-z0-9_.-]{3,20}$'),
  display_name text not null default 'Operador' check (char_length(trim(display_name)) between 1 and 24),
  cash bigint not null default 2500 check (cash >= 0),
  xp bigint not null default 0 check (xp >= 0),
  level integer not null default 1 check (level >= 1),
  best_score integer not null default 0 check (best_score >= 0),
  kills integer not null default 0 check (kills >= 0),
  deaths integer not null default 0 check (deaths >= 0),
  headshots integer not null default 0 check (headshots >= 0),
  heists_completed integer not null default 0 check (heists_completed >= 0),
  matches_played integer not null default 0 check (matches_played >= 0),
  wins integer not null default 0 check (wins >= 0),
  owned_weapons text[] not null default array['rifle', 'usp', 'combat_knife']::text[],
  loadout jsonb not null default '{"primary":"rifle","secondary":"usp","melee":"combat_knife"}'::jsonb,
  cosmetics jsonb not null default '{"helmet":"tactical","suit":"cobalt","killEffect":"default"}'::jsonb,
  active_clan_id text references public.clans(id) on delete set null,
  clan_role text not null default 'member' check (clan_role in ('leader', 'officer', 'member')),
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_profiles_best_score on public.profiles (best_score desc);
create index if not exists idx_profiles_kills on public.profiles (kills desc);
create index if not exists idx_profiles_clan on public.profiles (active_clan_id);

-- Crear perfil automáticamente al registrarse un usuario en Supabase Auth
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  raw_name text;
  safe_user text;
begin
  raw_name := coalesce(
    new.raw_user_meta_data ->> 'username',
    split_part(coalesce(new.email, 'player'), '@', 1)
  );
  safe_user := regexp_replace(raw_name, '[^A-Za-z0-9_.-]', '', 'g');
  if char_length(safe_user) < 3 then
    safe_user := 'Op_' || substr(replace(new.id::text, '-', ''), 1, 8);
  else
    safe_user := substr(safe_user, 1, 14) || '_' || substr(replace(new.id::text, '-', ''), 1, 4);
  end if;

  insert into public.profiles (id, username, display_name)
  values (
    new.id,
    safe_user,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''), substr(safe_user, 1, 20))
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Actualizar updated_at automáticamente
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. MIEMBROS Y REGISTRO DE BANCO DEL CLAN
-- ----------------------------------------------------------------------------
create table if not exists public.clan_members (
  clan_id text not null references public.clans(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'member' check (role in ('leader', 'officer', 'member')),
  contributed_cash bigint not null default 0 check (contributed_cash >= 0),
  joined_at timestamptz not null default now(),
  primary key (clan_id, user_id),
  unique (user_id)
);

create table if not exists public.clan_bank_logs (
  id bigint generated always as identity primary key,
  clan_id text not null references public.clans(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  amount bigint not null,
  reason text not null default 'Atraco completado',
  created_at timestamptz not null default now()
);

create index if not exists idx_clan_bank_logs_clan on public.clan_bank_logs (clan_id, created_at desc);

-- ----------------------------------------------------------------------------
-- 4. MAPAS PERSONALIZADOS DEL EDITOR 3D
-- ----------------------------------------------------------------------------
create table if not exists public.custom_maps (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 48),
  theme text not null default 'dust' check (theme in ('dust', 'cyber')),
  floor_material text,
  arena_bounds integer not null default 250 check (arena_bounds between 32 and 320),
  objects jsonb not null default '[]'::jsonb,
  is_public boolean not null default true,
  plays_count integer not null default 0 check (plays_count >= 0),
  likes_count integer not null default 0 check (likes_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_custom_maps_public on public.custom_maps (is_public, plays_count desc);
create index if not exists idx_custom_maps_author on public.custom_maps (author_id);

drop trigger if exists trg_custom_maps_updated_at on public.custom_maps;
create trigger trg_custom_maps_updated_at
  before update on public.custom_maps
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. SALAS EN VIVO (RENDER SERVER) E HISTORIAL DE PARTIDAS
-- ----------------------------------------------------------------------------
create table if not exists public.game_rooms (
  id text primary key,
  name text not null,
  mode text not null check (mode in ('ciudad', 'atraco', 'botin')),
  map_id text not null check (map_id in ('justice_city', 'dust_citadel', 'cyber_nexus', 'custom')),
  max_players integer not null default 16 check (max_players in (8, 12, 16)),
  active_players integer not null default 0 check (active_players >= 0),
  status text not null default 'open' check (status in ('open', 'in_progress', 'closed')),
  region text not null default 'render',
  updated_at timestamptz not null default now()
);

create table if not exists public.match_history (
  id uuid primary key default gen_random_uuid(),
  room_id text not null,
  mode text not null check (mode in ('ciudad', 'atraco', 'botin')),
  map_id text not null,
  ct_score integer not null default 0,
  t_score integer not null default 0,
  winner_team text check (winner_team in ('ct', 't', 'draw')),
  duration_sec integer not null default 0,
  ended_at timestamptz not null default now()
);

create table if not exists public.match_players (
  match_id uuid not null references public.match_history(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  player_name text not null,
  team text not null check (team in ('ct', 't', 'ffa')),
  clan_tag text,
  kills integer not null default 0,
  deaths integer not null default 0,
  headshots integer not null default 0,
  score integer not null default 0,
  heist_cash bigint not null default 0,
  primary key (match_id, player_name)
);

-- ----------------------------------------------------------------------------
-- 6. ROW LEVEL SECURITY (RLS)
-- ----------------------------------------------------------------------------
alter table public.clans enable row level security;
alter table public.profiles enable row level security;
alter table public.clan_members enable row level security;
alter table public.clan_bank_logs enable row level security;
alter table public.custom_maps enable row level security;
alter table public.game_rooms enable row level security;
alter table public.match_history enable row level security;
alter table public.match_players enable row level security;

-- Clanes: lectura pública; creación y cambios controlados por RPC
create policy "clans_public_read" on public.clans
  for select using (true);

create policy "clan_members_public_read" on public.clan_members
  for select using (true);

create policy "clan_bank_logs_public_read" on public.clan_bank_logs
  for select using (true);

-- Perfiles: cualquiera autenticado o invitado puede leer ranking; cada usuario solo edita su loadout/cosméticos/nombre
create policy "profiles_public_read" on public.profiles
  for select using (true);

create policy "profiles_self_update" on public.profiles
  for update to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- Mapas del editor 3D: públicos visibles por todos, propios editables por el autor
create policy "custom_maps_read" on public.custom_maps
  for select using (is_public = true or auth.uid() = author_id);

create policy "custom_maps_insert_own" on public.custom_maps
  for insert to authenticated
  with check (auth.uid() = author_id);

create policy "custom_maps_update_own" on public.custom_maps
  for update to authenticated
  using (auth.uid() = author_id)
  with check (auth.uid() = author_id);

create policy "custom_maps_delete_own" on public.custom_maps
  for delete to authenticated
  using (auth.uid() = author_id);

-- Salas en vivo e historial: lectura pública, escritura exclusiva del servidor Render (service_role)
create policy "game_rooms_public_read" on public.game_rooms
  for select using (true);

create policy "match_history_public_read" on public.match_history
  for select using (true);

create policy "match_players_public_read" on public.match_players
  for select using (true);

-- ----------------------------------------------------------------------------
-- 7. FUNCIONES RPC ATÓMICAS (CLANES, TIENDA Y PARTIDAS)
-- ----------------------------------------------------------------------------

-- Crear un clan nuevo y asignar al creador como líder
create or replace function public.create_clan(
  p_name text,
  p_tag text,
  p_color text default '#38BDF8',
  p_faction text default 'any'
)
returns public.clans
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  clean_tag text;
  clean_name text;
  v_clan public.clans;
begin
  if uid is null then
    raise exception 'Debes iniciar sesión para crear un clan';
  end if;

  clean_tag := upper(regexp_replace(coalesce(p_tag, ''), '[^A-Za-z0-9]', '', 'g'));
  clean_tag := substr(clean_tag, 1, 4);
  if char_length(clean_tag) < 2 then
    raise exception 'La etiqueta del clan debe tener 2 a 4 caracteres';
  end if;

  clean_name := substr(trim(coalesce(p_name, '')), 1, 32);
  if char_length(clean_name) < 2 then
    raise exception 'El nombre del clan es muy corto';
  end if;

  -- Salir del clan anterior si pertenecía a uno
  perform public.leave_clan();

  insert into public.clans (name, tag, color, faction, owner_id, members_count, bank_cash)
  values (
    clean_name,
    clean_tag,
    case when p_color ~ '^#[0-9A-Fa-f]{6}$' then p_color else '#38BDF8' end,
    case when p_faction in ('any', 'ct', 't') then p_faction else 'any' end,
    uid,
    1,
    5000
  )
  returning * into v_clan;

  insert into public.clan_members (clan_id, user_id, role)
  values (v_clan.id, uid, 'leader')
  on conflict (user_id) do update set clan_id = excluded.clan_id, role = 'leader', joined_at = now();

  update public.profiles
  set active_clan_id = v_clan.id, clan_role = 'leader'
  where id = uid;

  return v_clan;
end;
$$;

-- Unirse a un clan existente
create or replace function public.join_clan(p_clan_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Debes iniciar sesión para unirte a un clan';
  end if;
  if not exists (select 1 from public.clans where id = p_clan_id) then
    raise exception 'Clan no encontrado';
  end if;

  perform public.leave_clan();

  insert into public.clan_members (clan_id, user_id, role)
  values (p_clan_id, uid, 'member')
  on conflict (user_id) do update set clan_id = excluded.clan_id, role = 'member', joined_at = now();

  update public.clans
  set members_count = members_count + 1
  where id = p_clan_id;

  update public.profiles
  set active_clan_id = p_clan_id, clan_role = 'member'
  where id = uid;
end;
$$;

-- Salir del clan actual
create or replace function public.leave_clan()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  prev_clan text;
begin
  if uid is null then
    return;
  end if;

  delete from public.clan_members
  where user_id = uid
  returning clan_id into prev_clan;

  if prev_clan is not null then
    update public.clans
    set members_count = greatest(0, members_count - 1)
    where id = prev_clan;
  end if;

  update public.profiles
  set active_clan_id = null, clan_role = 'member'
  where id = uid;
end;
$$;

-- Depositar dinero de atracos al banco del clan
create or replace function public.deposit_clan_cash(
  p_clan_id text,
  p_amount bigint,
  p_reason text default 'Botín de atraco',
  p_user_id uuid default null
)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := coalesce(auth.uid(), p_user_id);
  new_balance bigint;
begin
  if p_amount is null or p_amount <= 0 or p_amount > 100000 then
    raise exception 'Monto inválido';
  end if;

  update public.clans
  set bank_cash = bank_cash + p_amount
  where id = p_clan_id
  returning bank_cash into new_balance;

  if new_balance is null then
    raise exception 'Clan no encontrado';
  end if;

  if uid is not null then
    update public.clan_members
    set contributed_cash = contributed_cash + p_amount
    where clan_id = p_clan_id and user_id = uid;
  end if;

  insert into public.clan_bank_logs (clan_id, user_id, amount, reason)
  values (p_clan_id, uid, p_amount, substr(coalesce(p_reason, 'Botín'), 1, 64));

  return new_balance;
end;
$$;

-- Comprar arma con el dinero de la cuenta
create or replace function public.purchase_weapon(
  p_weapon_id text,
  p_price bigint
)
returns public.profiles
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  v_prof public.profiles;
begin
  if uid is null then
    raise exception 'Debes iniciar sesión';
  end if;
  if p_price < 0 then
    raise exception 'Precio inválido';
  end if;

  select * into v_prof from public.profiles where id = uid for update;
  if not found then
    raise exception 'Perfil no encontrado';
  end if;

  if p_weapon_id = any(v_prof.owned_weapons) then
    return v_prof;
  end if;

  if v_prof.cash < p_price then
    raise exception 'Dinero insuficiente';
  end if;

  update public.profiles
  set cash = cash - p_price,
      owned_weapons = array_append(owned_weapons, p_weapon_id)
  where id = uid
  returning * into v_prof;

  return v_prof;
end;
$$;

-- Registrar estadísticas de partida (llamado por el servidor Render con service_role)
create or replace function public.record_player_match(
  p_user_id uuid,
  p_kills integer,
  p_deaths integer,
  p_headshots integer,
  p_score integer,
  p_cash_earned bigint,
  p_won boolean,
  p_heists integer default 0
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  new_xp bigint;
  new_lvl integer;
begin
  update public.profiles
  set kills = kills + greatest(0, p_kills),
      deaths = deaths + greatest(0, p_deaths),
      headshots = headshots + greatest(0, p_headshots),
      heists_completed = heists_completed + greatest(0, p_heists),
      matches_played = matches_played + 1,
      wins = wins + case when p_won then 1 else 0 end,
      best_score = greatest(best_score, greatest(0, p_score)),
      cash = cash + greatest(0, p_cash_earned),
      xp = xp + greatest(25, p_score / 2),
      last_seen_at = now()
  where id = p_user_id
  returning xp into new_xp;

  if new_xp is not null then
    new_lvl := greatest(1, floor(sqrt(new_xp::numeric / 250.0))::integer + 1);
    update public.profiles set level = new_lvl where id = p_user_id;
  end if;
end;
$$;

-- Permisos de ejecución para funciones públicas de cliente y de servidor
revoke all on function public.record_player_match(uuid, integer, integer, integer, integer, bigint, boolean, integer) from public, anon, authenticated;
grant execute on function public.record_player_match(uuid, integer, integer, integer, integer, bigint, boolean, integer) to service_role;

grant execute on function public.create_clan(text, text, text, text) to authenticated;
grant execute on function public.join_clan(text) to authenticated;
grant execute on function public.leave_clan() to authenticated;
grant execute on function public.deposit_clan_cash(text, bigint, text, uuid) to authenticated, service_role;
grant execute on function public.purchase_weapon(text, bigint) to authenticated;
