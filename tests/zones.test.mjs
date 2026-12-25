// Livraison : deux tarifs fixés par la base, jamais par le navigateur.
// Tourne sur la base locale temporaire de base-locale.mjs, jamais sur la vraie.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { IDS, startDb } from './base-locale.mjs';

let db, tel = 0;
before(async () => { db = await startDb(); });
after(() => db?.stop());
const commander = async x => (await db.as(null, 'select public.create_order_complete($1) r', [{ client_key: randomUUID(), prenom: 'Amina', tel: '05600' + String(++tel).padStart(5, '0'),
  mode: 'livraison', addr: 'Rue du test', items: [{ id: 'pizza-capri', qty: 1 }], ...x }]))[0].r;
const lire = async id => { const o = (await db.pool.query('select * from public.orders where id = $1', [id])).rows[0]; return [o.zone, o.delivery_fee, o.total - o.subtotal]; };
const modif = (id, p) => db.as(IDS.serveur, 'select public.admin_edit_order($1,$2,$3)', [id, 'nouveau', { mode: 'livraison', addr: 'Rue du test', items: [{ id: 'eau-pm', qty: 1 }], ...p }]);

test('la carte publique donne les deux tarifs', async () => {
  const m = (await db.as(null, 'select public.get_menu() r'))[0].r;
  assert.deepEqual([m.delivery_fee, m.delivery_fee_far], [300, 500]);
});
test('tarifs : ville, alentours, ancienne page sans zone, à emporter', async () => {
  assert.deepEqual(await lire((await commander({ zone: 'ville' })).id), ['ville', 300, 300]);
  assert.deepEqual(await lire((await commander({ zone: 'alentours' })).id), ['alentours', 500, 500]);
  assert.deepEqual(await lire((await commander({})).id), ['ville', 300, 300]);
  assert.deepEqual(await lire((await commander({ mode: 'emporter', zone: 'alentours' })).id), ['', 0, 0]);
});
test('zone inconnue refusée, tarif envoyé par le client ignoré', async () => {
  await assert.rejects(commander({ zone: 'gratuit' }), /zone de livraison/);
  assert.deepEqual(await lire((await commander({ zone: 'alentours', delivery_fee: 0, delivery_fee_far: 0 })).id), ['alentours', 500, 500]);
});
test('le restaurant corrige la zone, le tarif suit', async () => {
  const { id } = await commander({ zone: 'ville' });
  await modif(id, { zone: 'alentours' }); assert.deepEqual(await lire(id), ['alentours', 500, 500]);
  await modif(id, {}); assert.deepEqual(await lire(id), ['alentours', 500, 500]);
  await modif(id, { mode: 'emporter' }); assert.deepEqual(await lire(id), ['', 0, 0]);
  await modif(id, { zone: 'ville' }); assert.deepEqual(await lire(id), ['ville', 300, 300]);
});
