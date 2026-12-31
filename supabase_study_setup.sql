-- RETIRED December 30, 2026. The trainer no longer uses this database. Kept only as a record; do not run it.
--
-- Steroid Pathway Trainer: research study records, keyed by an anonymous code
--
-- For the trainer's own Supabase project. Do not run it in any other project.
-- Safe to run more than once: the table is created only if missing and the
-- functions are replaced.
--
-- A study participant has no account. The app gives them a random code
-- (XXXX-XXXX) and that code is the only key: typing it into another browser
-- loads the same record. A record holds the game progress and the active
-- seconds of play per calendar day. It holds no name, no email address and
-- no link to a signed-in account.

-- 1. The table -------------------------------------------------------------
create table if not exists public.steroid_study (
  -- The participant's code. Same alphabet as the app: no 0, O, 1, I or L.
  code       text        primary key,
  -- The game's progress record, in the same shape as steroid_progress.data.
  progress   jsonb       not null default '{}'::jsonb,
  -- Active seconds: { "<device id>": { "YYYY-MM-DD": seconds, ... }, ... }.
  -- Kept per device so that each browser reports its own running total and
  -- the server keeps the largest value it has seen. Sending the same report
  -- twice therefore changes nothing, and two devices add up instead of
  -- overwriting each other.
  secs       jsonb       not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint steroid_study_code_format    check (code ~ '^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$'),
  constraint steroid_study_progress_obj   check (jsonb_typeof(progress) = 'object'),
  constraint steroid_study_progress_small check (pg_column_size(progress) < 65536),
  constraint steroid_study_secs_obj       check (jsonb_typeof(secs) = 'object'),
  constraint steroid_study_secs_small     check (pg_column_size(secs) < 65536)
);

-- 2. Nobody reads or writes the table directly ------------------------------
-- Row-level security is on and there are no policies, so the API roles can do
-- nothing with the table itself. A browser can only call the two functions
-- below, and each of them needs the exact code. There is no way to list codes.
alter table public.steroid_study enable row level security;
revoke all on public.steroid_study from anon, authenticated;

-- 3. Load a record by its code ---------------------------------------------
-- Returns null when the code has no record (a typing mistake, or a first
-- device that has not been online yet).
create or replace function public.study_load(p_code text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
           'progress', s.progress,
           'secs',     s.secs,
           'since',    floor(extract(epoch from s.created_at) * 1000)::bigint)
    from public.steroid_study s
   where s.code = upper(p_code);
$$;

-- 4. Save: this device's seconds per day, and optionally the progress -------
-- p_days is this device's own running total per day, e.g. {"2026-12-15": 340}.
-- For each day the server keeps the larger of what it has and what arrives.
-- p_progress, when given, replaces the stored progress: the app merges the
-- server copy into its own before sending.
create or replace function public.study_save(p_code text, p_device text, p_days jsonb, p_progress jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text := upper(p_code);
  v_secs jsonb;
  v_mine jsonb;
  v_new  jsonb;
begin
  if v_code is null or v_code !~ '^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$' then
    raise exception 'bad code';
  end if;
  if p_device is null or p_device !~ '^[A-HJKMNP-Z2-9]{6}$' then
    raise exception 'bad device';
  end if;
  if p_progress is not null and (jsonb_typeof(p_progress) <> 'object' or pg_column_size(p_progress) >= 65536) then
    p_progress := null;   -- ignore an unusable progress record, still save the time
  end if;

  insert into public.steroid_study (code) values (v_code) on conflict (code) do nothing;
  -- Lock the row so two devices saving at once take turns.
  select s.secs into v_secs from public.steroid_study s where s.code = v_code for update;
  v_mine := coalesce(v_secs -> p_device, '{}'::jsonb);

  -- Keep only well-formed days and whole seconds, at most 24 h per day and 120 days.
  select coalesce(jsonb_object_agg(d.day, d.secs), '{}'::jsonb) into v_new
    from (
      select k as day, greatest(max(v), 0) as secs
        from (
          select e.key as k, least(e.value::bigint, 86400) as v
            from jsonb_each_text(case when jsonb_typeof(p_days) = 'object' then p_days else '{}'::jsonb end) e
           where e.key ~ '^\d{4}-\d{2}-\d{2}$' and e.value ~ '^\d{1,9}$'
          union all
          select e.key, least(e.value::bigint, 86400)
            from jsonb_each_text(v_mine) e
           where e.key ~ '^\d{4}-\d{2}-\d{2}$' and e.value ~ '^\d{1,9}$'
        ) u
       group by k
       order by k desc
       limit 120
    ) d;

  -- A new device is added only while the record has room (40 devices).
  if v_secs ? p_device or (select count(*) from jsonb_object_keys(v_secs)) < 40 then
    v_secs := jsonb_set(v_secs, array[p_device], v_new, true);
  end if;

  update public.steroid_study s
     set secs = v_secs,
         progress = coalesce(p_progress, s.progress),
         updated_at = now()
   where s.code = v_code;

  return public.study_load(v_code);
end;
$$;

-- 5. Permissions -----------------------------------------------------------
-- Participants are not signed in, so the "anon" role must be able to call the
-- two functions. Nothing else is granted.
revoke all on function public.study_load(text) from public;
revoke all on function public.study_save(text, text, jsonb, jsonb) from public;
grant execute on function public.study_load(text) to anon, authenticated;
grant execute on function public.study_save(text, text, jsonb, jsonb) to anon, authenticated;

-- 6. For the study team: minutes per code -----------------------------------
-- Run in the SQL editor after both surveys close, and join to the survey
-- exports on the code. Not reachable from a browser.
create or replace view public.steroid_study_minutes
with (security_invoker = true) as
  select s.code,
         s.created_at as enrolled_at,
         coalesce(t.active_seconds, 0)            as active_seconds,
         floor(coalesce(t.active_seconds, 0) / 60) as active_minutes,
         coalesce(t.active_days, 0)               as active_days,
         (select count(*) from jsonb_object_keys(s.secs)) as devices
    from public.steroid_study s
    left join lateral (
      select sum(day_secs) as active_seconds, count(*) filter (where day_secs > 0) as active_days
        from (
          select d.key as day, sum(d.value::bigint) as day_secs
            from jsonb_each(s.secs) dev, jsonb_each_text(dev.value) d
           group by d.key
        ) per_day
    ) t on true;
revoke all on public.steroid_study_minutes from anon, authenticated;
