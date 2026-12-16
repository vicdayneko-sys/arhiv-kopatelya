-- Архив Копателя: приватный журнал находок для Supabase
-- Выполнить в Supabase SQL Editor от имени владельца проекта.

create table if not exists public.finds (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  description text not null default '' check (char_length(description) <= 5000),
  location text not null default '' check (char_length(location) <= 300),
  found_at date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists finds_user_created_idx
  on public.finds (user_id, created_at desc);

alter table public.finds enable row level security;

drop policy if exists "Users can read their own finds" on public.finds;
create policy "Users can read their own finds"
  on public.finds for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can add their own finds" on public.finds;
create policy "Users can add their own finds"
  on public.finds for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can edit their own finds" on public.finds;
create policy "Users can edit their own finds"
  on public.finds for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their own finds" on public.finds;
create policy "Users can delete their own finds"
  on public.finds for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- В Supabase Dashboard -> Authentication -> Providers -> Email:
-- отключить публичную регистрацию (Allow new users to sign up).
-- Владелец проекта приглашает участников через Authentication -> Users -> Invite user.
-- НИКОГДА не помещайте service_role key в сайт. Используется только anon/publishable key.
