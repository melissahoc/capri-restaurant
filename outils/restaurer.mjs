// Transforme une sauvegarde de la gestion en texte SQL : node outils/restaurer.mjs sauvegarde.json restaurer.sql
// À exécuter sur une base où les scripts 01 à 09 sont installés. Les comptes du personnel sont à recréer à part.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function versSql(texte) {
  const s = JSON.parse(texte), tables = ['settings', 'products', 'orders', 'order_items', 'order_events', 'blocked_phones'];
  if (s.format !== 'capri-1' || tables.some(t => !Array.isArray(s[t])) || s.settings.length !== 1) throw new Error('Ce fichier n\'est pas une sauvegarde complète de Capri & Amarenas.');
  const lit = v => { const j = JSON.stringify(v); let m = '$capri$'; while (j.includes(m)) m = '$capri' + m.length + '$'; return m + j + m; };
  const cols = t => [...new Set(s[t].flatMap(Object.keys))].filter(c => !(t === 'orders' && c === 'total')).map(c => {
    if (!/^[a-z_]+$/.test(c)) throw new Error('Colonne inattendue : ' + c); return '"' + c + '"'; }).join(', ');
  const insere = t => { const out = [];
    for (let i = 0; i < s[t].length; i += 500) out.push(`insert into public.${t} (${cols(t)}) overriding system value select ${cols(t)} from jsonb_populate_recordset(null::public.${t}, ${lit(s[t].slice(i, i + 500))}::jsonb);`);
    return out.join('\n'); };
  return `-- Sauvegarde du ${String(s.date).replace(/[^0-9T:.+-]/g, '')} : ${s.orders.length} commandes.
begin;
do $verif$ declare n integer; begin
  select count(*) into n from public.orders where id <> all (select (x->>'id')::uuid from jsonb_array_elements(${lit(s.orders.map(o => ({ id: o.id })))}::jsonb) x);
  if n > 0 then raise exception 'Arrêt : cette base contient % commande(s) absente(s) de la sauvegarde. Rien n''a été changé.', n; end if;
end $verif$;
delete from public.orders; delete from public.blocked_phones; delete from public.products; delete from public.settings;
${tables.map(insere).filter(Boolean).join('\n')}
select setval(pg_get_serial_sequence('public.orders', 'number'), greatest((select max(number) from public.orders), 100)),
  setval(pg_get_serial_sequence('public.order_events', 'id'), greatest((select max(id) from public.order_events), 1));
commit;
`;
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [entree, sortie] = process.argv.slice(2);
  if (!entree || !sortie) { console.error('Usage : node outils/restaurer.mjs sauvegarde.json restaurer.sql'); process.exit(1); }
  writeFileSync(sortie, versSql(readFileSync(entree, 'utf8'))); console.log('Écrit :', sortie);
}
