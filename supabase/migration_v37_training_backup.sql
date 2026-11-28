-- Restore a training backup in a single transaction under the calling athlete's RLS.
create or replace function public.restore_training_backup_v1(
  expected_owner uuid, days jsonb, weekly_program jsonb, preferences jsonb
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  athlete uuid := auth.uid();
begin
  if athlete is null or athlete is distinct from expected_owner then
    raise exception 'Sign in to the same account before restoring.';
  end if;
  if jsonb_typeof(days) is distinct from 'object' or jsonb_typeof(weekly_program) is distinct from 'object'
     or jsonb_typeof(preferences) is distinct from 'object' then
    raise exception 'Invalid training backup.';
  end if;
  if exists (select 1 from jsonb_object_keys(preferences) k where k <> all(array[
    'supplements','savedFoods','dietaryRestrictions','goals','setup','trainingCues','programBuilder',
    'coachPreferences','macroTargets','coachingSystem','periodization','physiqueOS','theme','weightUnit',
    'startDate','coachingPhase','hrvSource'])) then raise exception 'Unsupported training preference.'; end if;
  update public.profiles set settings = coalesce(settings, '{}'::jsonb) || preferences where id = athlete;
  if not found then raise exception 'Restore requires a profile.'; end if;
  insert into public.program(user_id, payload) values (athlete, weekly_program)
    on conflict (user_id) do update set payload = excluded.payload;
  insert into public.entries(user_id, entry_date, payload)
    select athlete, day.key::date, day.value from jsonb_each(days) day
    on conflict (user_id, entry_date) do update set payload = excluded.payload;
end $$;
revoke all on function public.restore_training_backup_v1(uuid,jsonb,jsonb,jsonb) from public, anon;
grant execute on function public.restore_training_backup_v1(uuid,jsonb,jsonb,jsonb) to authenticated;
