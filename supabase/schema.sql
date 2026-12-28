--  HYBRID ATHLETE TRACKER — DATABASE SCHEMA
--  Run this whole file once in: Supabase Dashboard → SQL Editor
--  SECURITY MODEL (read this):
--   • Each row of data is tagged with the owner's user_id.
--   • Row Level Security (RLS) is ENABLED on every table.
--   • Policies below ensure a logged-in user can ONLY read or
--     write rows where user_id = their own auth.uid().
--   • Even with the public anon key, nobody can read your data
--     without being logged in AS you. The database itself refuses.

-- 1. DAILY ENTRIES TABLE
-- One row per day per user. The whole day's data is stored as JSONB
-- so the app's existing data shape carries over unchanged.
create table if not exists public.entries (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  entry_date   date not null,
  payload      jsonb not null default '{}'::jsonb,
  updated_at   timestamptz not null default now(),
  unique (user_id, entry_date)
);

-- Enable Row Level Security
alter table public.entries enable row level security;

-- Policies: a user may only touch their OWN rows.
drop policy if exists "entries_select_own" on public.entries;
create policy "entries_select_own"
  on public.entries for select
  using (auth.uid() = user_id);

-- Insert and update also need the athlete's profile, so they are defined
-- after the profiles table below (migration_v41).

drop policy if exists "entries_delete_own" on public.entries;
create policy "entries_delete_own"
  on public.entries for delete
  using (auth.uid() = user_id);

-- One row per save ovt_save_entry (migration_v42_entry_versions.sql) wrote,
-- by the save's id, written in the save's transaction. A device whose answer
-- to a save was lost asks which of its save ids were saved, so it doesn't
-- merge its change into the day a second time. Athletes read and add their
-- own; only account deletion and v42's 90-day purge remove them.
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
-- Adding one also needs the athlete's profile, so that policy is defined after
-- the profiles table below (migration_v44).


-- 2. PROFILE / RECOVERY TABLE
-- Stores the username and a HASHED recovery phrase (never plaintext).
-- The recovery phrase hash is used to authorize a password reset.
create table if not exists public.profiles (
  id                 uuid primary key references auth.users(id) on delete cascade,
  username           text unique not null,
  recovery_hash      text,            -- PBKDF2/sha hash of recovery phrase, never plaintext
  recovery_kdf       text,            -- KDF version (migration_v30): null/'sha256'=legacy, 'pbkdf2-sha256-600k'=current
  created_at         timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own"
  on public.profiles for select
  using (auth.uid() = id);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own"
  on public.profiles for insert
  with check (auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
  on public.profiles for update
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- V41 (migration_v41): entries insert/update require the athlete's profile.
-- An auth user created outside the app's signup has none (see
-- migration_v29) and can sign in but not write training entries. Keep these
-- here so re-running the base schema after v41 never loosens them.
drop policy if exists "entries_insert_own" on public.entries;
create policy "entries_insert_own"
  on public.entries for insert
  with check (
    auth.uid() = user_id
    and exists (select 1 from public.profiles p where p.id = auth.uid())
  );

drop policy if exists "entries_update_own" on public.entries;
create policy "entries_update_own"
  on public.entries for update
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and exists (select 1 from public.profiles p where p.id = auth.uid())
  );

-- V44 (migration_v44): so do the receipts of saves.
drop policy if exists "entry_save_receipts_insert_own" on public.entry_save_receipts;
create policy "entry_save_receipts_insert_own"
  on public.entry_save_receipts for insert to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (select 1 from public.profiles p where p.id = (select auth.uid()))
  );


-- 3. SIGNUP LOCK
-- A single-row table that tracks whether signup is still open.
-- Administrators can pause admissions independently of the profile cap.
create table if not exists public.app_state (
  id            int primary key default 1,
  signup_locked boolean not null default false,
  constraint single_row check (id = 1)
);

-- Seed the single row
insert into public.app_state (id, signup_locked)
values (1, false)
on conflict (id) do nothing;

alter table public.app_state enable row level security;

-- Anyone (even anon) may READ whether signup is locked — needed to show/hide
-- the signup form. This reveals only a single boolean, no user data.
drop policy if exists "app_state_read" on public.app_state;
create policy "app_state_read"
  on public.app_state for select
  using (true);

-- V13.5 (migration_v29): app_state is READ-ONLY for client roles. The old
-- "app_state_lock" UPDATE policy let any authenticated user rewrite
-- max_users / signup_locked; it served a long-removed client behavior and
-- was a privilege-escalation hole. The cap is managed via admin SQL or the
-- service role only. Keep the drop here so re-running the base schema after
-- v29 never resurrects the policy.
drop policy if exists "app_state_lock" on public.app_state;


-- 4. AUTO-UPDATE updated_at
-- Other tables' migrations reuse touch_updated_at().
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end; $$;

-- Entries get a new, later version on every update, even two in the same
-- transaction or microsecond, so an equal updated_at always means an
-- unchanged day. ovt_save_entry (migration_v42_entry_versions) relies on it.
-- Defined here too so re-running this file after v42 keeps the v42 trigger.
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

--  DONE. Your database now enforces per-user isolation at the
--  lowest level. The app code cannot override these rules.

-- 5. GRANTS (required for authenticated role to access tables)
-- RLS controls which rows, but Postgres also needs explicit table-level grants.
grant usage on schema public to authenticated;
grant usage on schema public to anon;

grant all on public.entries   to authenticated;
-- Receipts: read and add only (saved_at comes from the database clock).
revoke all on public.entry_save_receipts from public, anon, authenticated;
grant select on public.entry_save_receipts to authenticated;
grant insert (user_id, entry_date, save_id) on public.entry_save_receipts to authenticated;
-- Profiles: read, and add at sign-up. The browser changes only the settings
-- (migration_v44): the recovery phrase resets the password, so the server
-- replaces it. The settings column comes with migration_add_settings.sql.
revoke all on public.profiles from anon, authenticated;
grant select, insert on public.profiles to authenticated;
do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'profiles' and column_name = 'settings') then
    grant update (settings) on public.profiles to authenticated;
  end if;
end $$;
-- V13.5 (migration_v29): select-only — see the app_state policy note above.
grant select on public.app_state to authenticated;

-- anon can only read app_state (to check signup lock)
grant select on public.app_state to anon;
