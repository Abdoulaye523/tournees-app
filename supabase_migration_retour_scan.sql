-- Réception automatique des retours : un colis « en attente de retour » scanné dans Superflash est accusé réceptionné,
-- et sa tournée passe « revenue » dès que tous ses colis à retourner le sont (même règle que retourSync.js).
-- Fonction (et non mise à jour directe) car les opérateurs n'ont pas accès à la table return_labels.
-- Le code doit être exact : le BP livré « X » d'une livraison contre reprise ne réceptionne pas sa reprise « 7X ».
create or replace function public.receptionner_retour(p_barcode text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_now timestamptz := now();
  v_colis integer := 0;
  v_tournees jsonb := '[]'::jsonb;
  r record;
  v_tour uuid;
begin
  if coalesce(public.my_active_role(), '') not in ('admin', 'operator') or not public.mfa_ok() then
    raise exception 'Accès refusé';
  end if;
  -- Deux derniers colis d'une tournée scannés en même temps : l'un attend l'autre, sinon aucun ne verrait la tournée complète
  perform pg_advisory_xact_lock(hashtext('receptionner_retour'));

  for r in
    with maj as (
      update public.return_labels
         set received_at = v_now, received_by = auth.uid()
       where barcode = trim(p_barcode) and received_at is null and reflex_recv_status is distinct from 'livre'
      returning task_date, tour_code
    )
    select task_date, tour_code, count(*)::int as n from maj group by 1, 2
  loop
    v_colis := v_colis + r.n;
    continue when r.tour_code is null;
    continue when exists (
      select 1 from public.return_labels l
       where l.task_date = r.task_date and l.tour_code = r.tour_code
         and l.received_at is null and l.reflex_recv_status is distinct from 'livre');
    update public.tours set heure_retour = v_now, status = 'completed'
     where heure_retour is null and id = (
       select t.id from public.tours t
         join public.delivery_dates d on d.id = t.delivery_date_id
         left join public.tours_references tr on tr.id = t.reference_id
        where d.delivery_date = r.task_date and coalesce(tr.name, t.name) = r.tour_code
        limit 1)
    returning id into v_tour;
    if found then v_tournees := v_tournees || jsonb_build_object('code', r.tour_code, 'date', r.task_date); end if;
  end loop;

  return jsonb_build_object('colis', v_colis, 'tournees', v_tournees);
end $$;
revoke all on function public.receptionner_retour(text) from public, anon;
grant execute on function public.receptionner_retour(text) to authenticated;
