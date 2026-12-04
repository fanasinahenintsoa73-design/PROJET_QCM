-- ---------------------------------------------------------------------------
-- Purge : ne jamais supprimer un compte pendant une série encore ouverte
-- ---------------------------------------------------------------------------
-- Le quota de 30 séries inclut volontairement les séries abandonnées. En
-- revanche, une tentative Pres Concours ou une partie MEDGAME encore
-- `in_progress` ne doit jamais rendre le compte supprimable : sinon une 30e
-- série qui dure plus de 10 minutes peut être détruite pendant que l'étudiant
-- répond.
--
-- Cette migration ne touche à aucune donnée existante. Elle remplace seulement
-- les deux fonctions de purge et ajoute un helper de lecture.
-- ---------------------------------------------------------------------------

-- Vrai si l'utilisateur a encore un travail de série ouvert. Les séries
-- abandonnées ne sont pas concernées : elles ont le statut `abandoned`.
create or replace function public.has_active_series_work(p_user_id uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select
    exists (
      select 1
      from public.attempts a
      where a.user_id = p_user_id
        and a.status = 'in_progress'
    )
    or exists (
      select 1
      from public.medgame_runs r
      where r.user_id = p_user_id
        and r.status = 'in_progress'
    );
$$;

revoke all on function public.has_active_series_work(uuid) from public, anon, authenticated;

create or replace function public.finalize_completed_account_internal(
  p_user_id uuid, p_code text
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_data record;
begin
  -- Le quota inclut les séries abandonnées : c'est le critère de fin de cycle.
  if public.series_quota_used(p_user_id) < 30 then
    return false;
  end if;

  -- Une série ou une partie MEDGAME encore ouverte interdit la suppression,
  -- y compris depuis la déconnexion ou depuis une suppression manuelle.
  if public.has_active_series_work(p_user_id) then
    return false;
  end if;

  select * into v_data from public.completed_ticket_data(p_user_id);

  insert into public.completed_ticket_history (
    ticket_code, student_label, started_at, completed_at, series_summary, average
  ) values (
    p_code, p_code, v_data.started_at, v_data.completed_at, v_data.summary, v_data.average
  )
  on conflict (ticket_code, completed_at) do nothing;

  delete from auth.users where id = p_user_id;
  return true;
end;
$$;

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

    if v_last_activity < now() - interval '10 minutes' then
      if public.finalize_completed_account_internal(v_rec.user_id, v_rec.code) then
        v_deleted := v_deleted + 1;
      end if;
    end if;
  end loop;
  return v_deleted;
end;
$$;

revoke all on function public.finalize_completed_account_internal(uuid, text) from public, anon, authenticated;
revoke all on function public.purge_completed_accounts() from public, anon, authenticated;

-- Le cron existant appelle déjà public.purge_completed_accounts() chaque
-- minute ; aucune replanification n'est nécessaire.
