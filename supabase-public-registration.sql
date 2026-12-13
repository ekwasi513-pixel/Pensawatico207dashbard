-- Public PENSAWATICO member registration (no member login required).
-- Run once in Supabase SQL Editor. The public key may submit a pending request only.
create table if not exists public.pensawatico_public_registrations (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (length(trim(full_name)) > 0),
  phone text not null default '',
  ministry text not null default '',
  notes text not null default '',
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  submitted_at timestamptz not null default now()
);

alter table public.pensawatico_public_registrations enable row level security;
revoke all on public.pensawatico_public_registrations from anon, authenticated;
grant insert (full_name, phone, ministry, notes, status)
  on public.pensawatico_public_registrations to anon;
grant select, update on public.pensawatico_public_registrations to authenticated;

drop policy if exists "Public can submit pending registrations" on public.pensawatico_public_registrations;
create policy "Public can submit pending registrations"
  on public.pensawatico_public_registrations for insert to anon
  with check (status = 'pending');

drop policy if exists "Church admins can view public registrations" on public.pensawatico_public_registrations;
create policy "Church admins can view public registrations"
  on public.pensawatico_public_registrations for select to authenticated
  using ((select public.pensawatico_is_admin()));

drop policy if exists "Church admins can review public registrations" on public.pensawatico_public_registrations;
create policy "Church admins can review public registrations"
  on public.pensawatico_public_registrations for update to authenticated
  using ((select public.pensawatico_is_admin()))
  with check ((select public.pensawatico_is_admin()));

create index if not exists pensawatico_public_registrations_status_idx
  on public.pensawatico_public_registrations (status, submitted_at);

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'pensawatico_public_registrations'
  ) then
    alter publication supabase_realtime add table public.pensawatico_public_registrations;
  end if;
end $$;

notify pgrst, 'reload schema';
