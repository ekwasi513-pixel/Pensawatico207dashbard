create table if not exists public.pensawatico_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now()
);

create table if not exists public.pensawatico_cloud (
  id text primary key check (id = 'main'),
  state jsonb not null default '{"settings":{"church":"PENSAWATICO","admin":"Church Admin","phone":"","email":"","address":"","serviceDay":"Sunday","serviceTime":""},"members":[],"attendance":{}}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.pensawatico_admins enable row level security;
alter table public.pensawatico_cloud enable row level security;
revoke all on public.pensawatico_admins from anon, authenticated;
grant select, insert, update on public.pensawatico_cloud to authenticated;

create or replace function public.pensawatico_is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.pensawatico_admins
    where user_id = (select auth.uid())
  );
$$;
revoke all on function public.pensawatico_is_admin() from public;
grant execute on function public.pensawatico_is_admin() to authenticated;

drop policy if exists "Authorized church admins can read shared data" on public.pensawatico_cloud;
create policy "Authorized church admins can read shared data"
  on public.pensawatico_cloud for select to authenticated
  using ((select public.pensawatico_is_admin()));
drop policy if exists "Authorized church admins can add shared data" on public.pensawatico_cloud;
create policy "Authorized church admins can add shared data"
  on public.pensawatico_cloud for insert to authenticated
  with check ((select public.pensawatico_is_admin()));
drop policy if exists "Authorized church admins can update shared data" on public.pensawatico_cloud;
create policy "Authorized church admins can update shared data"
  on public.pensawatico_cloud for update to authenticated
  using ((select public.pensawatico_is_admin()))
  with check ((select public.pensawatico_is_admin()));

insert into public.pensawatico_cloud (id) values ('main') on conflict (id) do nothing;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'pensawatico_cloud'
  ) then
    alter publication supabase_realtime add table public.pensawatico_cloud;
  end if;
end $$;

-- After creating your first user under Authentication → Users, authorize that account:
-- Replace the email below with the account email you created, then run this statement.
-- insert into public.pensawatico_admins (user_id)
-- select id from auth.users where email = 'YOUR-ADMIN-EMAIL' on conflict do nothing;
