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

  // Prochaine ouverture, à l'heure d'Alger : « aujourd'hui à 11h30 », « demain à 11h30 », « samedi à 11h30 ».
  function prochaine(hours, now = new Date()) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Algiers', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map(x => [x.type, x.value]));
    const day = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
    for (let i = 0; i <= 7; i++) {
      const d = (day + i) % 7, t = hours[d];
      if (t && (i || `${p.hour}:${p.minute}` < t[0])) return (i === 0 ? 'aujourd\'hui' : i === 1 ? 'demain' : JOURS[d]) + ' à ' + heure(t[0]);
    }
    return '';
  }

  // Les horaires lus par Google (page d'accueil) suivent aussi ceux de la gestion.
  function fiche(hours) {
    const el = document.getElementById('ficheGoogle');
    if (!el) return;
    const data = JSON.parse(el.textContent), noms = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    for (const lieu of data['@graph']) lieu.openingHoursSpecification = SEMAINE.filter(d => hours[d]).map(d =>
      ({ '@type': 'OpeningHoursSpecification', dayOfWeek: noms[d], opens: hours[d][0], closes: hours[d][1] === '24:00' ? '23:59' : hours[d][1] }));
    el.textContent = JSON.stringify(data);
  }

  const api = { JOURS, SEMAINE, hours: null, ligne, prochaine, appliquer(hours) {
    api.hours = hours;
    fiche(hours);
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
