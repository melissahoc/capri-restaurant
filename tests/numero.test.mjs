// Version avec numéro : aucune coordonnée, le client appelle.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { IDS, startDb } from './base-locale.mjs';

let db;
before(async () => { db = await startDb('numero'); });
after(() => db?.stop());
beforeEach(() => db.pool.query(`truncate public.orders, private.attempts cascade;
  update public.settings set orders_open = true, delivery_fee = 300; update public.products set available = true`));

const demande = (x = {}) => ({ client_key: randomUUID(), mode: 'livraison', items: [{ id: 'pizza-capri', qty: 2 }, { id: 'eau-pm', qty: 1 }], ...x });
const commander = async (d = demande(), ip) => (await db.as(null, 'select public.create_order($1) r', [d], ip))[0].r;
const admin = async (sql, params, user = IDS.hassan) => (await db.as(user, sql, params))[0];
const statut = (id, de, vers, motif = '') => admin('select public.admin_set_status($1,$2,$3,$4)', [id, de, vers, motif]);
const lire = async id => (await db.pool.query('select * from public.orders where id = $1', [id])).rows[0];
const vieillir = (id, min) => db.pool.query(`update public.orders set created_at = now() - make_interval(mins => $2) where id = $1`, [id, min]);

test('commande sans coordonnées : numéro et total calculé par la base', async () => {
  const c = await commander(demande({ total: 1 }));
  assert.equal(c.total, 3360); assert.ok(c.number > 100);
  assert.equal((await commander(demande({ mode: 'emporter' }))).total, 3060);
});
test('coordonnées envoyées quand même : rien n’est enregistré, l’adresse IP non plus', async () => {
  const c = await commander(demande({ prenom: 'Amina', nom: 'Test', tel: '0550000000', addr: 'Rue du test', note: 'secret' }), '10.0.0.1');
  const o = await lire(c.id);
  assert.deepEqual([o.prenom, o.nom, o.tel, o.addr, o.note], ['', '', null, '', '']);
  assert.equal((await db.pool.query('select count(*)::int n from private.attempts')).rows[0].n, 0);
});
test('double envoi simultané : une seule commande', async () => {
  const d = demande(), r = await Promise.all([commander(d), commander(d), commander(d)]);
  assert.equal(new Set(r.map(x => x.id)).size, 1);
});
for (const [nom, x, motif] of [['mode inconnu', { mode: 'drone' }, /livraison/], ['panier vide', { items: [] }, /vide/],
  ['quantité énorme', { items: [{ id: 'eau-pm', qty: 99 }] }, /20 par plat/], ['plat inconnu', { items: [{ id: 'homard', qty: 1 }] }, /Plus disponible/], ['clé absente', { client_key: null }, /rechargez/]])
  test('refus : ' + nom, () => assert.rejects(commander(demande(x)), e => e.code === 'P0001' && motif.test(e.message)));
test('suspendu ou plat épuisé : refus', async () => {
  await admin('select public.admin_set_available($1,false)', ['pizza-capri'], IDS.serveur);
  await assert.rejects(commander(), /Plus disponible : Pizza Capri/);
  await admin('select public.admin_set_open(false)');
  await assert.rejects(commander(), /suspendues/);
});
test('sans appel : annulée après 30 minutes, pas avant, et jamais une fois confirmée', async () => {
  const [a, b, c] = [await commander(), await commander(), await commander()];
  await statut(c.id, 'nouveau', 'en_preparation');
  await vieillir(a.id, 31); await vieillir(b.id, 29); await vieillir(c.id, 90);
  const s = (await db.as(null, 'select public.track_order($1) r', [a.id]))[0].r;
  assert.deepEqual([s.status, s.cancel_reason], ['annulee', 'expiree']);
  assert.deepEqual((await admin('select public.admin_orders() r')).r.orders.map(o => o.number).sort(), [b.number, c.number].sort());
  await assert.rejects(statut(a.id, 'nouveau', 'en_preparation'), /autre appareil/);
});
test('la liste du restaurant annule aussi les commandes expirées et garde la trace', async () => {
  const a = await commander(); await vieillir(a.id, 31);
  assert.equal((await admin('select public.admin_orders() r')).r.count, 0);
  const ev = (await db.pool.query('select label from public.order_events where order_id = $1 order by id', [a.id])).rows.map(e => e.label);
  assert.deepEqual(ev, ['Commande reçue', 'Annulée : pas d\'appel du client']);
});
test('abus : 15 commandes en attente au plus, puis ça repart quand elles expirent', async () => {
  const r = await Promise.allSettled(Array.from({ length: 18 }, () => commander()));
  assert.equal(r.filter(x => x.status === 'fulfilled').length, 15);
  assert.match(r.find(x => x.reason).reason.message, /Appelez directement/);
  await db.pool.query(`update public.orders set created_at = now() - interval '31 minutes'`);
  await commander();
});
test('parcours complet et modification au téléphone, sans adresse', async () => {
  const { id } = await commander(demande({ mode: 'emporter', items: [{ id: 'eau-pm', qty: 1 }] }));
  await admin('select public.admin_edit_order($1,$2,$3)', [id, 'nouveau', { mode: 'livraison', addr: 'Rue du test', note: 'x', items: [{ id: 'eau-pm', qty: 2 }] }]);
  const o = await lire(id);
  assert.deepEqual([o.total, o.addr, o.note], [420, '', '']);
  for (const [a, b] of [['nouveau', 'en_preparation'], ['en_preparation', 'prete'], ['prete', 'en_livraison'], ['en_livraison', 'livree']]) await statut(id, a, b);
  assert.equal((await lire(id)).status, 'livree');
});
test('visiteur et compte inconnu : gestion toujours fermée', async () => {
  const c = await commander();
  for (const u of [null, IDS.inconnu]) for (const q of ['admin_state()', 'admin_orders()', `admin_edit_order('${c.id}','nouveau','{}')`])
    await assert.rejects(db.as(u, 'select public.' + q), e => e.code === '42501', q);
  await assert.rejects(db.as(null, 'select * from public.orders'), /permission denied/);
});
test('les deux versions ensemble : la complète garde les coordonnées et n’expire pas', async () => {
  const n = await commander();
  const c = (await db.as(null, 'select public.create_order_complete($1) r', [demande({ prenom: 'Amina', tel: '0550000000', addr: 'Rue du test' })]))[0].r;
  await vieillir(c.id, 60);
  const l = (await admin('select public.admin_orders() r')).r.orders;
  assert.deepEqual(l.map(o => [o.number, o.tel, o.addr]).sort((a, b) => a[0] - b[0]), [[n.number, null, ''], [c.number, '0550000000', 'Rue du test']]);
  await assert.rejects(db.as(null, 'select public.create_order_complete($1) r', [demande()]), /prénom/);
  await admin('select public.admin_set_open(false)');
  await assert.rejects(db.as(null, 'select public.create_order_complete($1) r', [demande({ prenom: 'Amina', tel: '0550000000', addr: 'Rue du test' })]), /suspendues/);
});
