-- Capri & Amarenas : base des commandes. À exécuter une seule fois dans Supabase > SQL Editor.
begin;

create schema if not exists private;

-- ---------- Tables ----------
create table public.staff (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'personnel' check (role in ('responsable','personnel'))
);

create table public.settings (
  id boolean primary key default true check (id),
  delivery_fee integer not null default 300 check (delivery_fee >= 0),
  orders_open boolean not null default true,
  -- Clé = jour (0 = dimanche … 5 = vendredi) ; jour absent = fermé.
  hours jsonb not null default '{"0":["11:30","22:00"],"1":["11:30","22:00"],"2":["11:30","22:00"],"3":["11:30","22:00"],"4":["11:30","22:00"],"6":["11:30","22:00"]}'
);
insert into public.settings default values;

create table public.products (
  id text primary key,
  category text not null check (category in ('entrees','pizzas','pates','plats','grillades','sauces','desserts','glacier','boissons')),
  name text not null,
  description text not null default '',
  price integer not null check (price > 0),
  image text not null default '',
  available boolean not null default true,
  sort integer not null default 0
);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  number bigint generated always as identity (start with 101) unique,
  client_key uuid not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  prenom text not null,
  nom text not null default '',
  tel text not null check (tel ~ '^0[5-7][0-9]{8}$'),
  addr text not null default '',
  note text not null default '',
  mode text not null check (mode in ('livraison','emporter')),
  status text not null default 'nouveau'
    check (status in ('nouveau','en_preparation','prete','en_livraison','livree','annulee')),
  cancel_reason text not null default '',
  subtotal integer not null check (subtotal >= 0),
  delivery_fee integer not null check (delivery_fee >= 0),
  total integer generated always as (subtotal + delivery_fee) stored,
  missed_calls integer not null default 0,
  last_call_at timestamptz
);
create index orders_status_idx on public.orders (status, created_at);
create index orders_created_idx on public.orders (created_at);
create index orders_tel_idx on public.orders (tel);

create table public.order_items (
  order_id uuid not null references public.orders(id) on delete cascade,
  product_id text not null references public.products(id),
  name text not null,
  unit_price integer not null check (unit_price > 0),
  qty integer not null check (qty between 1 and 50),
  primary key (order_id, product_id)
);

create table public.order_events (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.orders(id) on delete cascade,
  at timestamptz not null default now(),
  label text not null,
  user_id uuid
);
create index order_events_order_idx on public.order_events (order_id, at);

create table public.blocked_phones (
  tel text primary key,
  created_at timestamptz not null default now()
);

create table private.attempts (ip text not null, at timestamptz not null default now());
create index attempts_idx on private.attempts (ip, at);

-- ---------- Accès aux tables : fermé par défaut ----------
alter table public.staff enable row level security;
alter table public.settings enable row level security;
alter table public.products enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.order_events enable row level security;
alter table public.blocked_phones enable row level security;
alter table private.attempts enable row level security;
revoke all on public.staff, public.settings, public.products, public.orders,
  public.order_items, public.order_events, public.blocked_phones from public, anon, authenticated;

-- ---------- Outils internes ----------
create function private.staff_role() returns text
language sql stable security definer set search_path = '' as $$
  select role from public.staff where user_id = (select auth.uid())
$$;

create function private.require_staff(p_manager boolean default false) returns void
language plpgsql stable security definer set search_path = '' as $$
declare r text := private.staff_role();
begin
  if r is null then
    raise exception 'Accès réservé au personnel.' using errcode = '42501';
  end if;
  if p_manager and r <> 'responsable' then
    raise exception 'Action réservée au responsable.' using errcode = 'P0001';
  end if;
end $$;

create function private.is_open(p_at timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select (p_at at time zone 'Africa/Algiers')::time >= (h->>0)::time
       and (p_at at time zone 'Africa/Algiers')::time <  (h->>1)::time
    from (select hours -> extract(dow from p_at at time zone 'Africa/Algiers')::int::text as h
          from public.settings) s
    where jsonb_typeof(h) = 'array'), false)
$$;

create function private.log_event(p_order uuid, p_label text) returns void
language sql security definer set search_path = '' as $$
  insert into public.order_events (order_id, label, user_id) values (p_order, p_label, (select auth.uid()))
$$;

create function private.items_json(p_order uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('product_id', i.product_id, 'name', i.name,
    'unit_price', i.unit_price, 'qty', i.qty) order by p.category, p.sort), '[]')
  from public.order_items i join public.products p on p.id = i.product_id
  where i.order_id = p_order
$$;

-- Vérifie une liste [{"id": "...", "qty": 2}] et regroupe les doublons.
create function private.parse_items(p_items jsonb) returns table (product_id text, qty integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Le panier est vide.' using errcode = 'P0001';
  end if;
  if jsonb_array_length(p_items) > 60 or exists (
    select 1 from jsonb_array_elements(p_items) e
    where jsonb_typeof(e) <> 'object' or coalesce(e->>'id','') = '' or coalesce(e->>'qty','') !~ '^[0-9]{1,2}$'
  ) then
    raise exception 'Le panier contient une quantité invalide.' using errcode = 'P0001';
  end if;
  return query select e->>'id', sum((e->>'qty')::int)::int from jsonb_array_elements(p_items) e group by 1;
end $$;

-- ---------- Client ----------
create function private.get_menu() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'delivery_fee', s.delivery_fee, 'orders_open', s.orders_open, 'in_hours', private.is_open(now()),
    'products', (select coalesce(jsonb_agg(to_jsonb(p) order by p.category, p.sort), '[]') from public.products p))
  from public.settings s
$$;

create function private.create_order(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s public.settings; o public.orders;
  v_key uuid; v_ip text;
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
  v_ip := trim(split_part(coalesce(nullif(current_setting('request.headers', true),'')::json->>'x-forwarded-for',''), ',', 1));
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

create function private.track_order(p_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('number', o.number, 'status', o.status, 'mode', o.mode, 'created_at', o.created_at,
    'subtotal', o.subtotal, 'delivery_fee', o.delivery_fee, 'total', o.total,
    'missed_calls', o.missed_calls, 'cancel_reason', o.cancel_reason, 'items', private.items_json(o.id))
  from public.orders o where o.id = p_id
$$;

-- ---------- Personnel ----------
create function private.admin_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_staff();
  return (select jsonb_build_object('role', private.staff_role(), 'menu', private.get_menu(),
    'blocked', (select coalesce(jsonb_agg(tel order by created_at desc), '[]') from public.blocked_phones)));
end $$;

-- p_from / p_to vides : commandes en cours. Sinon : historique entre deux dates (incluses).
create function private.admin_orders(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_staff();
  return (
    with sel as (
      select o.* from public.orders o
      where case when p_from is null then o.status not in ('livree','annulee')
        else (o.created_at at time zone 'Africa/Algiers')::date between p_from and coalesce(p_to, p_from) end)
    select jsonb_build_object(
      'count', (select count(*) from sel),
      'delivered', (select count(*) from sel where status = 'livree'),
      'revenue', (select coalesce(sum(total), 0) from sel where status = 'livree'),
      'orders', coalesce((select jsonb_agg(to_jsonb(l) - 'client_key' || jsonb_build_object(
          'items', private.items_json(l.id),
          'events', (select jsonb_agg(jsonb_build_object('at', e.at, 'label', e.label) order by e.id) from public.order_events e where e.order_id = l.id),
          'bad_orders', (select count(*) from public.orders b where b.tel = l.tel and b.id <> l.id
             and b.cancel_reason in ('pas_de_reponse','fausse_commande')))
          order by l.created_at)
        from (select * from sel order by created_at desc limit 500) l), '[]')));
end $$;

create function private.lock_order(p_id uuid, p_status text) returns public.orders
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  perform private.require_staff();
  select * into o from public.orders where id = p_id for update;
  if not found then raise exception 'Commande introuvable.' using errcode = 'P0001'; end if;
  if o.status is distinct from p_status then
    raise exception 'Cette commande vient d''être modifiée sur un autre appareil.' using errcode = 'P0001';
  end if;
  return o;
end $$;

create function private.admin_set_status(p_id uuid, p_from text, p_to text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders := private.lock_order(p_id, p_from);
begin
  if not (case o.status
      when 'nouveau' then p_to in ('en_preparation','annulee')
      when 'en_preparation' then p_to in ('prete','annulee')
      when 'prete' then p_to = 'annulee' or p_to = case o.mode when 'livraison' then 'en_livraison' else 'livree' end
      when 'en_livraison' then p_to in ('livree','annulee')
      else false end) then
    raise exception 'Ce changement de statut n''est pas possible.' using errcode = 'P0001';
  end if;
  if p_to = 'annulee' and coalesce(p_reason,'') not in ('pas_de_reponse','client_annule','fausse_commande','autre') then
    raise exception 'Choisissez un motif d''annulation.' using errcode = 'P0001';
  end if;
  update public.orders set status = p_to, updated_at = now(),
    cancel_reason = case when p_to = 'annulee' then p_reason else '' end where id = p_id;
  perform private.log_event(p_id, case p_to
    when 'en_preparation' then 'Confirmée par téléphone, en préparation' when 'prete' then 'Prête'
    when 'en_livraison' then 'Partie en livraison'
    when 'livree' then case o.mode when 'livraison' then 'Livrée' else 'Récupérée' end
    else 'Annulée : ' || case p_reason when 'pas_de_reponse' then 'pas de réponse' when 'client_annule' then 'à la demande du client'
      when 'fausse_commande' then 'fausse commande' else 'autre motif' end end);
end $$;

create function private.admin_missed_call(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.lock_order(p_id, 'nouveau');
  update public.orders set missed_calls = missed_calls + 1, last_call_at = now(), updated_at = now() where id = p_id;
  perform private.log_event(p_id, 'Appel sans réponse');
end $$;

-- Un plat déjà commandé garde son prix ; un plat ajouté prend le prix actuel.
create function private.admin_edit_order(p_id uuid, p_from text, p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders := private.lock_order(p_id, p_from);
  v_mode text := p->>'mode'; v_addr text := trim(coalesce(p->>'addr','')); v_note text := trim(coalesce(p->>'note',''));
  v_fee integer;
begin
  if o.status not in ('nouveau','en_preparation') then
    raise exception 'Cette commande ne peut plus être modifiée.' using errcode = 'P0001';
  end if;
  if v_mode is null or v_mode not in ('livraison','emporter') then raise exception 'Choisissez livraison ou à emporter.' using errcode = 'P0001'; end if;
  if v_mode = 'livraison' and length(v_addr) not between 5 and 200 then raise exception 'Précisez l''adresse de livraison.' using errcode = 'P0001'; end if;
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
  v_fee := case when v_mode = 'emporter' then 0 when o.mode = 'livraison' then o.delivery_fee
    else (select delivery_fee from public.settings) end;
  update public.orders set mode = v_mode, addr = case when v_mode = 'livraison' then v_addr else '' end, note = v_note,
    delivery_fee = v_fee, updated_at = now(),
    subtotal = (select sum(unit_price * qty) from public.order_items where order_id = p_id) where id = p_id;
  perform private.log_event(p_id, 'Commande modifiée avec le client');
end $$;

create function private.admin_set_available(p_product text, p_available boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_staff();
  update public.products set available = p_available where id = p_product;
end $$;

create function private.admin_set_open(p_open boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_staff(true);
  update public.settings set orders_open = p_open where id;
end $$;

create function private.admin_block_phone(p_tel text, p_blocked boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_staff(true);
  if p_blocked then insert into public.blocked_phones (tel) values (p_tel) on conflict do nothing;
  else delete from public.blocked_phones where tel = p_tel; end if;
end $$;

-- ---------- Points d'entrée appelés par le site ----------
create function public.get_menu() returns jsonb language sql stable set search_path = '' as 'select private.get_menu()';
create function public.create_order(p jsonb) returns jsonb language sql set search_path = '' as 'select private.create_order(p)';
create function public.track_order(p_id uuid) returns jsonb language sql stable set search_path = '' as 'select private.track_order(p_id)';
create function public.admin_state() returns jsonb language sql stable set search_path = '' as 'select private.admin_state()';
create function public.admin_orders(p_from date default null, p_to date default null) returns jsonb language sql stable set search_path = '' as 'select private.admin_orders(p_from, p_to)';
create function public.admin_set_status(p_id uuid, p_from text, p_to text, p_reason text default '') returns void language sql set search_path = '' as 'select private.admin_set_status(p_id, p_from, p_to, p_reason)';
create function public.admin_missed_call(p_id uuid) returns void language sql set search_path = '' as 'select private.admin_missed_call(p_id)';
create function public.admin_edit_order(p_id uuid, p_from text, p jsonb) returns void language sql set search_path = '' as 'select private.admin_edit_order(p_id, p_from, p)';
create function public.admin_set_available(p_product text, p_available boolean) returns void language sql set search_path = '' as 'select private.admin_set_available(p_product, p_available)';
create function public.admin_set_open(p_open boolean) returns void language sql set search_path = '' as 'select private.admin_set_open(p_open)';
create function public.admin_block_phone(p_tel text, p_blocked boolean) returns void language sql set search_path = '' as 'select private.admin_block_phone(p_tel, p_blocked)';

-- ---------- Droits d'exécution ----------
revoke all on schema private from public;
grant usage on schema private to anon, authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.get_menu(), private.create_order(jsonb), private.track_order(uuid) to anon, authenticated;
grant execute on function private.staff_role(), private.admin_state(), private.admin_orders(date, date),
  private.admin_set_status(uuid, text, text, text), private.admin_missed_call(uuid), private.admin_edit_order(uuid, text, jsonb),
  private.admin_set_available(text, boolean), private.admin_set_open(boolean), private.admin_block_phone(text, boolean) to authenticated;

revoke execute on function public.get_menu(), public.create_order(jsonb), public.track_order(uuid), public.admin_state(),
  public.admin_orders(date, date), public.admin_set_status(uuid, text, text, text), public.admin_missed_call(uuid),
  public.admin_edit_order(uuid, text, jsonb), public.admin_set_available(text, boolean), public.admin_set_open(boolean),
  public.admin_block_phone(text, boolean) from public, anon, authenticated;
grant execute on function public.get_menu(), public.create_order(jsonb), public.track_order(uuid) to anon, authenticated;
grant execute on function public.admin_state(), public.admin_orders(date, date), public.admin_set_status(uuid, text, text, text),
  public.admin_missed_call(uuid), public.admin_edit_order(uuid, text, jsonb), public.admin_set_available(text, boolean),
  public.admin_set_open(boolean), public.admin_block_phone(text, boolean) to authenticated;

-- ---------- Temps réel : seul le personnel reçoit les changements ----------
grant select on public.orders to authenticated;
create policy "Le personnel lit les commandes" on public.orders for select to authenticated
  using ((select private.staff_role()) is not null);
alter publication supabase_realtime add table public.orders;

commit;
