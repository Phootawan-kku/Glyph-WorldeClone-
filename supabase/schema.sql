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

+-- Owner-only coin grants. The private allowlist is deliberately not exposed through the Data API.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

create table if not exists private.coin_grant_admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table private.coin_grant_admins enable row level security;
revoke all on table private.coin_grant_admins from public, anon, authenticated;
grant select on table private.coin_grant_admins to authenticated;
drop policy if exists "admins can read own grant role" on private.coin_grant_admins;
create policy "admins can read own grant role"
  on private.coin_grant_admins for select to authenticated
  using ((select auth.uid()) = user_id);

create or replace function public.is_coin_grant_admin()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $function$
  select (select auth.uid()) is not null
    and exists (
      select 1
      from private.coin_grant_admins
      where user_id = (select auth.uid())
    );
$function$;
revoke all on function public.is_coin_grant_admin() from public, anon;
grant execute on function public.is_coin_grant_admin() to authenticated;

create or replace function public.grant_owner_coins(p_amount integer)
returns integer
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_coin_store jsonb;
  v_balance integer;
begin
  if v_user_id is null then
    raise exception 'Sign in is required' using errcode = '28000';
  end if;
  if not public.is_coin_grant_admin() then
    raise exception 'You are not allowed to grant coins' using errcode = '42501';
  end if;
  if p_amount is null or p_amount < 1 or p_amount > 1000000 then
    raise exception 'Grant amount must be between 1 and 1000000' using errcode = '22023';
  end if;

  select coalesce(
    nullif(s.data ->> 'glyph_coins_v1', '')::jsonb,
    '{"coins":50,"lifetime":50,"owned":{"classic":1},"equipped":"classic"}'::jsonb
  )
  into v_coin_store
  from public.player_saves as s
  where s.user_id = v_user_id
  for update;

  if not found then
    v_coin_store := '{"coins":50,"lifetime":50,"owned":{"classic":1},"equipped":"classic"}'::jsonb;
  end if;

  v_balance := coalesce(nullif(v_coin_store ->> 'coins', '')::integer, 50) + p_amount;
  v_coin_store := pg_catalog.jsonb_set(v_coin_store, '{coins}', pg_catalog.to_jsonb(v_balance), true);
  v_coin_store := pg_catalog.jsonb_set(
    v_coin_store,
    '{lifetime}',
    pg_catalog.to_jsonb(greatest(coalesce(nullif(v_coin_store ->> 'lifetime', '')::integer, 50), v_balance)),
    true
  );

  insert into public.player_saves (user_id, data, updated_at)
  values (
    v_user_id,
    pg_catalog.jsonb_build_object('glyph_coins_v1', v_coin_store::text),
    pg_catalog.now()
  )
  on conflict (user_id) do update
    set data = pg_catalog.jsonb_set(
      public.player_saves.data,
      '{glyph_coins_v1}',
      pg_catalog.to_jsonb(v_coin_store::text),
      true
    ),
    updated_at = pg_catalog.now()
  returning ((data ->> 'glyph_coins_v1')::jsonb ->> 'coins')::integer into v_balance;

  return v_balance;
end;
$function$;
revoke all on function public.grant_owner_coins(integer) from public, anon;
grant execute on function public.grant_owner_coins(integer) to authenticated;

-- Add the owner UUID to private.coin_grant_admins directly in the project's
-- SQL Editor. Keep project-specific user IDs out of source control.
