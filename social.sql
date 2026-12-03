-- ============================================================================
-- JUSTICE RIVALS · SOCIAL (amigos + chats)
-- ----------------------------------------------------------------------------
-- Pega TODO este archivo en Supabase → SQL Editor → Run.
-- Es idempotente.
--
-- Crea:
--   friendships    → solicitudes y amistades
--   chat_messages  → mensajes del chat global y del chat de clan
--
-- El acceso lo hace siempre el backend con service_role, por eso RLS queda
-- activo sin políticas públicas (nadie escribe directo desde el navegador).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. AMIGOS
-- ----------------------------------------------------------------------------
create table if not exists public.friendships (
  id uuid primary key default gen_random_uuid(),
  requester uuid not null references auth.users(id) on delete cascade,
  addressee uuid not null references auth.users(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint friendships_no_self check (requester <> addressee),
  unique (requester, addressee)
);

create index if not exists idx_friendships_requester on public.friendships (requester);
create index if not exists idx_friendships_addressee on public.friendships (addressee);

alter table public.friendships enable row level security;

-- ----------------------------------------------------------------------------
-- 2. CHATS (global y de clan)
-- ----------------------------------------------------------------------------
create table if not exists public.chat_messages (
  id bigint generated always as identity primary key,
  scope text not null check (scope in ('global', 'clan')),
  clan_id text references public.clans(id) on delete cascade,
  author_id uuid references public.profiles(id) on delete set null,
  author_name text not null default 'Operador',
  body text not null check (char_length(body) between 1 and 200),
  created_at timestamptz not null default now(),
  constraint chat_clan_required check ((scope = 'global' and clan_id is null) or (scope = 'clan' and clan_id is not null))
);

create index if not exists idx_chat_scope on public.chat_messages (scope, clan_id, created_at desc);

alter table public.chat_messages enable row level security;

-- ----------------------------------------------------------------------------
-- 3. Comprobación
-- ----------------------------------------------------------------------------
select
  (select count(*) from public.friendships) as amistades,
  (select count(*) from public.chat_messages) as mensajes;
