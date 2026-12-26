-- Deux tarifs de livraison : Tizi Ouzou ville (300 DA) et alentours (500 DA).
-- À exécuter après 08_limite_et_sauvegarde.sql. Peut être relancé sans effet. Ne touche à aucune commande existante.
begin;

alter table public.settings add column if not exists delivery_fee_far integer not null default 500 check (delivery_fee_far >= 0);
alter table public.orders add column if not exists zone text not null default '' check (zone in ('','ville','alentours'));

create or replace function private.get_menu() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'delivery_fee', s.delivery_fee, 'delivery_fee_far', s.delivery_fee_far, 'orders_open', s.orders_open, 'in_hours', private.is_open(now()), 'hours', s.hours,
    'products', (select coalesce(jsonb_agg(to_jsonb(p) order by p.place desc, p.sort), '[]') from public.products p))
  from public.settings s
$$;

create or replace function private.create_order_complete(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s public.settings; o public.orders;
  v_key uuid; v_ip text; v_headers json;
  v_prenom text := regexp_replace(trim(coalesce(p->>'prenom','')), '\s+', ' ', 'g');
  v_nom text := regexp_replace(trim(coalesce(p->>'nom','')), '\s+', ' ', 'g');
  v_tel text := regexp_replace(coalesce(p->>'tel',''), '\D', '', 'g');
  v_mode text := coalesce(p->>'mode','');
  v_addr text := trim(coalesce(p->>'addr',''));
  v_note text := trim(coalesce(p->>'note',''));
  v_zone text := coalesce(nullif(p->>'zone',''), 'ville');
  v_lat numeric; v_lng numeric; v_missing text; v_sub integer;
begin
  begin v_key := (p->>'client_key')::uuid; exception when others then v_key := null; end;
  if v_key is null then raise exception 'Demande invalide, rechargez la page.' using errcode = 'P0001'; end if;

  -- Même envoi répété (double clic, coupure réseau) : on renvoie la commande déjà créée.
  perform pg_advisory_xact_lock(hashtextextended(v_key::text, 1));
  select * into o from public.orders where client_key = v_key;
  if found then return jsonb_build_object('id', o.id, 'number', o.number, 'total', o.total); end if;

  if length(v_prenom) not between 2 and 60 then raise exception 'Indiquez votre prénom.' using errcode = 'P0001'; end if;
  if length(v_nom) > 60 then raise exception 'Le nom est trop long.' using errcode = 'P0001'; end if;
  if v_tel !~ '^0[5-7][0-9]{8}$' then raise exception 'Numéro de téléphone invalide.' using errcode = 'P0001'; end if;
  if v_mode not in ('livraison','emporter') then raise exception 'Choisissez livraison ou à emporter.' using errcode = 'P0001'; end if;
  -- Position donnée par le téléphone du client, s'il l'a acceptée : utile seulement pour livrer.
  if v_mode = 'livraison' and jsonb_typeof(p->'lat') = 'number' and jsonb_typeof(p->'lng') = 'number' then
    v_lat := round((p->>'lat')::numeric, 6); v_lng := round((p->>'lng')::numeric, 6);
    if abs(v_lat) > 90 or abs(v_lng) > 180 then raise exception 'Position invalide. Écrivez votre adresse.' using errcode = 'P0001'; end if;
  end if;
  if v_zone not in ('ville','alentours') then raise exception 'Choisissez la zone de livraison.' using errcode = 'P0001'; end if;
  if v_mode = 'emporter' then v_addr := ''; v_zone := ''; end if;
  if length(v_addr) > 200 then raise exception 'L''adresse est trop longue.' using errcode = 'P0001'; end if;
  if v_mode = 'livraison' and v_lat is null and length(v_addr) < 5 then raise exception 'Écrivez votre adresse ou partagez votre position.' using errcode = 'P0001'; end if;
  if length(v_note) > 300 then raise exception 'Votre instruction est trop longue (300 caractères maximum).' using errcode = 'P0001'; end if;

  select * into s from public.settings;
  if not s.orders_open then raise exception 'Les commandes en ligne sont suspendues pour le moment. Appelez le 0773 19 12 33.' using errcode = 'P0001'; end if;
  if not private.is_open(now()) then raise exception 'Le restaurant est fermé en ce moment. Vous pourrez commander pendant les horaires d''ouverture.' using errcode = 'P0001'; end if;

  -- Limites contre les abus. Le seuil par adresse IP est large : les réseaux mobiles la partagent.
  -- cf-connecting-ip est écrit par Cloudflare, devant Supabase ; le début de x-forwarded-for peut être inventé par le client.
  v_headers := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  v_ip := trim(coalesce(nullif(v_headers->>'cf-connecting-ip', ''), split_part(coalesce(v_headers->>'x-forwarded-for', ''), ',', 1)));
  if v_ip <> '' then
    perform pg_advisory_xact_lock(hashtextextended(v_ip, 3));
    delete from private.attempts where at < now() - interval '1 day';
    -- Ne comptent que les demandes pas encore acceptées par le restaurant : une salle pleine
    -- sur le même Wi-Fi peut commander, une rafale de fausses commandes est arrêtée.
    if exists (select 1 from private.attempts t left join public.orders x on x.id = t.order_id
      where t.ip = v_ip and t.at > now() - interval '1 hour' and (t.order_id is null or x.status in ('nouveau','annulee'))
      having count(*) filter (where t.at > now() - interval '10 minutes') >= 40 or count(*) >= 80) then
      raise exception 'Trop de demandes à la suite. Réessayez dans quelques minutes ou appelez le 0773 19 12 33.' using errcode = 'P0001';
    end if;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_tel, 2));
  if exists (select 1 from public.blocked_phones where tel = v_tel) then
    raise exception 'Commande en ligne impossible avec ce numéro. Appelez le 0773 19 12 33.' using errcode = 'P0001';
  end if;
  if (select count(*) from public.orders where tel = v_tel and status = 'nouveau') >= 2 then
    raise exception 'Vous avez déjà des demandes en attente. Le restaurant va vous appeler.' using errcode = 'P0001';
  end if;

  if exists (select 1 from private.parse_items(p->'items') i where i.qty not between 1 and 20) then
    raise exception 'Quantité limitée à 20 par plat. Pour une grande commande, appelez le 0773 19 12 33.' using errcode = 'P0001';
  end if;
  select string_agg(coalesce(pr.name, 'un plat retiré de la carte'), ', ') into v_missing
  from private.parse_items(p->'items') i left join public.products pr on pr.id = i.product_id
  where pr.id is null or not pr.available;
  if v_missing is not null then
    raise exception 'Plus disponible : %. Retirez-le de votre panier pour continuer.', v_missing using errcode = 'P0001', hint = 'menu';
  end if;

  select sum(pr.price * i.qty) into v_sub
  from private.parse_items(p->'items') i join public.products pr on pr.id = i.product_id;

  insert into public.orders (client_key, prenom, nom, tel, addr, lat, lng, note, mode, zone, subtotal, delivery_fee)
  values (v_key, v_prenom, v_nom, v_tel, v_addr, v_lat, v_lng, v_note, v_mode, v_zone, v_sub,
          case when v_mode = 'emporter' then 0 when v_zone = 'alentours' then s.delivery_fee_far else s.delivery_fee end)
  returning * into o;
  insert into public.order_items (order_id, product_id, name, unit_price, qty)
  select o.id, pr.id, pr.name, pr.price, i.qty
  from private.parse_items(p->'items') i join public.products pr on pr.id = i.product_id;
  if v_ip <> '' then insert into private.attempts (ip, order_id) values (v_ip, o.id); end if;
  perform private.log_event(o.id, 'Demande reçue');
  return jsonb_build_object('id', o.id, 'number', o.number, 'total', o.total);
end $$;

-- Le restaurant peut corriger la zone au téléphone ; le tarif suit.
create or replace function private.admin_edit_order(p_id uuid, p_from text, p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders := private.lock_order(p_id, p_from);
  v_mode text := p->>'mode'; v_addr text := trim(coalesce(p->>'addr','')); v_note text := trim(coalesce(p->>'note',''));
  v_zone text := coalesce(nullif(p->>'zone',''), nullif(o.zone,''), 'ville'); v_fee integer;
begin
  if o.status not in ('nouveau','en_preparation') then
    raise exception 'Cette commande ne peut plus être modifiée.' using errcode = 'P0001';
  end if;
  if v_mode is null or v_mode not in ('livraison','emporter') then raise exception 'Choisissez livraison ou à emporter.' using errcode = 'P0001'; end if;
  if v_zone not in ('ville','alentours') then raise exception 'Choisissez la zone de livraison.' using errcode = 'P0001'; end if;
  if length(v_addr) > 200 or (v_mode = 'livraison' and o.lat is null and length(v_addr) < 5) then raise exception 'Précisez l''adresse de livraison.' using errcode = 'P0001'; end if;
  if length(v_note) > 300 then raise exception 'Instruction trop longue.' using errcode = 'P0001'; end if;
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
  v_fee := case when v_mode = 'emporter' then 0 when o.mode = 'livraison' and v_zone = coalesce(nullif(o.zone,''), 'ville') then o.delivery_fee
    else (select case when v_zone = 'alentours' then delivery_fee_far else delivery_fee end from public.settings) end;
  update public.orders set mode = v_mode, zone = case when v_mode = 'livraison' then v_zone else '' end, addr = case when v_mode = 'livraison' then v_addr else '' end, note = v_note,
    lat = case when v_mode = 'livraison' then o.lat end, lng = case when v_mode = 'livraison' then o.lng end,
    delivery_fee = v_fee, updated_at = now(),
    subtotal = (select sum(unit_price * qty) from public.order_items where order_id = p_id) where id = p_id;
  perform private.log_event(p_id, 'Commande modifiée avec le client');
end $$;

commit;
