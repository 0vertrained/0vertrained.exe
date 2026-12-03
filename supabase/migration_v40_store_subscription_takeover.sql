-- One Apple Account can pay for a subscription from more than one 0vertrained
-- account. Each row follows Apple's newest transaction in its purchase chain:
-- when a newer purchase names another athlete, that athlete takes the row
-- over. purchased_at records the purchase date of the transaction the row
-- follows, so an older transaction replayed later can't move it back.
-- Each row keeps its own App Store environment (Production or Sandbox), and
-- the server queries Apple in that environment.
-- Apply to every database the billing functions use, before deploying them.
begin;
alter table public.store_subscriptions add column if not exists purchased_at timestamptz;

drop function if exists public.apply_store_status(text, text, uuid, text, timestamptz, timestamptz);
create or replace function public.apply_store_status(
  p_environment text, p_original text, p_owner uuid, p_product text,
  p_active_until timestamptz, p_checked_at timestamptz, p_purchased_at timestamptz default null
) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.store_subscriptions as s
    (environment, original_transaction_id, user_id, product_id, active_until, checked_at, purchased_at)
  values (p_environment, p_original, p_owner, p_product, p_active_until, p_checked_at, p_purchased_at)
  on conflict (environment, original_transaction_id) do update set
    user_id = excluded.user_id, product_id = excluded.product_id, active_until = excluded.active_until,
    checked_at = excluded.checked_at, purchased_at = greatest(s.purchased_at, excluded.purchased_at)
  where (s.user_id = excluded.user_id and s.checked_at <= excluded.checked_at)
     or (s.user_id <> excluded.user_id
         and excluded.purchased_at > coalesce(s.purchased_at, '-infinity'::timestamptz));
end;
$$;
revoke all on function public.apply_store_status(text, text, uuid, text, timestamptz, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.apply_store_status(text, text, uuid, text, timestamptz, timestamptz, timestamptz) to service_role;
commit;
