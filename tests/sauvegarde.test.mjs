// Limite par connexion, sauvegarde, et vraie restauration sur une seconde base.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { IDS, startDb } from './base-locale.mjs';
import { versSql } from '../outils/restaurer.mjs';

let A, B, n = 0;
before(async () => { [A, B] = await Promise.all([startDb(), startDb()]); });
after(() => Promise.all([A?.stop(), B?.stop()]));
const commander = async (db, x = {}, ip = '') => (await db.as(null, 'select public.create_order_complete($1) r', [{ client_key: randomUUID(), prenom: 'Amina', tel: '0550' + String(++n).padStart(6, '0'),
  mode: 'livraison', addr: 'Rue du test', items: [{ id: 'pizza-capri', qty: 2 }, { id: 'coupe-pm', qty: 1 }], ...x }], ip))[0].r;
const sauver = async (db, user = IDS.hassan) => (await db.as(user, 'select public.admin_backup() r'))[0].r;
const contenu = async db => { const out = {}; for (const [t, tri] of [['settings', 'id'], ['products', 'id'], ['orders', 'number'], ['order_items', 'order_id, product_id'], ['order_events', 'id'], ['blocked_phones', 'tel']])
  out[t] = (await db.pool.query(`select to_jsonb(t) j from public.${t} t order by ${tri}`)).rows.map(r => r.j); return out; };

test('même connexion : les commandes acceptées ne bloquent pas les clients suivants', async () => {
  for (let i = 0; i < 40; i++) await commander(A, {}, '10.1.0.1');
  await assert.rejects(commander(A, {}, '10.1.0.1'), /Trop de demandes/);
  await commander(A, {}, '10.1.0.2');
  await A.pool.query("update public.orders set status = 'en_preparation' where status = 'nouveau'");
  await commander(A, {}, '10.1.0.1');
});
test('rafale simultanée depuis une connexion : arrêtée exactement à la limite', async () => {
  const r = await Promise.allSettled(Array.from({ length: 60 }, () => commander(A, {}, '10.1.0.3')));
  assert.equal(r.filter(x => x.status === 'fulfilled').length, 40);
});
test('même connexion : 80 demandes non acceptées en une heure au maximum', async () => {
  for (let i = 0; i < 80; i++) { await commander(A, {}, '10.1.0.4'); if (i % 40 === 39) await A.pool.query("update private.attempts set at = at - interval '11 minutes' where ip = '10.1.0.4'"); }
  await assert.rejects(commander(A, {}, '10.1.0.4'), /Trop de demandes/);
});
test('sauvegarde : responsable seulement, date visible, aucun compte dedans', async () => {
  await assert.rejects(sauver(A, IDS.serveur), /responsable/);
  for (const u of [IDS.inconnu, null]) await assert.rejects(sauver(A, u), e => e.code === '42501');
  const s = await sauver(A); assert.doesNotMatch(JSON.stringify(s), /capri\.test|password|"staff"|"attempts"/);
  assert.ok((await A.as(IDS.hassan, 'select public.admin_state() r'))[0].r.last_backup);
});
test('restauration : tout revient à l’identique et les numéros continuent', async () => {
  await commander(A, { prenom: "L'Été $capri$ \\ \"é\"", note: "sans fromage ; '); drop table public.orders; -- 🍕", addr: '', lat: 36.72, lng: 4.04 });
  await A.pool.query("update public.products set price = 1777, available = false where id = 'eau-pm'; insert into public.blocked_phones values ('0555555555')");
  const s = await sauver(A), avant = await contenu(A);
  await B.pool.query(versSql(JSON.stringify(s)));
  const apres = await contenu(B); assert.deepEqual(apres, avant);
  await B.pool.query("update public.settings set orders_open = true");
  assert.equal((await commander(B)).number, avant.orders.at(-1).number + 1);
  await assert.rejects(B.pool.query(versSql(JSON.stringify(s))), /absente/); await B.pool.query('rollback');
  assert.equal((await contenu(B)).orders.length, avant.orders.length + 1);
});
test('restauration : un autre fichier est refusé', () => { for (const t of ['{}', '{"format":"capri-1"}']) assert.throws(() => versSql(t), /pas une sauvegarde/); });
