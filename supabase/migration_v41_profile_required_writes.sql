-- Training entries need the athlete's profile. An auth user created directly
-- through the auth API skips the signup cap (migration_v29) and has no
-- profile: it may still sign in, but may no longer insert or update entries.
-- The app creates the profile before any entry write. Signup inserts it right
-- after the auth user, sign-in finishes a missing one before the account loads,
-- and the save queue uploads only for an account whose profile has loaded on
-- that device.
-- Backup restore (migration_v37) already requires the profile. Service-role
-- writes are unaffected. Re-runnable.
begin;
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
commit;
