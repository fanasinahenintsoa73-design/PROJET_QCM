-- ===========================================================================
-- purge_active_guard.sql — test manuel de la garde "série en cours"
-- ===========================================================================
--
-- À exécuter À LA MAIN avec un rôle administrateur, après application de
-- 20261204_purge_active_guard.sql. Le test crée un faux cycle de 30 séries
-- puis annule tout avec ROLLBACK : aucune donnée réelle ne doit rester.
--
-- Scénario :
--   1. quota = 30 + une tentative in_progress ;
--   2. finalize_completed_account_internal doit refuser ;
--   3. la tentative passe en abandoned ;
--   4. finalize doit alors supprimer le compte.
-- ===========================================================================

begin;
set local session_replication_role = replica;

do $$
declare
  v_user_id uuid;
  v_code text;
  v_subject_id uuid;
  v_attempt_id uuid;
  v_result boolean;
  v_count integer;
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
    now() - interval '20 minutes',
    now() - interval '30 minutes'
  from generate_series(1, 30);

  insert into public.attempts
    (user_id, subject_id, question_ids, answers, score, total, status, created_at)
  values
    (v_user_id, v_subject_id, array[gen_random_uuid()], '{}'::jsonb, 0, 1,
     'in_progress', now() - interval '11 minutes')
  returning id into v_attempt_id;

  if not public.has_active_series_work(v_user_id) then
    raise exception 'has_active_series_work aurait dû retourner true.';
  end if;

  v_result := public.finalize_completed_account_internal(v_user_id, v_code);
  if v_result then
    raise exception 'finalize ne doit pas supprimer un compte avec une série en cours.';
  end if;

  select count(*) into v_count from auth.users where id = v_user_id;
  if v_count <> 1 then
    raise exception 'Le compte a été supprimé pendant la série en cours.';
  end if;

  update public.attempts
  set status = 'abandoned', completed_at = now() - interval '20 minutes'
  where id = v_attempt_id;

  v_result := public.finalize_completed_account_internal(v_user_id, v_code);
  if not v_result then
    raise exception 'finalize aurait dû supprimer le compte après abandon.';
  end if;

  select count(*) into v_count from auth.users where id = v_user_id;
  if v_count <> 0 then
    raise exception 'Le compte aurait dû être supprimé après abandon.';
  end if;

  raise notice 'purge_active_guard: OK';
end $$;

rollback;
