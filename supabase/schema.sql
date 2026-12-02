-- Glyph cloud saves. Run this once in Supabase → SQL Editor.

create table if not exists public.player_saves (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  data       jsonb       not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.player_saves enable row level security;

drop policy if exists "read own save"   on public.player_saves;
drop policy if exists "insert own save" on public.player_saves;
drop policy if exists "update own save" on public.player_saves;
drop policy if exists "delete own save" on public.player_saves;

create policy "read own save"   on public.player_saves for select to authenticated using (auth.uid() = user_id);
create policy "insert own save" on public.player_saves for insert to authenticated with check (auth.uid() = user_id);
create policy "update own save" on public.player_saves for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "delete own save" on public.player_saves for delete to authenticated using (auth.uid() = user_id);

-- Lets a signed-in player delete their own account (the browser can't delete auth users directly).
create or replace function public.delete_my_account()
returns void
language sql
security definer
set search_path = public, auth
as $$
  delete from auth.users where id = auth.uid();
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
