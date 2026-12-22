(() => {
  const { h, icon, da, call, PLACES, byPlace } = Capri;
  const root = document.getElementById('suivi');
  const REASONS = { pas_de_reponse: 'Le restaurant n\'a pas pu la confirmer avec vous.', client_annule: 'La commande a été annulée à votre demande.',
    expiree: 'Nous n\'avons pas reçu votre appel dans les 30 minutes. Rien n\'a été préparé. Vous pouvez recommencer quand vous voulez.' };
  // Même délai que private.expire_orders dans la base.
  const limit = o => new Date(+new Date(o.created_at) + 30 * 60000).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Algiers' });
  let timer, last = '';

  const texts = o => ({
    nouveau: ['Appelez pour confirmer', 'Donnez ce numéro au téléphone' + (o.mode === 'livraison' ? ', puis votre adresse de livraison' : '') + '. Rien n\'est préparé avant votre appel. Sans appel, la commande s\'annule à ' + limit(o) + '.'],
    en_preparation: ['En préparation', 'Votre commande est confirmée, la cuisine s\'en occupe.'],
    prete: o.mode === 'livraison' ? ['Prête', 'Elle part bientôt en livraison.'] : ['Prête', 'Vous pouvez venir la récupérer, Route des Carrières : ' + byPlace(o.items).map(([k]) => 'chez ' + PLACES[k].name).join(' et ') + '.'],
    en_livraison: ['En route', 'Le livreur arrive. Préparez ' + da(o.total) + '.'],
    livree: o.mode === 'livraison' ? ['Livrée', 'Bon appétit !'] : ['Récupérée', 'Bon appétit !'],
    annulee: ['Commande annulée', REASONS[o.cancel_reason] || 'Pour toute question, appelez le ' + Capri.TEL + '.'],
  }[o.status]);

  function render(o) {
    const [title, text] = texts(o);
    const steps = [['nouveau', 'À confirmer par téléphone'], ['en_preparation', 'En préparation'], ['prete', 'Prête'], ...(o.mode === 'livraison' ? [['en_livraison', 'En route']] : []),
      ['livree', o.mode === 'livraison' ? 'Livrée' : 'Récupérée']];
    const at = steps.findIndex(s => s[0] === o.status);
    document.title = title + ' — Commande n° ' + o.number;
    root.replaceChildren(
      o.status === 'nouveau' ? h('p', { class: 'ticket' }, 'Votre numéro ', h('strong', {}, String(o.number))) : h('p', { class: 'num' }, 'Commande n° ' + o.number),
      h('h1', {}, title), h('p', { class: 'lead' }, text),
      o.status === 'nouveau' ? h('a', { class: 'btn call', href: 'tel:+213773191233' }, icon('phone'), ' Appeler le ' + Capri.TEL) : '',
      o.status === 'annulee' ? '' : h('ol', { class: 'steps' }, steps.map(([, label], i) => h('li', { class: i < at ? 'done' : i === at ? 'now' : '', 'aria-current': i === at ? 'step' : null }, label))),
      h('div', { class: 'recap' }, h('h2', {}, 'Votre commande'),
        byPlace(o.items).flatMap(([k, rows]) => [h('h3', {}, PLACES[k].name),
          ...rows.map(i => h('div', { class: 'row' }, h('span', {}, i.qty + ' × ' + i.name), h('span', {}, da(i.unit_price * i.qty))))]),
        o.delivery_fee ? h('div', { class: 'row soft' }, h('span', {}, 'Livraison'), h('span', {}, da(o.delivery_fee))) : '',
        h('div', { class: 'row total' }, h('span', {}, o.mode === 'livraison' ? 'À payer à la livraison' : 'À payer au retrait'), h('span', {}, da(o.total)))),
      h('div', { class: 'actions' }, o.status === 'nouveau' ? '' : h('a', { class: 'btn', href: 'tel:+213773191233' }, icon('phone'), ' Appeler le restaurant'), h('a', { class: 'btn', href: 'commande.html' }, 'Retour à la carte')));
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
      if (!o) { Capri.store.del('capri_suivi'); return message('Commande introuvable', 'Ce lien n\'est plus valable.'); }
      done = ['livree', 'annulee'].includes(o.status);
      if (done) Capri.store.del('capri_suivi');
      if (JSON.stringify(o) !== last) { last = JSON.stringify(o); render(o); }
    } catch { net.hidden = false; }
    if (!done) timer = setTimeout(refresh, 10000);
  }
  addEventListener('hashchange', refresh);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  refresh();
})();
