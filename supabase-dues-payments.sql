create table if not exists public.pensawatico_dues_payments (
  reference text primary key,
  member_name text not null,
  member_email text not null,
  member_phone text not null default '',
  dues_period text not null,
  amount_pesewas integer not null check (amount_pesewas > 0),
  currency text not null default 'GHS' check (currency = 'GHS'),
  status text not null default 'pending' check (status in ('pending', 'paid', 'failed')),
  payment_channel text,
  created_at timestamptz not null default now(),
  paid_at timestamptz
);

alter table public.pensawatico_dues_payments enable row level security;
revoke all on public.pensawatico_dues_payments from anon, authenticated;
grant select on public.pensawatico_dues_payments to authenticated;

drop policy if exists "Authorized church admins can read dues payments" on public.pensawatico_dues_payments;
create policy "Authorized church admins can read dues payments"
  on public.pensawatico_dues_payments for select to authenticated
  using ((select public.pensawatico_is_admin()));

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'pensawatico_dues_payments'
  ) then
    alter publication supabase_realtime add table public.pensawatico_dues_payments;
  end if;
end $$;

create unique index if not exists pensawatico_one_paid_dues_per_email_month on public.pensawatico_dues_payments (lower(member_email), dues_period) where status = 'paid';
