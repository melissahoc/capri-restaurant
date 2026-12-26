-- Capri et Amarenas : deux lieux, un seul logiciel. À exécuter une seule fois, après 01_base.sql et 02_carte.sql.
-- Ajoute le lieu de chaque produit, la carte propre à Amarenas, les horaires modifiables et une correction de sécurité.
begin;

-- ---------- Lieu de sortie et carte ----------
alter table public.products add column place text not null default 'capri' check (place in ('capri','amarenas'));
alter table public.products drop constraint products_category_check;
update public.products set place = 'amarenas', category = case
    when name like 'Yaourt%' or name like 'Sundae%' then 'yaourts'
    when name ~ '^(Crêpe|Gaufre|Fondant|Tiramisu)' then 'douceurs' else 'glaces' end
  where category = 'glacier';
alter table public.products add constraint products_category_check check (
  (place = 'capri' and category in ('entrees','pizzas','pates','plats','grillades','sauces','desserts','boissons')) or
  (place = 'amarenas' and category in ('glaces','yaourts','douceurs','boissons')));

update public.products set name = trim(replace(name, '(Glacier)', '')) where name like '%(Glacier)%';
update public.products set name = 'Glace Amarenas' where name = 'Glace Amarénas';
update public.products set price = 350 where name = 'Coupe Médium';
update public.products set price = 500 where name = 'Coupe GM';
-- Du plus petit au plus grand, comme sur la carte papier.
update public.products p set sort = v.sort from (values
  ('Coupe PM',100),('Coupe PM Style',101),('Coupe Médium',102),('Coupe Médium Style',103),('Coupe GM',104),('Coupe GM Style',105),
  ('Sorbet au Citron',106),('Chocolat Liégeois',107),('Banana Split',108),('Hérisson',109),('Glace Amarenas',110),
  ('Yaourt PM',121),('Yaourt Médium',122),('Yaourt GM',123),('Yaourt aux Fruits',124),('Sundae PM',125),('Sundae Médium',126),('Sundae GM',127),
  ('Fondant au Chocolat',131),('Tiramisu',132),('Gaufre aux Fruits',137),('Crêpe Maison',139),('Crêpe aux Fruits',140),('Crêpe Croustillante',141)
) v(name, sort) where p.name = v.name and p.place = 'amarenas';

insert into public.products (place, category, id, name, price, sort) values
  ('capri','desserts','patisserie-du-jour','Pâtisserie du Jour',500,0),
  ('amarenas','glaces','ama-granite','Granité',400,120),
  ('amarenas','douceurs','ama-patisserie-du-jour','Pâtisserie du Jour',450,130),
  ('amarenas','douceurs','ama-creme-renversee','Crème Renversée',350,133),
  ('amarenas','douceurs','ama-creme-brulee','Crème Brûlée',350,134),
  ('amarenas','douceurs','ama-mousse-au-chocolat','Mousse au Chocolat',350,135),
  ('amarenas','douceurs','ama-crepe-nutella','Crêpe Nutella',350,136),
  ('amarenas','douceurs','ama-gaufre-au-nutella','Gaufre au Nutella',400,138),
  ('amarenas','boissons','ama-eau-pm','Eau PM',60,150),
  ('amarenas','boissons','ama-eau-gm','Eau GM',90,151),
  ('amarenas','boissons','ama-boisson-gazeuse-pm','Boisson Gazeuse PM',150,152),
  ('amarenas','boissons','ama-boisson-gazeuse-gm','Boisson Gazeuse GM',250,153),
  ('amarenas','boissons','ama-jus-pm','Jus PM',150,154),
  ('amarenas','boissons','ama-jus-gm','Jus GM',250,155),
  ('amarenas','boissons','ama-canette-soda','Canette Soda',150,156),
  ('amarenas','boissons','ama-canette-importation','Canette Importation',600,157),
  ('amarenas','boissons','ama-jus-presse','Jus Pressé',350,158),
  ('amarenas','boissons','ama-mojito','Mojito',400,159),
  ('amarenas','boissons','ama-jus-cocktail-maison','Jus Cocktail Maison',300,160),
  ('amarenas','boissons','ama-kibana','Kibana',400,161);

-- Les plats d'une commande indiquent leur lieu de sortie, Capri en premier.
create or replace function private.items_json(p_order uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('product_id', i.product_id, 'name', i.name,
    'unit_price', i.unit_price, 'qty', i.qty, 'place', p.place) order by p.place desc, p.category, p.sort), '[]')
  from public.order_items i join public.products p on p.id = i.product_id
  where i.order_id = p_order
$$;

-- ---------- Horaires ----------
create or replace function private.get_menu() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'delivery_fee', s.delivery_fee, 'orders_open', s.orders_open, 'in_hours', private.is_open(now()), 'hours', s.hours,
    'products', (select coalesce(jsonb_agg(to_jsonb(p) order by p.place desc, p.sort), '[]') from public.products p))
  from public.settings s
$$;

-- p_hours : clé = jour (0 = dimanche … 6 = samedi), valeur = ["11:30","22:00"] ; jour absent = fermé.
create function private.admin_set_hours(p_hours jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare d record;
begin
  perform private.require_staff(true);
  if jsonb_typeof(p_hours) is distinct from 'object' then
    raise exception 'Horaires invalides.' using errcode = 'P0001';
  end if;
  for d in select key, value from jsonb_each(p_hours) loop
    if d.key !~ '^[0-6]$' or jsonb_typeof(d.value) <> 'array' or jsonb_array_length(d.value) <> 2
       or coalesce(d.value->>0, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
       or coalesce(d.value->>1, '') !~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$' then
      raise exception 'Horaires invalides.' using errcode = 'P0001';
    end if;
    if (d.value->>0)::time >= (d.value->>1)::time then
      raise exception 'L''heure de fermeture doit être après l''heure d''ouverture.' using errcode = 'P0001';
    end if;
  end loop;
  update public.settings set hours = p_hours where id;
end $$;
create function public.admin_set_hours(p_hours jsonb) returns void language sql set search_path = '' as 'select private.admin_set_hours(p_hours)';
revoke execute on function private.admin_set_hours(jsonb), public.admin_set_hours(jsonb) from public, anon, authenticated;
grant execute on function private.admin_set_hours(jsonb), public.admin_set_hours(jsonb) to authenticated;

-- ---------- Limite anti-abus : adresse du client non falsifiable ----------
create or replace function private.create_order(p jsonb) returns jsonb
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

commit;
