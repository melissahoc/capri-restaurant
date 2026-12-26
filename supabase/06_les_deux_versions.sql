-- La version complète (nom, téléphone, adresse) marche à côté de la version avec numéro.
-- À exécuter après 05_numero.sql. Peut être relancé sans effet.
begin;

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
  v_missing text; v_sub integer;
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
  if v_mode = 'emporter' then v_addr := ''; end if;
  if v_mode = 'livraison' and length(v_addr) not between 5 and 200 then raise exception 'Précisez votre adresse de livraison.' using errcode = 'P0001'; end if;
  if length(v_note) > 300 then raise exception 'Votre instruction est trop longue (300 caractères maximum).' using errcode = 'P0001'; end if;

  select * into s from public.settings;
  if not s.orders_open then raise exception 'Les commandes en ligne sont suspendues pour le moment. Appelez le 0773 19 12 33.' using errcode = 'P0001'; end if;
  if not private.is_open(now()) then raise exception 'Le restaurant est fermé en ce moment. Vous pourrez commander pendant les horaires d''ouverture.' using errcode = 'P0001'; end if;

  -- Limites contre les abus. Le seuil par adresse IP est large : les réseaux mobiles la partagent.
  -- cf-connecting-ip est écrit par Cloudflare, devant Supabase ; le début de x-forwarded-for peut être inventé par le client.
  v_headers := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  v_ip := trim(coalesce(nullif(v_headers->>'cf-connecting-ip', ''), split_part(coalesce(v_headers->>'x-forwarded-for', ''), ',', 1)));
  if v_ip <> '' then
    delete from private.attempts where at < now() - interval '1 day';
    if (select count(*) from private.attempts where ip = v_ip and at > now() - interval '10 minutes') >= 20 then
      raise exception 'Trop de demandes à la suite. Réessayez dans quelques minutes ou appelez le 0773 19 12 33.' using errcode = 'P0001';
    end if;
    insert into private.attempts (ip) values (v_ip);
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

  insert into public.orders (client_key, prenom, nom, tel, addr, note, mode, subtotal, delivery_fee)
  values (v_key, v_prenom, v_nom, v_tel, v_addr, v_note, v_mode, v_sub,
          case when v_mode = 'livraison' then s.delivery_fee else 0 end)
  returning * into o;
  insert into public.order_items (order_id, product_id, name, unit_price, qty)
  select o.id, pr.id, pr.name, pr.price, i.qty
  from private.parse_items(p->'items') i join public.products pr on pr.id = i.product_id;
  perform private.log_event(o.id, 'Demande reçue');
  return jsonb_build_object('id', o.id, 'number', o.number, 'total', o.total);
end $$;

create or replace function public.create_order_complete(p jsonb) returns jsonb
language sql set search_path = '' as 'select private.create_order_complete(p)';
revoke execute on function private.create_order_complete(jsonb), public.create_order_complete(jsonb) from public;
grant execute on function private.create_order_complete(jsonb), public.create_order_complete(jsonb) to anon, authenticated;

commit;
