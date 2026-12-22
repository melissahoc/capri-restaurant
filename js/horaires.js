// Horaires réglés dans l'admin, affichés partout où un élément porte data-horaires="ligne" ou "liste".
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

  // En cas d'échec, le texte écrit dans la page reste affiché.
  const { url, key } = window.CAPRI_CONFIG || {};
  if (url && key && document.querySelector('[data-horaires]')) {
    fetch(url + '/rest/v1/rpc/get_menu', { method: 'POST', headers: { apikey: key, 'content-type': 'application/json' }, body: '{}' })
      .then(r => r.ok ? r.json() : null).then(m => { if (m?.hours) api.appliquer(m.hours); }).catch(() => {});
  }
  return api;
})();
