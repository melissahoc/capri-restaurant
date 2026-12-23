// Version finale : position, statistiques, suppression, droits des serveurs.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { IDS, startDb } from './base-locale.mjs';

let db, tel = 0;
before(async () => { db = await startDb(); });
after(() => db?.stop());
beforeEach(() => db.pool.query('truncate public.orders, private.attempts cascade; update public.settings set orders_open = true, delivery_fee = 300'));

const demande = (x = {}) => ({ client_key: randomUUID(), prenom: 'Amina', tel: '05500' + String(++tel).padStart(5, '0'), mode: 'livraison', addr: 'Rue du test',
  note: 'sans fromage', items: [{ id: 'pizza-capri', qty: 2 }], ...x });
const commander = async (x, fn = 'create_order_complete') => (await db.as(null, `select public.${fn}($1) r`, [demande(x)]))[0].r;
const admin = async (sql, params, user = IDS.hassan) => (await db.as(user, sql, params))[0];
const lire = async id => (await db.pool.query('select * from public.orders where id = $1', [id])).rows[0];
const finir = (id, quand, statut = 'livree') => db.pool.query('update public.orders set status = $2, created_at = $3 where id = $1', [id, statut, quand]);
const stats = async m => (await admin('select public.admin_stats($1) r', [m])).r;

test('position : remplace l’adresse, visible par le restaurant, jamais dans le suivi', async () => {
  const c = await commander({ addr: '', lat: 36.7202603, lng: 4.0424672 });
  const o = (await admin('select public.admin_orders() r', [], IDS.serveur)).r.orders[0];
  assert.deepEqual([o.lat, o.lng, o.note], [36.72026, 4.042467, 'sans fromage']);
  assert.doesNotMatch(JSON.stringify((await db.as(null, 'select public.track_order($1) r', [c.id]))[0].r), /36\.72|4\.04|lat/);
});
test('position : ignorée à emporter, refusée si impossible, adresse exigée sans position', async () => {
  assert.equal((await lire((await commander({ mode: 'emporter', lat: 36, lng: 4 })).id)).lat, null);
  await assert.rejects(commander({ lat: 95, lng: 4 }), /Position invalide/);
  for (const x of [{ addr: '' }, { addr: '', lat: '36', lng: 4 }, { addr: '', lat: 36 }]) await assert.rejects(commander(x), /adresse ou partagez/);
});
test('modification : la position suit la livraison et s’efface à emporter', async () => {
  const { id } = await commander({ addr: '', lat: 36.72, lng: 4.04 }), modif = p => admin('select public.admin_edit_order($1,$2,$3)', [id, 'nouveau', { items: [{ id: 'eau-pm', qty: 1 }], ...p }]);
  await modif({ mode: 'livraison', addr: '', note: 'étage 2' });
  assert.deepEqual([(await lire(id)).lat, (await lire(id)).note], ['36.720000', 'étage 2']);
  await modif({ mode: 'emporter' }); assert.equal((await lire(id)).lat, null);
});
test('l’ancienne page sans coordonnées ne crée plus de commande', () => assert.rejects(commander({ prenom: undefined, tel: undefined }, 'create_order'), /prénom/));

test('statistiques : ventes livrées seulement, mois au fuseau d’Alger, plats et lieux', async () => {
  const a = await commander(), b = await commander({ mode: 'emporter', items: [{ id: 'coupe-pm', qty: 5 }, { id: 'pizza-capri', qty: 1 }] }), x = await commander(), n = await commander(), h = await commander();
  await finir(a.id, '2026-11-30 23:30+00'); // 1er décembre à Alger
  await finir(b.id, '2026-12-31 22:30+00'); await finir(x.id, '2026-12-10', 'annulee'); await finir(n.id, '2026-12-31 23:30+00'); await finir(h.id, '2026-11-15');
  const s = await stats('2026-12-15');
  assert.deepEqual([s.orders, s.delivered, s.cancelled, s.revenue], [3, 2, 1, 3300 + 2500]);
  assert.deepEqual(s.places, { capri: 4500, amarenas: 1000 });
  assert.deepEqual(s.top.map(t => [t.name, t.qty]), [['Coupe PM', 5], ['Pizza Capri', 3]]);
  assert.equal(s.months.length, 12);
  assert.deepEqual(s.months.slice(0, 2), [{ month: '2026-12', delivered: 2, revenue: 5800 }, { month: '2026-11', delivered: 1, revenue: 3300 }]);
  const vide = await stats('2020-01-01'); assert.deepEqual([vide.revenue, vide.top, vide.places], [0, [], {}]);
});
test('suppression : la commande, ses plats et ses étapes disparaissent des chiffres', async () => {
  const { id } = await commander(); await finir(id, '2026-12-10');
  await admin('select public.admin_delete_order($1)', [id]);
  assert.equal((await stats('2026-12-01')).orders, 0);
  assert.equal((await db.pool.query('select (select count(*) from public.order_items) + (select count(*) from public.order_events) n')).rows[0].n, '0');
  await assert.rejects(admin('select public.admin_delete_order($1)', [id]), /introuvable/);
});
test('serveur : ni historique, ni statistiques, ni suppression, même en lisant la table', async () => {
  const vieux = await commander(), encours = await commander();
  await finir(vieux.id, '2026-12-10'); await db.pool.query(`update public.orders set updated_at = now() - interval '1 hour' where id = $1`, [vieux.id]);
  for (const [q, p] of [["public.admin_orders('2026-12-01','2026-12-31')", []], ["public.admin_stats('2026-12-01')", []], ['public.admin_delete_order($1)', [encours.id]]]) {
    await assert.rejects(admin('select ' + q, p, IDS.serveur), /responsable/);
    for (const u of [IDS.inconnu, null]) await assert.rejects(db.as(u, 'select ' + q, p), e => e.code === '42501');
  }
  assert.deepEqual((await db.as(IDS.serveur, 'select id from public.orders')).map(o => o.id), [encours.id]);
  assert.equal((await db.as(IDS.hassan, 'select id from public.orders')).length, 2);
  assert.equal((await db.as(IDS.inconnu, 'select id from public.orders')).length, 0);
  assert.equal((await admin('select public.admin_orders() r', [], IDS.serveur)).r.count, 1);
});
