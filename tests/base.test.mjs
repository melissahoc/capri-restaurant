import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { IDS, startDb } from './base-locale.mjs';

const PAR_IP = process.env.VERSION === 'complete' ? 20 : 40;
let db;
before(async () => { db = await startDb(process.env.VERSION || 'finale'); });
after(() => db?.stop());
beforeEach(() => db.pool.query(`truncate public.orders, public.blocked_phones, private.attempts cascade;
  update public.settings set orders_open = true, delivery_fee = 300; update public.products set available = true;
  update public.products set price = 1500 where id = 'pizza-capri'`));

const demande = (x = {}) => ({ client_key: randomUUID(), prenom: 'Amina', nom: '', tel: '0550000000', mode: 'livraison',
  addr: 'Rue du test, Tizi Ouzou', note: '', items: [{ id: 'pizza-capri', qty: 2 }, { id: 'eau-pm', qty: 1 }], ...x });
const commander = async (d, ip) => (await db.as(null, 'select public.create_order($1) r', [d], ip))[0].r;
const admin = async (sql, params, user = IDS.hassan) => (await db.as(user, sql, params))[0];
const statut = (id, de, vers, motif = '', user) => admin('select public.admin_set_status($1,$2,$3,$4)', [id, de, vers, motif], user);
const lire = async id => (await db.pool.query('select * from public.orders where id = $1', [id])).rows[0];

test('le total est calculé par la base, un prix envoyé par le client est ignoré', async () => {
  const c = await commander(demande({ total: 1, items: [{ id: 'pizza-capri', qty: 2, price: 1, unit_price: 1 }] }));
  assert.equal(c.total, 3300);
  assert.equal((await commander(demande({ tel: '0660000000', mode: 'emporter' }))).total, 3060);
});
test('les lignes en double sont regroupées', async () => {
  assert.equal((await commander(demande({ items: [{ id: 'eau-pm', qty: 1 }, { id: 'eau-pm', qty: 2 }] }))).total, 480);
});
test('un envoi répété, même simultané, ne crée qu’une commande', async () => {
  const d = demande();
  const r = await Promise.all([commander(d), commander(d), commander(d)]);
  assert.equal(new Set(r.map(x => x.id)).size, 1);
  assert.equal((await db.pool.query('select count(*)::int n from public.orders')).rows[0].n, 1);
});
for (const [nom, x, motif] of [
  ['prénom vide', { prenom: ' ' }, /prénom/], ['téléphone invalide', { tel: '0210000000' }, /téléphone/],
  ['adresse manquante', { addr: '' }, /adresse/], ['mode inconnu', { mode: 'drone' }, /livraison/],
  ['panier vide', { items: [] }, /vide/], ['panier absent', { items: null }, /vide/],
  ['quantité négative', { items: [{ id: 'eau-pm', qty: -5 }] }, /quantité/], ['quantité nulle', { items: [{ id: 'eau-pm', qty: 0 }] }, /Quantité/],
  ['quantité décimale', { items: [{ id: 'eau-pm', qty: 1.5 }] }, /quantité/], ['quantité énorme', { items: [{ id: 'eau-pm', qty: 99 }] }, /20 par plat/],
  ['plat inconnu', { items: [{ id: 'homard', qty: 1 }] }, /Plus disponible/], ['note trop longue', { note: 'a'.repeat(301) }, /trop longue/],
  ['clé absente', { client_key: null }, /rechargez/],
]) test('refus : ' + nom, () => assert.rejects(commander(demande(x)), e => e.code === 'P0001' && motif.test(e.message)));

test('plat indisponible : refus qui nomme le plat', async () => {
  await admin('select public.admin_set_available($1,false)', ['pizza-capri'], IDS.serveur);
  await assert.rejects(commander(demande()), /Plus disponible : Pizza Capri/);
});
test('commandes suspendues ou numéro bloqué : refus', async () => {
  await admin('select public.admin_set_open(false)');
  await assert.rejects(commander(demande()), /suspendues/);
  await admin('select public.admin_set_open(true)');
  await admin('select public.admin_block_phone($1,true)', ['0550000000']);
  await assert.rejects(commander(demande()), /impossible avec ce numéro/);
  await admin('select public.admin_block_phone($1,false)', ['0550000000']);
  await commander(demande());
});
test('limites : 2 demandes en attente par téléphone, et par adresse IP', async () => {
  await commander(demande()); await commander(demande());
  await assert.rejects(commander(demande()), /déjà des demandes/);
  for (let i = 0; i < PAR_IP; i++) await commander(demande({ tel: '06600000' + String(i).padStart(2, '0') }), '10.0.0.1');
  await assert.rejects(commander(demande({ tel: '0670000000' }), '10.0.0.1'), /Trop de demandes/);
});
test('limite par adresse IP : un x-forwarded-for inventé ne la contourne pas', async () => {
  const depuis = i => ({ 'cf-connecting-ip': '10.0.0.2', 'x-forwarded-for': `1.2.3.${i}, 10.0.0.2` });
  for (let i = 0; i < PAR_IP; i++) await commander(demande({ tel: '06610000' + String(i).padStart(2, '0') }), depuis(i));
  await assert.rejects(commander(demande({ tel: '0671000000' }), depuis(99)), /Trop de demandes/);
});
test('horaires au fuseau d’Alger, fermé le vendredi', async () => {
  const h = (await db.pool.query('select hours from public.settings')).rows[0].hours;
  const semaine = Object.fromEntries([0, 1, 2, 3, 4, 6].map(d => [d, ['11:30', '22:00']]));
  await db.pool.query('update public.settings set hours = $1', [semaine]);
  const ouvert = async t => (await db.pool.query('select private.is_open($1::timestamptz) o', [t])).rows[0].o;
  try {
    assert.equal(await ouvert('2026-12-22 11:29+01'), false);
    assert.equal(await ouvert('2026-12-22 11:30+01'), true);
    assert.equal(await ouvert('2026-12-22 20:59+00'), true);
    assert.equal(await ouvert('2026-12-22 21:00+00'), false);
    assert.equal(await ouvert('2026-12-25 13:00+01'), false);
  } finally { await db.pool.query('update public.settings set hours = $1', [h]); }
});

test('visiteur et compte non autorisé : aucune table ni fonction admin accessible', async () => {
  const c = await commander(demande());
  for (const u of [null, IDS.inconnu]) {
    for (const t of ['staff', 'settings', 'products', 'order_items', 'order_events', 'blocked_phones'])
      await assert.rejects(db.as(u, 'select * from public.' + t), /permission denied/);
    for (const q of ['admin_state()', 'admin_orders()', `admin_set_status('${c.id}','nouveau','annulee','autre')`, `admin_missed_call('${c.id}')`,
      `admin_edit_order('${c.id}','nouveau','{}')`, `admin_set_available('eau-pm',false)`, 'admin_set_open(false)', `admin_block_phone('0550000000',true)`])
      await assert.rejects(db.as(u, 'select public.' + q), e => e.code === '42501', q);
    for (const q of ['insert into public.orders default values', 'update public.orders set subtotal = 1', 'delete from public.orders'])
      await assert.rejects(db.as(u, q), /permission denied/);
    for (const q of ['log_event', 'lock_order', 'items_json']) await assert.rejects(db.as(u, `select private.${q}('${c.id}'${q === 'items_json' ? '' : ",'x'"})`), /permission denied/);
  }
  await assert.rejects(db.as(null, 'select * from public.orders'), /permission denied/);
  assert.equal((await db.as(IDS.inconnu, 'select * from public.orders')).length, 0);
  assert.equal((await db.as(IDS.serveur, 'select * from public.orders')).length, 1);
  await assert.rejects(db.as(IDS.serveur, 'update public.orders set subtotal = 1'), /permission denied/);
});
test('toutes les tables ont RLS activé', async () => {
  const r = await db.pool.query(`select relname from pg_class c join pg_namespace n on n.oid = relnamespace where nspname in ('public','private') and relkind = 'r' and not relrowsecurity`);
  assert.deepEqual(r.rows, []);
});
test('actions réservées au responsable', async () => {
  await assert.rejects(admin('select public.admin_set_open(false)', [], IDS.serveur), /responsable/);
  await assert.rejects(admin('select public.admin_block_phone($1,true)', ['0550000000'], IDS.serveur), /responsable/);
});
test('le suivi ne révèle aucune donnée personnelle', async () => {
  const c = await commander(demande());
  const s = (await db.as(null, 'select public.track_order($1) r', [c.id]))[0].r;
  assert.equal(s.status, 'nouveau'); assert.equal(s.items.length, 2);
  assert.doesNotMatch(JSON.stringify(s), /0550000000|Amina|Rue du test/);
  assert.equal((await db.as(null, 'select public.track_order($1) r', [randomUUID()]))[0].r, null);
});

test('parcours livraison complet et historique', async () => {
  const { id } = await commander(demande());
  await admin('select public.admin_missed_call($1)', [id]);
  for (const [a, b] of [['nouveau', 'en_preparation'], ['en_preparation', 'prete'], ['prete', 'en_livraison'], ['en_livraison', 'livree']]) await statut(id, a, b);
  const jour = (await db.pool.query(`select (now() at time zone 'Africa/Algiers')::date::text d`)).rows[0].d;
  const r = (await admin('select public.admin_orders($1,$1) r', [jour])).r;
  assert.deepEqual([r.count, r.delivered, r.revenue], [1, 1, 3360]);
  assert.deepEqual(r.orders[0].events.map(e => e.label), ['Demande reçue', 'Appel sans réponse', 'Confirmée par téléphone, en préparation', 'Prête', 'Partie en livraison', 'Livrée']);
  assert.equal((await admin('select public.admin_orders() r')).r.count, 0);
});
test('statuts : étapes sautées, motif absent et retour arrière refusés', async () => {
  const { id } = await commander(demande({ mode: 'emporter' }));
  await assert.rejects(statut(id, 'nouveau', 'livree'), /pas possible/);
  await assert.rejects(statut(id, 'nouveau', 'annulee'), /motif/);
  await statut(id, 'nouveau', 'en_preparation'); await statut(id, 'en_preparation', 'prete');
  await assert.rejects(statut(id, 'prete', 'en_livraison'), /pas possible/);
  await statut(id, 'prete', 'livree');
  await assert.rejects(statut(id, 'livree', 'annulee', 'autre'), /pas possible/);
});
test('deux appareils : le second est prévenu, une seule action passe', async () => {
  const { id } = await commander(demande());
  const r = await Promise.allSettled([statut(id, 'nouveau', 'en_preparation'), statut(id, 'nouveau', 'annulee', 'autre', IDS.serveur)]);
  assert.deepEqual(r.map(x => x.status).sort(), ['fulfilled', 'rejected']);
  assert.match(r.find(x => x.reason).reason.message, /autre appareil/);
});
test('modification au téléphone : prix commandé conservé, ajout au prix actuel', async () => {
  const { id } = await commander(demande({ items: [{ id: 'pizza-capri', qty: 1 }] }));
  await db.pool.query(`update public.products set price = 1800 where id = 'pizza-capri'`);
  const modif = (p, de = 'nouveau') => admin('select public.admin_edit_order($1,$2,$3)', [id, de, p]);
  await modif({ mode: 'livraison', addr: 'Rue du test', note: 'sans oignon', items: [{ id: 'pizza-capri', qty: 2 }, { id: 'tiramisu', qty: 1 }] });
  assert.equal((await lire(id)).total, 3000 + 450 + 300);
  await modif({ mode: 'emporter', items: [{ id: 'tiramisu', qty: 1 }] });
  assert.equal((await lire(id)).total, 450);
  await assert.rejects(modif({ mode: 'emporter', items: [] }), /vide/);
  await assert.rejects(modif({ mode: 'emporter', items: [{ id: 'homard', qty: 1 }] }), /invalide/);
  assert.equal((await lire(id)).total, 450);
  await statut(id, 'nouveau', 'en_preparation'); await statut(id, 'en_preparation', 'prete');
  await assert.rejects(modif({ mode: 'emporter', items: [{ id: 'eau-pm', qty: 1 }] }, 'prete'), /ne peut plus/);
});
test('un numéro déjà sans réponse est signalé', async () => {
  const a = await commander(demande()); await statut(a.id, 'nouveau', 'annulee', 'pas_de_reponse');
  await commander(demande());
  assert.equal((await admin('select public.admin_orders() r')).r.orders[0].bad_orders, 1);
});

test('deux lieux : chaque produit a sa carte et son prix, une commande peut mélanger', async () => {
  const m = (await db.as(null, 'select public.get_menu() r'))[0].r;
  const prix = (place, name) => m.products.find(p => p.place === place && p.name === name)?.price;
  assert.equal(prix('capri', 'Crème Brûlée'), 450); assert.equal(prix('amarenas', 'Crème Brûlée'), 350);
  assert.equal(prix('amarenas', 'Coupe Médium'), 350); assert.equal(prix('amarenas', 'Coupe GM'), 500);
  assert.equal(prix('amarenas', 'Glace Amarenas'), 1300);
  assert.equal(m.products.length, 115);
  assert.ok(!m.products.some(p => /Glacier|Amarénas/.test(p.name)));
  assert.equal(new Set(m.products.map(p => p.place + p.name)).size, m.products.length);
  const c = await commander(demande({ tel: '0699000001', items: [{ id: 'ama-creme-brulee', qty: 1 }, { id: 'pizza-capri', qty: 1 }] }));
  const suivi = (await db.as(null, 'select public.track_order($1) r', [c.id]))[0].r;
  assert.deepEqual(suivi.items.map(i => i.place), ['capri', 'amarenas']);
  assert.equal(suivi.subtotal, 1850);
});
test('horaires : le responsable les modifie, valeurs invalides et autres comptes refusés', async () => {
  const regler = (u, h) => db.as(u, 'select public.admin_set_hours($1)', [h]);
  const avant = (await db.pool.query('select hours from public.settings')).rows[0].hours;
  const ok = { 0: ['12:00', '24:00'], 6: ['11:30', '22:00'] };
  await regler(IDS.hassan, ok);
  assert.deepEqual((await db.as(null, 'select public.get_menu() r'))[0].r.hours, ok);
  for (const h of [{ 7: ['11:00', '12:00'] }, { 1: ['22:00', '11:30'] }, { 1: ['25:00', '26:00'] }, { 1: ['11:00'] }, { 1: 'x' }, []])
    await assert.rejects(regler(IDS.hassan, JSON.stringify(h)), /Horaires invalides|fermeture/);
  for (const u of [IDS.serveur, IDS.inconnu, null]) await assert.rejects(regler(u, ok));
  await db.pool.query('update public.settings set hours = $1', [avant]);
});

test('prix : seul le responsable les change, une commande déjà passée garde son prix', async () => {
  const changer = (u, id, n) => db.as(u, 'select public.admin_set_price($1,$2)', [id, n]);
  const c1 = await commander(demande({ tel: '0699000011', items: [{ id: 'pizza-capri', qty: 1 }] }));
  await changer(IDS.hassan, 'pizza-capri', 1800);
  const c2 = await commander(demande({ tel: '0699000012', items: [{ id: 'pizza-capri', qty: 1 }] }));
  assert.equal((await lire(c1.id)).subtotal, 1500); assert.equal((await lire(c2.id)).subtotal, 1800);
  for (const n of [0, 9, -5, 100001, null]) await assert.rejects(changer(IDS.hassan, 'pizza-capri', n), /entre 10 et 100 000/);
  await assert.rejects(changer(IDS.hassan, 'inconnu', 500), /introuvable/);
  for (const u of [IDS.serveur, IDS.inconnu, null]) await assert.rejects(changer(u, 'pizza-capri', 500));
  await changer(IDS.hassan, 'pizza-capri', 1500);
});
