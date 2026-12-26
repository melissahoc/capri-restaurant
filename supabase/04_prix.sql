-- Prix modifiables depuis la gestion. À exécuter après 03_deux_lieux.sql ; peut être relancé sans risque.
begin;

-- Les commandes déjà passées gardent leur prix : il est copié dans order_items au moment de la commande.
create or replace function private.admin_set_price(p_product text, p_price integer) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_staff(true);
  if p_price is null or p_price not between 10 and 100000 then
    raise exception 'Le prix doit être compris entre 10 et 100 000 DA.' using errcode = 'P0001';
  end if;
  update public.products set price = p_price where id = p_product;
  if not found then raise exception 'Produit introuvable.' using errcode = 'P0001'; end if;
end $$;
create or replace function public.admin_set_price(p_product text, p_price integer) returns void
language sql set search_path = '' as 'select private.admin_set_price(p_product, p_price)';
revoke execute on function private.admin_set_price(text, integer), public.admin_set_price(text, integer) from public, anon, authenticated;
grant execute on function private.admin_set_price(text, integer), public.admin_set_price(text, integer) to authenticated;

-- Canettes : la carte papier donne deux prix, chacun devient un produit modifiable.
update public.products set name = 'Canette Soda PM' where name = 'Canette Soda';
update public.products set name = 'Canette Importation PM' where id = 'ama-canette-importation';
insert into public.products (place, category, id, name, price, sort) values
  ('capri','boissons','canette-soda-gm','Canette Soda GM',250,200),
  ('amarenas','boissons','ama-canette-soda-gm','Canette Soda GM',250,200),
  ('amarenas','boissons','ama-canette-importation-gm','Canette Importation GM',900,201)
on conflict (id) do nothing;

commit;
