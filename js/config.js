// Adresse du projet Supabase et clé PUBLIABLE (sb_publishable_…). Ne jamais mettre ici une clé secrète.
window.CAPRI_CONFIG = { url: 'https://illnqcvllunvmxgserli.supabase.co', key: 'sb_publishable_CpaR6_RUe2tGVCQuQ--57g_vhaI26il' };
// Une seule adresse publique, toujours sécurisée. Les essais sur l'ordinateur et sur workers.dev restent possibles.
(function () {
  const l = location, vers = l.hostname === 'melissahoc.github.io' ? l.pathname.replace(/^\/capri-restaurant/, '')
    : /^(www\.)?capri-amarenas\.com$/.test(l.hostname) ? l.pathname : null;
  if (vers !== null) l.replace('https://restaurant.capri-amarenas.com' + (vers || '/') + l.search + l.hash);
  else if (l.protocol === 'http:' && /\.(dev|com)$/.test(l.hostname)) l.replace('https:' + l.href.slice(5));
})();
