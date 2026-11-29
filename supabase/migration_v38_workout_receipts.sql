-- Each account already has a unique entry per workout date. Keep its original
-- log time if two devices save concurrently or an older app restores that day.
-- The trigger changes only the receipt on the row the athlete is already saving.
begin;
create or replace function public.retain_workout_receipt()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  previous_stamp text;
  incoming_stamp text := new.payload->>'workoutLoggedAt';
  iso_pattern constant text := '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$';
begin
  if tg_op = 'UPDATE' then
    previous_stamp := old.payload->>'workoutLoggedAt';
  end if;
  if previous_stamp is null and incoming_stamp is null then return new; end if;
  -- Client stamps are canonical UTC. ISO text therefore sorts by action time.
  if previous_stamp ~ iso_pattern and (incoming_stamp is null or incoming_stamp !~ iso_pattern or previous_stamp < incoming_stamp) then
    new.payload := jsonb_set(new.payload, '{workoutLoggedAt}', to_jsonb(previous_stamp));
  elsif incoming_stamp is not null and incoming_stamp !~ iso_pattern then
    new.payload := new.payload - 'workoutLoggedAt';
  end if;
  return new;
end
$$;
revoke all on function public.retain_workout_receipt() from public;
drop trigger if exists retain_workout_receipt on public.entries;
create trigger retain_workout_receipt before insert or update of payload on public.entries
for each row execute function public.retain_workout_receipt();
commit;
