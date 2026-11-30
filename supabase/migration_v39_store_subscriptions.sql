-- Only the verified Apple service writes this table. Clients obtain their own
-- status via the authenticated subscription endpoint. Logging is independent.
begin;
create table if not exists public.store_subscriptions (
  environment text not null check (environment in ('Production', 'Sandbox')),
  original_transaction_id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  product_id text not null,
  active_until timestamptz,
  checked_at timestamptz not null,
  primary key (environment, original_transaction_id)
);
create index if not exists store_subscriptions_owner on public.store_subscriptions (user_id, environment);
alter table public.store_subscriptions enable row level security;
revoke all on public.store_subscriptions from public, anon, authenticated;
grant select, insert, update on public.store_subscriptions to service_role;

create or replace function public.apply_store_status(
  p_environment text, p_original text, p_owner uuid, p_product text,
  p_active_until timestamptz, p_checked_at timestamptz
) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.store_subscriptions as s
    (environment, original_transaction_id, user_id, product_id, active_until, checked_at)
  values (p_environment, p_original, p_owner, p_product, p_active_until, p_checked_at)
  on conflict (environment, original_transaction_id) do update set
    product_id = excluded.product_id, active_until = excluded.active_until, checked_at = excluded.checked_at
  where s.user_id = excluded.user_id and s.checked_at <= excluded.checked_at;
end;
$$;
revoke all on function public.apply_store_status(text, text, uuid, text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.apply_store_status(text, text, uuid, text, timestamptz, timestamptz) to service_role;
commit;
