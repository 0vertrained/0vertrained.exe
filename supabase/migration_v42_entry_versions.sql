-- Saves that know which version of a day they were built on.
--
-- A phone open since the morning used to replace the whole day when it saved
-- a set, deleting breakfast logged on the web in between. The app now sends
-- the updated_at it last read for the day. ovt_save_entry writes only if the
-- row still has that version (or still doesn't exist when none is given);
-- otherwise it returns the current row so the app can merge both devices'
-- changes and try again. Each save carries an id the row keeps among its last
-- saves, so a save whose answer was lost isn't merged in twice.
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

-- The ids of the last saves of each day (newest last, at most 16). A save
-- whose answer never reached the device may still have gone through; the
-- device sends each save with an id and, when its next save meets a newer
-- day, finds out from this list whether the earlier one was saved, so it
-- doesn't add its change a second time.
alter table public.entries add column if not exists saves text[] not null default '{}';

-- Runs as the calling athlete, so the entries RLS policies apply to every
-- read and write. p_owner is the account the app means to save to: a device
-- whose session changed to another account in the meantime is refused rather
-- than saving into it. p_save is this save's id. Returns
-- {"saved": true, "updated_at": ...} or {"saved": false, "conflict": true,
-- "payload": <current day or null>, "updated_at": <its version or null>,
-- "saves": <the day's last save ids>}.
drop function if exists public.ovt_save_entry(uuid, date, jsonb, timestamptz);
create or replace function public.ovt_save_entry(
  p_owner uuid, p_entry_date date, p_payload jsonb, p_expected_updated_at timestamptz, p_save text default null
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  athlete uuid := auth.uid();
  saved_at timestamptz;
  current_payload jsonb;
  current_at timestamptz;
  current_saves text[];
begin
  if athlete is null or athlete is distinct from p_owner then
    raise exception 'Sign in to the same account before saving.' using errcode = '42501';
  end if;
  if p_entry_date is null or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'Invalid entry.' using errcode = '22023';
  end if;
  if p_save is not null and length(p_save) > 64 then
    raise exception 'Invalid save id.' using errcode = '22023';
  end if;

  if p_expected_updated_at is null then
    insert into public.entries (user_id, entry_date, payload, saves)
      values (athlete, p_entry_date, p_payload, case when p_save is null then '{}'::text[] else array[p_save] end)
      on conflict (user_id, entry_date) do nothing
      returning updated_at into saved_at;
  else
    update public.entries e set payload = p_payload,
        saves = case when p_save is null then e.saves
          else (array_append(e.saves, p_save))[greatest(cardinality(e.saves) - 14, 1):] end
      where e.user_id = athlete and e.entry_date = p_entry_date and e.updated_at = p_expected_updated_at
      returning e.updated_at into saved_at;
  end if;
  if saved_at is not null then
    return jsonb_build_object('saved', true, 'updated_at', saved_at);
  end if;

  select e.payload, e.updated_at, e.saves into current_payload, current_at, current_saves
    from public.entries e
    where e.user_id = athlete and e.entry_date = p_entry_date;
  return jsonb_build_object('saved', false, 'conflict', true, 'payload', current_payload, 'updated_at', current_at,
    'saves', to_jsonb(coalesce(current_saves, '{}'::text[])));
end
$$;
revoke all on function public.ovt_save_entry(uuid, date, jsonb, timestamptz, text) from public, anon;
grant execute on function public.ovt_save_entry(uuid, date, jsonb, timestamptz, text) to authenticated;

commit;

notify pgrst, 'reload schema';
