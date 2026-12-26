// Beaucoup de clients au même moment, sur un PostgreSQL temporaire : node charge.mjs
import { randomUUID } from 'node:crypto';
import { IDS, startDb } from './base-locale.mjs';
const db = await startDb();
const pct = (t, p) => Math.round(t.sort((a, b) => a - b)[Math.ceil(t.length * p) - 1]) + ' ms';
const mesure = async f => { const d = performance.now(); try { return { r: await f(), ms: performance.now() - d }; } catch (e) { return { e: e.message, ms: performance.now() - d }; } };
try {
  const N = Number(process.argv[2] || 100), demandes = Array.from({ length: N }, (_, i) => ({ client_key: randomUUID(), prenom: 'Client ' + i, tel: '0550' + String(100000 + i), mode: i % 2 ? 'emporter' : 'livraison',
    addr: 'Rue du test', note: 'sans fromage', items: [{ id: 'pizza-capri', qty: 1 + i % 3 }, { id: 'coupe-pm', qty: 2 }] }));
  const envoyer = (d, i) => mesure(async () => (await db.as(null, 'select public.create_order_complete($1) r', [d], '10.0.0.' + i))[0].r);
  // chaque client envoie deux fois (double appui), pendant que 5 écrans relisent les commandes
  const debut = performance.now();
  const [env, lus] = await Promise.all([Promise.all(demandes.flatMap((d, i) => [envoyer(d, i), envoyer(d, i)])),
    Promise.all(Array.from({ length: 50 }, (_, i) => mesure(() => db.as(i % 5 ? IDS.serveur : IDS.hassan, 'select public.admin_orders() r'))))]);
  const duree = Math.round(performance.now() - debut), rate = [...env, ...lus].filter(x => x.e);
  const { rows: [c] } = await db.pool.query(`select count(*)::int n, count(distinct number)::int numeros, count(distinct client_key)::int cles,
    count(*) filter (where total = subtotal + case when mode = 'livraison' then 300 else 0 end)::int totaux, (select count(*)::int from public.order_items) lignes from public.orders`);
  console.log(`${N} clients, ${env.length} envois en ${duree} ms ; erreurs ${rate.length}`, rate.slice(0, 3).map(x => x.e));
  console.log('base :', c); console.log('envoi : moitié', pct(env.map(x => x.ms), .5), ', 95 %', pct(env.map(x => x.ms), .95), '; écrans 95 %', pct(lus.map(x => x.ms), .95));
  // même réseau mobile : beaucoup de clients derrière une seule adresse
  await db.pool.query('truncate public.orders, private.attempts cascade');
  const reseau = await Promise.all(demandes.slice(0, 40).map(d => mesure(() => db.as(null, 'select public.create_order_complete($1) r', [{ ...d, client_key: randomUUID() }], '10.9.9.9'))));
  console.log('40 clients sur la même adresse : acceptés', reseau.filter(x => !x.e).length, 'refusés', reseau.filter(x => x.e).length, [...new Set(reseau.map(x => x.e).filter(Boolean))]);
  const ok = c.n === N && c.numeros === N && c.cles === N && c.totaux === N && c.lignes === 2 * N && !rate.length && reseau.every(x => !x.e);
  console.log(ok ? 'RÉUSSI' : 'ÉCHEC'); process.exitCode = ok ? 0 : 1;
} finally { await db.stop(); }
