(() => {
  const { h, icon, da, call, PLACES, byPlace } = Capri;
  const root = document.getElementById('suivi');
  const REASONS = { pas_de_reponse: 'Le restaurant n\'a pas réussi à vous joindre.', client_annule: 'La commande a été annulée à votre demande.' };
  let timer, last = '';

  const texts = o => ({
    nouveau: o.missed_calls ? ['Le restaurant a essayé de vous appeler', 'Gardez votre téléphone près de vous, ou rappelez le ' + Capri.TEL + ' pour confirmer.']
      : ['Demande reçue', 'Le restaurant va vous appeler pour confirmer. Gardez votre téléphone près de vous : rien n\'est préparé avant cet appel.'],
    en_preparation: ['En préparation', 'Votre commande est confirmée, la cuisine s\'en occupe.'],
    prete: o.mode === 'livraison' ? ['Prête', 'Elle part bientôt en livraison.'] : ['Prête', 'Vous pouvez venir la récupérer, Route des Carrières : ' + byPlace(o.items).map(([k]) => 'chez ' + PLACES[k].name).join(' et ') + '.'],
    en_livraison: ['En route', 'Le livreur arrive. Préparez ' + da(o.total) + '.'],
    livree: o.mode === 'livraison' ? ['Livrée', 'Bon appétit !'] : ['Récupérée', 'Bon appétit !'],
    annulee: ['Commande annulée', REASONS[o.cancel_reason] || 'Pour toute question, appelez le ' + Capri.TEL + '.'],
  }[o.status]);

  function render(o) {
    const [title, text] = texts(o);
    const steps = [['nouveau', 'Reçue'], ['en_preparation', 'En préparation'], ['prete', 'Prête'], ...(o.mode === 'livraison' ? [['en_livraison', 'En route']] : []),
      ['livree', o.mode === 'livraison' ? 'Livrée' : 'Récupérée']];
    const at = steps.findIndex(s => s[0] === o.status);
    document.title = title + ' — Commande n° ' + o.number;
    root.replaceChildren(
      h('p', { class: 'num' }, 'Commande n° ' + o.number), h('h1', {}, title), h('p', { class: 'lead' }, text),
      o.status === 'annulee' ? '' : h('ol', { class: 'steps' }, steps.map(([, label], i) => h('li', { class: i < at ? 'done' : i === at ? 'now' : '', 'aria-current': i === at ? 'step' : null }, label))),
      h('div', { class: 'recap' }, h('h2', {}, 'Votre commande'),
        byPlace(o.items).flatMap(([k, rows]) => [h('h3', {}, PLACES[k].name),
          ...rows.map(i => h('div', { class: 'row' }, h('span', {}, i.qty + ' × ' + i.name), h('span', {}, da(i.unit_price * i.qty))))]),
        o.delivery_fee ? h('div', { class: 'row soft' }, h('span', {}, 'Livraison'), h('span', {}, da(o.delivery_fee))) : '',
        h('div', { class: 'row total' }, h('span', {}, o.mode === 'livraison' ? 'À payer à la livraison' : 'À payer au retrait'), h('span', {}, da(o.total)))),
      h('div', { class: 'actions' }, h('a', { class: 'btn', href: 'tel:+213773191233' }, icon('phone'), ' Appeler le restaurant'), h('a', { class: 'btn', href: 'commande.html' }, 'Retour à la carte')));
  }
  const message = (title, text) => root.replaceChildren(h('h1', {}, title), h('p', { class: 'lead' }, text),
    h('div', { class: 'actions' }, h('a', { class: 'btn', href: 'commande.html' }, 'Voir la carte'), h('a', { class: 'btn', href: 'tel:+213773191233' }, icon('phone'), ' ' + Capri.TEL)));

  async function refresh() {
    clearTimeout(timer);
    const id = location.hash.slice(1), net = document.getElementById('net');
    if (!/^[0-9a-f-]{36}$/i.test(id)) return message('Aucune commande à suivre', 'Ouvrez le lien affiché après votre commande.');
    let done = false;
    try {
      const o = await call('track_order', { p_id: id });
      net.hidden = true;
      if (!o) { Capri.store.del('capri_suivi_complete'); return message('Commande introuvable', 'Ce lien n\'est plus valable.'); }
      done = ['livree', 'annulee'].includes(o.status);
      if (done) Capri.store.del('capri_suivi_complete');
      if (JSON.stringify(o) !== last) { last = JSON.stringify(o); render(o); }
    } catch { net.hidden = false; }
    if (!done) timer = setTimeout(refresh, 10000);
  }
  addEventListener('hashchange', refresh);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  refresh();
})();
