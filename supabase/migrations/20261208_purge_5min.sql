-- ---------------------------------------------------------------------------
-- Purge des comptes terminés : délai réduit de 10 à 5 minutes
-- ---------------------------------------------------------------------------
-- La garde "aucune série ou partie MEDGAME in_progress" reste inchangée.
-- Seule la fenêtre d'inactivité après la dernière activité réelle passe à
-- 5 minutes. Le cron existant continue d'appeler la fonction chaque minute.
--
-- Aucune donnée existante n'est modifiée par cette migration.
-- ---------------------------------------------------------------------------

create or replace function public.purge_completed_accounts()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rec record;
  v_data record;
  v_last_activity timestamptz;
  v_deleted integer := 0;
begin
  for v_rec in
    select t.user_id, t.code
    from public.tickets t
    where public.series_quota_used(t.user_id) >= 30
  loop
    -- Ne jamais purger un compte qui a encore une série ou une partie ouverte.
    if public.has_active_series_work(v_rec.user_id) then
      continue;
    end if;

    select * into v_data from public.completed_ticket_data(v_rec.user_id);

    -- Dernière activité réelle du cycle : fin du résumé, fin d'une tentative
    -- Pres Concours, fin d'une consommation MEDGAME, sinon début du cycle.
    -- `created_at` seul ne suffit pas : il est fixé au lancement de la série.
    select greatest(
      coalesce(v_data.completed_at, '-infinity'::timestamptz),
      coalesce(
        (
          select max(coalesce(a.completed_at, a.created_at))
          from public.attempts a
          where a.user_id = v_rec.user_id
        ),
        '-infinity'::timestamptz
      ),
      coalesce(
        (
          select max(coalesce(r.ended_at, r.last_activity_at, s.created_at))
          from public.series_consumptions s
          left join public.medgame_runs r on r.id = s.run_id
          where s.user_id = v_rec.user_id
            and s.archived_at is null
        ),
        '-infinity'::timestamptz
      ),
      coalesce(v_data.started_at, '-infinity'::timestamptz)
    ) into v_last_activity;

    if v_last_activity < now() - interval '5 minutes' then
      if public.finalize_completed_account_internal(v_rec.user_id, v_rec.code) then
        v_deleted := v_deleted + 1;
      end if;
    end if;
  end loop;
  return v_deleted;
end;
$$;

revoke all on function public.purge_completed_accounts() from public, anon, authenticated;
