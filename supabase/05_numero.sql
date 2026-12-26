-- Version avec numéro : le client ne donne aucune coordonnée, il appelle avec son numéro de commande.
-- Pour revenir à la version complète : retour-version-complete.sql. Peut être relancé sans effet.
begin;

alter table public.orders alter column tel drop not null;
delete from private.attempts; -- les adresses IP ne sont plus gardées

-- Sans appel au bout de 30 minutes, la commande s'annule. Appelée à chaque lecture, sans tâche planifiée.
create or replace function private.expire_orders() returns void
language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  for r in update public.orders set status = 'annulee', cancel_reason = 'expiree', updated_at = now()
    where status = 'nouveau' and tel is null and created_at < now() - interval '30 minutes' returning id
  loop
    insert into public.order_events (order_id, label) values (r.id, 'Annulée : pas d''appel du client');
  end loop;
end $$;
revoke execute on function private.expire_orders() from public;
grant execute on function private.expire_orders() to anon, authenticated; -- ne fait qu'annuler ce qui a expiré

-- Tout ce que le navigateur enverrait en plus (nom, téléphone, adresse, note) est ignoré.
create or replace function private.create_order(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s public.settings; o public.orders;
  v_key uuid; v_mode text := coalesce(p->>'mode',''); v_missing text; v_sub integer;
begin
  begin v_key := (p->>'client_key')::uuid; exception when others then v_key := null; end;
  if v_key is null then raise exception 'Demande invalide, rechargez la page.' using errcode = 'P0001'; end if;

  -- Même envoi répété (double clic, coupure réseau) : on renvoie la commande déjà créée.
  perform pg_advisory_xact_lock(hashtextextended(v_key::text, 1));
  select * into o from public.orders where client_key = v_key;
  if found then return jsonb_build_object('id', o.id, 'number', o.number, 'total', o.total); end if;

  if v_mode not in ('livraison','emporter') then raise exception 'Choisissez livraison ou à emporter.' using errcode = 'P0001'; end if;
  select * into s from public.settings;
  if not s.orders_open then raise exception 'Les commandes en ligne sont suspendues pour le moment. Appelez le 0773 19 12 33.' using errcode = 'P0001'; end if;
  if not private.is_open(now()) then raise exception 'Le restaurant est fermé en ce moment. Vous pourrez commander pendant les horaires d''ouverture.' using errcode = 'P0001'; end if;

  if exists (select 1 from private.parse_items(p->'items') i where i.qty not between 1 and 20) then
    raise exception 'Quantité limitée à 20 par plat. Pour une grande commande, appelez le 0773 19 12 33.' using errcode = 'P0001';
  end if;
  select string_agg(coalesce(pr.name, 'un plat retiré de la carte'), ', ') into v_missing
  from private.parse_items(p->'items') i left join public.products pr on pr.id = i.product_id
  where pr.id is null or not pr.available;
  if v_missing is not null then
    raise exception 'Plus disponible : %. Retirez-le de votre panier pour continuer.', v_missing using errcode = 'P0001', hint = 'menu';
  end if;

  -- Contre les abus, sans identifier personne : 15 commandes au plus peuvent attendre un appel.
  perform pg_advisory_xact_lock(3);
  perform private.expire_orders();
  if (select count(*) from public.orders where status = 'nouveau') >= 15 then
    raise exception 'Beaucoup de commandes attendent en ce moment. Appelez directement le 0773 19 12 33.' using errcode = 'P0001';
  end if;

  select sum(pr.price * i.qty) into v_sub
  from private.parse_items(p->'items') i join public.products pr on pr.id = i.product_id;
  insert into public.orders (client_key, prenom, mode, subtotal, delivery_fee)
  values (v_key, '', v_mode, v_sub, case when v_mode = 'livraison' then s.delivery_fee else 0 end)
  returning * into o;
  insert into public.order_items (order_id, product_id, name, unit_price, qty)
  select o.id, pr.id, pr.name, pr.price, i.qty
  from private.parse_items(p->'items') i join public.products pr on pr.id = i.product_id;
  perform private.log_event(o.id, 'Commande reçue');
  return jsonb_build_object('id', o.id, 'number', o.number, 'total', o.total);
end $$;

-- Au téléphone, seuls les plats et le mode changent : l'adresse se note sur papier.
create or replace function private.admin_edit_order(p_id uuid, p_from text, p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders := private.lock_order(p_id, p_from);
  v_mode text := p->>'mode'; v_fee integer;
begin
  if o.status not in ('nouveau','en_preparation') then
    raise exception 'Cette commande ne peut plus être modifiée.' using errcode = 'P0001';
  end if;
  if v_mode is null or v_mode not in ('livraison','emporter') then raise exception 'Choisissez livraison ou à emporter.' using errcode = 'P0001'; end if;
  if exists (select 1 from private.parse_items(p->'items') i left join public.products pr on pr.id = i.product_id
             where pr.id is null or i.qty not between 1 and 50) then
    raise exception 'Un plat ou une quantité est invalide.' using errcode = 'P0001';
  end if;
  create temp table if not exists new_items (product_id text, name text, unit_price integer, qty integer) on commit drop;
  delete from pg_temp.new_items;
  insert into pg_temp.new_items
  select i.product_id, coalesce(old.name, pr.name), coalesce(old.unit_price, pr.price), i.qty
  from private.parse_items(p->'items') i join public.products pr on pr.id = i.product_id
  left join public.order_items old on old.order_id = p_id and old.product_id = i.product_id;
  delete from public.order_items where order_id = p_id;
  insert into public.order_items (order_id, product_id, name, unit_price, qty)
  select p_id, n.product_id, n.name, n.unit_price, n.qty from pg_temp.new_items n;
  v_fee := case when v_mode = 'emporter' then 0 when o.mode = 'livraison' then o.delivery_fee
    else (select delivery_fee from public.settings) end;
  update public.orders set mode = v_mode, delivery_fee = v_fee, updated_at = now(),
    subtotal = (select sum(unit_price * qty) from public.order_items where order_id = p_id) where id = p_id;
  perform private.log_event(p_id, 'Commande modifiée avec le client');
end $$;

-- Ces deux lectures annulent d'abord les commandes sans appel : elles ne sont donc plus « stable ».
create or replace function public.track_order(p_id uuid) returns jsonb language plpgsql volatile set search_path = '' as
  $$ begin perform private.expire_orders(); return private.track_order(p_id); end $$;
create or replace function public.admin_orders(p_from date default null, p_to date default null) returns jsonb language plpgsql volatile set search_path = '' as
  $$ begin perform private.expire_orders(); return private.admin_orders(p_from, p_to); end $$;
commit;
