-- What only the database can enforce, from the December 2026 security audit.
--
-- 1. Programs and save receipts need the athlete's profile, as entries have
--    since migration_v41. An auth user created directly through the auth API
--    skips the signup cap (migration_v29) and has no profile, and could still
--    write both without end.
-- 2. A program is at most 2 MB. The largest the app builds is about 60 kB, and
--    a rehearsal course adds some 40 kB. Programs already stored aren't checked.
-- 3. In a profile, the browser may change only the settings. The recovery
--    phrase resets the password, so only the server replaces it, after checking
--    the current password (netlify/functions/recovery-phrase.js). Sign-up still
--    writes the first one with the new row.
-- 4. provider_webhook_events goes. Strava's events were kept there with the
--    athlete's number after a disconnect or a deleted account, and nothing read
--    them. The app no longer writes them.
-- 5. delete_my_account_data() goes. It names a table migration_v31 dropped, so
--    it has only raised errors since. The app deletes accounts on its server
--    (netlify/functions/account-delete.js).
--
-- Apply after the app that came with it is deployed: an older one still changes
-- the phrase from the browser, and is refused from then on. Service-role writes
-- are unaffected. Re-runnable.
begin;

drop policy if exists "program_insert_own" on public.program;
create policy "program_insert_own"
  on public.program for insert
  with check (
    auth.uid() = user_id
    and exists (select 1 from public.profiles p where p.id = auth.uid())
  );

drop policy if exists "program_update_own" on public.program;
create policy "program_update_own"
  on public.program for update
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and exists (select 1 from public.profiles p where p.id = auth.uid())
  );

alter table public.program drop constraint if exists program_payload_size;
alter table public.program
  add constraint program_payload_size check (octet_length(payload::text) <= 2 * 1024 * 1024) not valid;

drop policy if exists "entry_save_receipts_insert_own" on public.entry_save_receipts;
create policy "entry_save_receipts_insert_own"
  on public.entry_save_receipts for insert to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (select 1 from public.profiles p where p.id = (select auth.uid()))
  );

revoke update on public.profiles from anon, authenticated;
grant update (settings) on public.profiles to authenticated;

drop table if exists public.provider_webhook_events;
drop function if exists public.delete_my_account_data();

commit;

notify pgrst, 'reload schema';
