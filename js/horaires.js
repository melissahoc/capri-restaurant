// Horaires, prix et disponibilités réglés dans la gestion, affichés partout où un élément porte
// data-horaires="ligne" ou "liste", ou data-prix="identifiant du produit" (plusieurs : petit et grand modèle).
window.CapriHoraires = (() => {
  const JOURS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'], SEMAINE = [6, 0, 1, 2, 3, 4, 5];
  const heure = t => t === '24:00' ? 'minuit' : t.replace(':', 'h');
  const maj = s => s[0].toUpperCase() + s.slice(1);

  // Regroupe les jours qui se suivent avec les mêmes heures : « Samedi au jeudi », « Vendredi ».
  function groupes(hours) {
    const out = [];
    for (const d of SEMAINE) {
      const h = hours[d] ? heure(hours[d][0]) + ' – ' + heure(hours[d][1]) : 'fermé', last = out.at(-1);
      if (last?.h === h) last.jours.push(d); else out.push({ h, jours: [d] });
    }
    return out.map(({ h, jours: j }) => ({ h, jours: j.length === 7 ? 'Tous les jours' : maj(JOURS[j[0]]) + (j.length > 2 ? ' au ' + JOURS[j.at(-1)] : j.length === 2 ? ' et ' + JOURS[j[1]] : '') }));
  }
  const ligne = hours => groupes(hours).map(g => g.jours + (g.h === 'fermé' ? ' fermé' : ' : ' + g.h)).join(' · ');

  const api = { JOURS, SEMAINE, hours: null, ligne, appliquer(hours) {
    api.hours = hours;
    document.querySelectorAll('[data-horaires]').forEach(el => {
      if (el.dataset.horaires === 'ligne') { el.textContent = ligne(hours); return; }
      el.replaceChildren(...groupes(hours).flatMap((g, i) => [...(i ? [document.createElement('br')] : []), g.jours + ' : ' + g.h]));
    });
  } };

  function prix(products) {
    const byId = new Map(products.map(p => [p.id, p]));
    document.querySelectorAll('[data-prix]').forEach(el => {
      const found = el.dataset.prix.split(' ').map(id => byId.get(id)).filter(Boolean), dispo = found.filter(p => p.available);
      if (!found.length) return;
      el.textContent = dispo.length ? dispo.map(p => p.price.toLocaleString('fr-FR')).join(' / ') + ' DA' : 'Indisponible';
      el.closest('.menu-entry, .sauce-item').classList.toggle('epuise', !dispo.length);
    });
  }

  // En cas d'échec, le texte écrit dans la page reste affiché. commande.js relit la carte lui-même.
  const { url, key } = window.CAPRI_CONFIG || {};
  let dernier = 0;
  function relire() {
    if (document.hidden || Date.now() - dernier < 5000) return;
    dernier = Date.now();
    fetch(url + '/rest/v1/rpc/get_menu', { method: 'POST', headers: { apikey: key, 'content-type': 'application/json' }, body: '{}' })
      .then(r => r.ok ? r.json() : null).then(m => { if (m?.hours) api.appliquer(m.hours); if (m?.products) prix(m.products); }).catch(() => {});
  }
  if (url && key && !document.getElementById('orderBtn') && document.querySelector('[data-horaires], [data-prix]')) {
    relire(); setInterval(relire, 8000); document.addEventListener('visibilitychange', relire);
  }
  return api;
})();
