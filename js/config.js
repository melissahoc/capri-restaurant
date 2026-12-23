// Adresse du projet Supabase et clé PUBLIABLE (sb_publishable_…). Ne jamais mettre ici une clé secrète.
window.CAPRI_CONFIG = { url: 'https://illnqcvllunvmxgserli.supabase.co', key: 'sb_publishable_CpaR6_RUe2tGVCQuQ--57g_vhaI26il' };
// Toujours l'adresse sécurisée (sauf pendant les essais sur l'ordinateur).
if (location.protocol === 'http:' && /\.(dev|com|io)$/.test(location.hostname)) location.replace('https:' + location.href.slice(5));
