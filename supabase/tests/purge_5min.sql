-- ===========================================================================
-- purge_5min.sql — test manuel du délai de purge à 5 minutes
-- ===========================================================================
--
-- À exécuter À LA MAIN avec un rôle administrateur, après application de
-- 20261208_purge_5min.sql. Le test crée un faux cycle de 30 séries puis
-- annule tout avec ROLLBACK : aucune donnée réelle ne doit rester.
--
-- Scénario :
--   1. 30 séries terminées il y a 4 minutes -> le compte est conservé ;
--   2. les mêmes séries terminées il y a 6 minutes -> le compte est purgé.
-- ===========================================================================

begin;
set local session_replication_role = replica;

do $$
declare
  v_user_id uuid;
  v_code text;
  v_subject_id uuid;
begin
  select t.user_id, t.code, s.id
    into v_user_id, v_code, v_subject_id
  from public.tickets t
  cross join lateral (select id from public.subjects limit 1) s
  where public.series_quota_used(t.user_id) = 0
  order by t.created_at
  limit 1;

  if v_user_id is null then
    raise exception 'Aucun ticket avec quota 0 pour exécuter le test.';
  end if;

  insert into public.attempts
    (user_id, subject_id, question_ids, answers, score, total, status, completed_at, created_at)
  select
    v_user_id,
    v_subject_id,
    array[gen_random_uuid()],
    '{}'::jsonb,
    0,
    1,
    'completed',
    now() - interval '4 minutes',
    now() - interval '5 minutes'
  from generate_series(1, 30);

  if not exists (select 1 from auth.users where id = v_user_id) then
    raise exception 'Le compte de test devrait exister avant la purge.';
  end if;

  perform public.purge_completed_accounts();

  if not exists (select 1 from auth.users where id = v_user_id) then
    raise exception 'Le compte ne doit pas être purgé avant 5 minutes.';
  end if;

  update public.attempts
  set completed_at = now() - interval '6 minutes',
      created_at = now() - interval '7 minutes'
  where user_id = v_user_id
    and status = 'completed';

  perform public.purge_completed_accounts();

  if exists (select 1 from auth.users where id = v_user_id) then
    raise exception 'Le compte aurait dû être purgé après 5 minutes.';
  end if;

  raise notice 'purge_5min: OK';
end $$;

rollback;
