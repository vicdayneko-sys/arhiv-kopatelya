-- Архив Копателя: аккаунты и приватный журнал находок.
-- Выполнить один раз в Supabase Dashboard -> SQL Editor.

create table if not exists public.finds (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  description text not null default '' check (char_length(description) <= 2000),
  location text not null default '' check (char_length(location) <= 120),
  found_at date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists finds_user_created_idx on public.finds (user_id, created_at desc);

alter table public.finds enable row level security;
revoke all on public.finds from anon;
grant select, insert, update, delete on public.finds to authenticated;

drop policy if exists "Users can read their own finds" on public.finds;
create policy "Users can read their own finds" on public.finds for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can add their own finds" on public.finds;
create policy "Users can add their own finds" on public.finds for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can edit their own finds" on public.finds;
create policy "Users can edit their own finds" on public.finds for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their own finds" on public.finds;
create policy "Users can delete their own finds" on public.finds for delete to authenticated
  using ((select auth.uid()) = user_id);

create or replace function public.set_find_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists set_find_updated_at on public.finds;
create trigger set_find_updated_at before update on public.finds
for each row execute function public.set_find_updated_at();

-- Email confirmation is controlled in Authentication -> Sign In / Providers -> Email.
-- Keep email confirmation enabled. Public sign-up is enabled by the app's sign-up form.
-- Never put a secret/service_role key in the client.
