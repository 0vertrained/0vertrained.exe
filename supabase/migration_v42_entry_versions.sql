-- Saves that know which version of a day they were built on.
--
-- A phone open since the morning used to replace the whole day when it saved
-- a set, deleting breakfast logged on the web in between. The app now sends
-- the updated_at it last read for the day. ovt_save_entry writes only if the
-- row still has that version (or still doesn't exist when none is given);
-- otherwise it returns the current row so the app can merge both devices'
-- changes and try again.
--
-- A save whose answer never reached the device (the connection dropped, the
-- app closed) may still have gone through. Each save carries an id, used as an
-- idempotency key: the save and a receipt for its id are written in one
-- transaction, a retry of a saved id is never written twice, and the app asks
-- which of its unanswered ids were saved, so it doesn't merge its change in a
-- second time.
--
-- Apply after migration_v38_workout_receipts.sql. Until this is installed the
-- app falls back to its earlier whole-day upsert.
begin;

-- Every update gets a new, later version, even two in the same transaction or
-- the same microsecond, so an equal updated_at always means an unchanged row.
-- Replaces the generic touch_updated_at() trigger on entries (other tables
-- keep using it). retain_workout_receipt (v38) is a separate trigger and is
-- unchanged: a day keeps its earliest workoutLoggedAt through any save.
create or replace function public.touch_entry_version()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := greatest(clock_timestamp(), old.updated_at + interval '1 microsecond');
  return new;
end
$$;
revoke all on function public.touch_entry_version() from public;
drop trigger if exists entries_touch on public.entries;
create trigger entries_touch
  before update on public.entries
  for each row execute function public.touch_entry_version();

-- One row per save ovt_save_entry wrote: the save's id, for that athlete and
-- day. Written only in the same transaction as the save, so a receipt means
-- the save is in the day. Athletes can read and add their own; nothing
-- updates or deletes them except account deletion and the purge below.
create table if not exists public.entry_save_receipts (
  user_id    uuid not null references auth.users(id) on delete cascade,
  entry_date date not null,
  save_id    text not null check (length(save_id) between 1 and 64),
  saved_at   timestamptz not null default now(),
  primary key (user_id, entry_date, save_id)
);
create index if not exists entry_save_receipts_user_saved_at on public.entry_save_receipts (user_id, saved_at);

alter table public.entry_save_receipts enable row level security;
drop policy if exists "entry_save_receipts_select_own" on public.entry_save_receipts;
create policy "entry_save_receipts_select_own"
  on public.entry_save_receipts for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists "entry_save_receipts_insert_own" on public.entry_save_receipts;
create policy "entry_save_receipts_insert_own"
  on public.entry_save_receipts for insert to authenticated
  with check ((select auth.uid()) = user_id);
revoke all on public.entry_save_receipts from public, anon, authenticated;
grant select on public.entry_save_receipts to authenticated;
-- saved_at always comes from the database clock.
grant insert (user_id, entry_date, save_id) on public.entry_save_receipts to authenticated;

-- Receipts older than 90 days are removed, the athlete's own on each of their
-- saves (an indexed range, usually empty). A device that comes back after
-- that long with a save whose answer it never got can't tell whether that
-- save went through, and merges it as not saved. Athletes can't delete
-- receipts themselves, so the purge runs as the owner: it only ever removes
-- the calling athlete's receipts past that age.
create or replace function public.ovt_purge_entry_save_receipts()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.entry_save_receipts r
   where r.user_id = (select auth.uid()) and r.saved_at < now() - interval '90 days';
$$;
revoke all on function public.ovt_purge_entry_save_receipts() from public, anon;
grant execute on function public.ovt_purge_entry_save_receipts() to authenticated;

-- Runs as the calling athlete, so the entries and receipts RLS policies apply
-- to every read and write. p_owner is the account the app means to save to: a
-- device whose session changed to another account in the meantime is refused
-- rather than saving into it. p_save is this save's id (a retry of a send
-- reuses its id). p_pending lists the device's earlier sends of this day
-- whose answers never came (at most 64 are looked at; any more are ignored).
-- Returns {"saved": true, "updated_at": ...} or {"saved": false, "conflict":
-- true, "payload": <current day or null>, "updated_at": <its version or null>,
-- "saved_ids": <the ids among p_pending and p_save that were saved>}. A
-- p_save that was already saved is not written again: the answer lists it.
drop function if exists public.ovt_save_entry(uuid, date, jsonb, timestamptz);
drop function if exists public.ovt_save_entry(uuid, date, jsonb, timestamptz, text);
create or replace function public.ovt_save_entry(
  p_owner uuid, p_entry_date date, p_payload jsonb, p_expected_updated_at timestamptz,
  p_save text default null, p_pending text[] default '{}'
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  athlete uuid := auth.uid();
  written_at timestamptz;
  current_payload jsonb;
  current_at timestamptz;
  asked text[] := coalesce(p_pending[1:64], '{}'::text[]);
  saved_ids text[];
begin
  if athlete is null or athlete is distinct from p_owner then
    raise exception 'Sign in to the same account before saving.' using errcode = '42501';
  end if;
  if p_entry_date is null or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'Invalid entry.' using errcode = '22023';
  end if;
  if p_save is not null and length(p_save) not between 1 and 64 then
    raise exception 'Invalid save id.' using errcode = '22023';
  end if;

  if p_save is not null and exists (
    select 1 from public.entry_save_receipts r
     where r.user_id = athlete and r.entry_date = p_entry_date and r.save_id = p_save
  ) then
    -- A retry of a send that was saved: answered below, never written twice.
    written_at := null;
  elsif p_expected_updated_at is null then
    insert into public.entries (user_id, entry_date, payload)
      values (athlete, p_entry_date, p_payload)
      on conflict (user_id, entry_date) do nothing
      returning updated_at into written_at;
  else
    update public.entries e set payload = p_payload
      where e.user_id = athlete and e.entry_date = p_entry_date and e.updated_at = p_expected_updated_at
      returning e.updated_at into written_at;
  end if;
  if written_at is not null then
    -- In the save's transaction: the receipt exists exactly when the save
    -- does. A duplicate id fails the whole save instead of writing it twice.
    if p_save is not null then
      insert into public.entry_save_receipts (user_id, entry_date, save_id) values (athlete, p_entry_date, p_save);
    end if;
    perform public.ovt_purge_entry_save_receipts();
    return jsonb_build_object('saved', true, 'updated_at', written_at);
  end if;

  select e.payload, e.updated_at into current_payload, current_at
    from public.entries e
   where e.user_id = athlete and e.entry_date = p_entry_date;
  if p_save is not null then
    asked := array_append(asked, p_save);
  end if;
  select coalesce(array_agg(r.save_id), '{}'::text[]) into saved_ids
    from public.entry_save_receipts r
   where r.user_id = athlete and r.entry_date = p_entry_date and r.save_id = any (asked);
  return jsonb_build_object('saved', false, 'conflict', true, 'payload', current_payload, 'updated_at', current_at,
    'saved_ids', to_jsonb(saved_ids));
end
$$;
revoke all on function public.ovt_save_entry(uuid, date, jsonb, timestamptz, text, text[]) from public, anon;
grant execute on function public.ovt_save_entry(uuid, date, jsonb, timestamptz, text, text[]) to authenticated;

commit;

notify pgrst, 'reload schema';
