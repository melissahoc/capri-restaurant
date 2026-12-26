(() => {
  const { client, cfg, h, icon, da, telLisible, call, PLACES, byPlace } = Capri;
  const $ = id => document.getElementById(id);
  const dlg = $('dlg');
  let state = null, orders = [], hist = null, view = 'live', timer, channel, live = false, running = false, loaded = false;
  const handled = new Set(); // commandes déjà vues sur cet appareil : la sonnerie s'arrête

  const STATUS = o => ({ nouveau: 'À appeler', en_preparation: 'En préparation', prete: 'Prête', en_livraison: 'En livraison',
    livree: o.mode === 'livraison' ? 'Livrée' : 'Récupérée', annulee: 'Annulée' }[o.status]);
  const REASONS = { pas_de_reponse: 'Le client ne répond pas', client_annule: 'Le client annule', fausse_commande: 'Fausse commande', autre: 'Autre motif' };
  const MOTIFS = { ...REASONS, expiree: 'Pas d\'appel du client' };
  const hour = t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Algiers' });
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Algiers' }).format(new Date());
  const ago = t => {
    const m = Math.max(0, Math.floor((Date.now() - new Date(t)) / 60000));
    return m < 1 ? 'à l\'instant' : m < 60 ? `il y a ${m} min` : `il y a ${Math.floor(m / 60)} h ${m % 60} min`;
  };

  let toastTimer;
  function toast(msg) {
    $('toast').textContent = msg; $('toast').hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6000);
  }

  // ---------- Sonnerie ----------
  let audio;
  function unlock() {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    return audio.resume().then(soundBar);
  }
  function soundBar() { $('soundBar').hidden = audio?.state === 'running'; }
  // Sonne toutes les 5 s, puis plus vite et plus longtemps si personne n'a réagi au bout d'une minute.
  let lastRing = 0;
  function ring(force) {
    if (force !== true && Date.now() - lastRing < 4800) return;
    lastRing = Date.now();
    navigator.vibrate?.([400, 150, 400]);
    if (audio?.state !== 'running') return soundBar();
    sonnerie(audio, waiting().some(o => Date.now() - new Date(o.created_at) > 60000));
  }
  const waiting = () => orders.filter(o => o.status === 'nouveau' && !o.missed_calls && !handled.has(o.id));
  setInterval(() => { if (running && waiting().length) ring(); }, 1000);

  // Garde l'écran de la tablette allumé quand le navigateur le permet.
  const keepAwake = () => navigator.wakeLock?.request('screen').catch(() => {});

  // ---------- Chargement ----------
  let loading = null, again = false;
  function refresh() {
    if (loading) { again = true; return loading; }
    return loading = load().finally(() => { loading = null; if (again) { again = false; refresh(); } });
  }
  async function load() {
    clearTimeout(timer);
    try {
      const [s, r] = await Promise.all([call('admin_state'), call('admin_orders')]);
      if (!running) return;
      const known = new Set(orders.map(o => o.id));
      const changed = JSON.stringify([s, r.orders]) !== JSON.stringify([state, orders]);
      state = s; orders = r.orders; $('net').hidden = true;
      if (changed || !loaded) { renderShell(); renderLive(); if (view === 'menu') renderMenu(); }
      else renderAges();
      if (waiting().some(o => !known.has(o.id))) ring();
      loaded = true;
    } catch (e) {
      if (e.denied) return leave(e.message);
      $('net').hidden = false;
    }
    if (running) timer = setTimeout(refresh, live && $('net').hidden ? 30000 : 5000);
  }
  function listen() {
    channel = client.channel('commandes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => refresh())
      .subscribe(s => { const was = live; live = s === 'SUBSCRIBED'; if (live && !was) refresh(); });
  }

  // ---------- Actions ----------
  async function act(btn, fn, args, ok) {
    if (btn) btn.disabled = true;
    try { await call(fn, args); if (ok) toast(ok); return true; }
    catch (e) { if (e.denied) leave(e.message); else toast(e.message); return false; }
    finally { if (btn) btn.disabled = false; if (running) { await refresh(); if (view === 'history') loadHistory(); } }
  }
  const setStatus = (o, to) => e => act(e.currentTarget, 'admin_set_status', { p_id: o.id, p_from: o.status, p_to: to, p_reason: '' });
  const callLink = (o, cls) => o.tel && h('a', { class: 'btn ' + cls, href: 'tel:+213' + o.tel.slice(1),
    onclick: () => { handled.add(o.id); setTimeout(renderLive); } }, icon('phone'), 'Appeler ' + telLisible(o.tel).replaceAll(' ', '\u00a0'));
  function waLink(o) {
    if (!o.tel) return null;
    const text = `Bonjour ${o.prenom}, ici le restaurant Capri. Nous avons bien reçu votre commande n° ${o.number} (${da(o.total)}). Pouvez-vous la confirmer ?`;
    return h('a', { class: 'btn', target: '_blank', rel: 'noopener', href: `https://wa.me/213${o.tel.slice(1)}?text=${encodeURIComponent(text)}` },
      h('i', { class: 'fab fa-whatsapp', 'aria-hidden': 'true' }), 'WhatsApp');
  }

  function openDialog(title, ...content) {
    dlg.replaceChildren(h('h2', { id: 'dlgTitle' }, title), ...content);
    if (!dlg.open) dlg.showModal();
  }
  const closeBtn = label => h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, label);

  // « Supprimer » annule la commande : elle quitte l'écran mais reste dans l'historique.
  function removeDialog(o) {
    openDialog('Êtes-vous sûr de supprimer cette commande ?',
      h('p', { class: 'sure' }, h('b', {}, `N° ${o.number}, ${`${o.prenom} ${o.nom}`.trim()}`), h('br'), `Total : ${da(o.total)}`, h('br'), 'Elle ne sera pas préparée.'),
      h('div', { class: 'sure-acts' }, h('button', { type: 'button', class: 'btn', autofocus: true, onclick: () => dlg.close() }, 'Non, la garder'),
        h('button', { type: 'button', class: 'btn yes', onclick: async e => {
          await act(e.currentTarget, 'admin_set_status', { p_id: o.id, p_from: o.status, p_to: 'annulee', p_reason: o.missed_calls ? 'pas_de_reponse' : 'autre' }, `Commande n° ${o.number} supprimée`);
          dlg.close(); } }, 'Oui, supprimer')));
  }
  // La base garde ses étapes (prête, en livraison) : un seul bouton les franchit dans l'ordre.
  // Si le réseau coupe au milieu, la commande reste à l'écran et le même bouton reprend où il s'est arrêté.
  async function finish(btn, o) {
    const path = ['en_preparation', 'prete', ...(o.mode === 'livraison' ? ['en_livraison'] : []), 'livree'];
    btn.disabled = true;
    try {
      for (let i = path.indexOf(o.status); i < path.length - 1; i++) await call('admin_set_status', { p_id: o.id, p_from: path[i], p_to: path[i + 1], p_reason: '' });
      toast(`Commande n° ${o.number} terminée`);
    } catch (e) { if (e.denied) leave(e.message); else toast(e.message); }
    finally { btn.disabled = false; if (running) await refresh(); }
  }

  function editDialog(o) {
    let mode = o.mode, zone = o.zone || 'ville';
    const far = state.menu.delivery_fee_far;
    const items = new Map(o.items.map(i => [i.product_id, { name: i.name, price: i.unit_price, qty: i.qty, place: i.place }]));
    const list = h('div'), total = h('div'), err = h('p', { class: 'err', role: 'alert' });
    const addr = h('input', { id: 'eAddr', maxlength: 200, value: o.addr }), note = h('textarea', { id: 'eNote', rows: 2, maxlength: 300 }, o.note);
    const addrField = h('div', { class: 'field' }, h('label', { for: 'eAddr' }, o.lat ? 'Précisions pour le livreur (la position est gardée)' : 'Adresse de livraison'), addr);
    const modeSel = h('select', { id: 'eMode', onchange: e => { mode = e.target.value; draw(); } },
      h('option', { value: 'livraison', selected: mode === 'livraison' }, 'Livraison'),
      h('option', { value: 'emporter', selected: mode === 'emporter' }, 'À emporter'));
    const zoneField = h('div', { class: 'field' }, h('label', { for: 'eZone' }, 'Zone de livraison'), h('select', { id: 'eZone', onchange: e => { zone = e.target.value; draw(); } },
      h('option', { value: 'ville', selected: zone === 'ville' }, 'Tizi Ouzou ville'), h('option', { value: 'alentours', selected: zone === 'alentours' }, 'Alentours')));
    const addSel = h('select', { id: 'eAdd', onchange: e => {
      const p = state.menu.products.find(x => x.id === e.target.value);
      e.target.value = '';
      if (!p) return;
      if (items.has(p.id)) items.get(p.id).qty++; else items.set(p.id, { name: p.name, price: p.price, qty: 1, place: p.place });
      draw();
    } }, h('option', { value: '' }, 'Choisir un plat…'), Object.entries(PLACES).flatMap(([k, pl]) => Object.entries(pl.cats).map(([c, [label]]) => [k, c, pl.name + ' : ' + label])).map(([k, c, label]) =>
      h('optgroup', { label }, state.menu.products.filter(p => p.place === k && p.category === c && p.available).map(p => h('option', { value: p.id }, `${p.name}, ${da(p.price)}`)))));
    const step = (id, d) => () => {
      const i = items.get(id);
      i.qty = Math.min(50, i.qty + d);
      if (i.qty < 1) items.delete(id);
      draw();
    };
    const save = h('button', { type: 'button', class: 'btn main', onclick: async () => {
      save.disabled = true; err.textContent = '';
      const p = { mode, ...(far === undefined ? {} : { zone }), addr: addr.value, note: note.value, items: [...items].map(([id, i]) => ({ id, qty: i.qty })) };
      try {
        await call('admin_edit_order', { p_id: o.id, p_from: o.status, p });
        dlg.close(); toast(`Commande n° ${o.number} modifiée`); refresh();
      } catch (e) { err.textContent = e.message; save.disabled = false; }
    } }, 'Enregistrer');
    function draw() {
      list.replaceChildren(...[...items].map(([id, i]) => h('div', { class: 'edit-row' },
        h('span', {}, i.name, h('br'), h('small', {}, PLACES[i.place].name + ', ' + da(i.price * i.qty))),
        h('div', { class: 'qty' },
          h('button', { type: 'button', class: 'btn', 'aria-label': 'Retirer un ' + i.name, onclick: step(id, -1) }, '−'), h('b', {}, String(i.qty)),
          h('button', { type: 'button', class: 'btn', 'aria-label': 'Ajouter un ' + i.name, onclick: step(id, 1) }, '+')))));
      addrField.hidden = mode !== 'livraison'; zoneField.hidden = mode !== 'livraison' || far === undefined;
      const fee = mode === 'emporter' ? 0 : o.mode === 'livraison' && zone === (o.zone || 'ville') ? o.delivery_fee : zone === 'alentours' ? far : state.menu.delivery_fee;
      const sub = [...items.values()].reduce((s, i) => s + i.price * i.qty, 0);
      total.replaceChildren(...[fee && h('div', { class: 'row' }, h('span', {}, 'Livraison'), h('span', {}, da(fee))),
        h('div', { class: 'row total' }, h('span', {}, 'Nouveau total'), h('b', {}, da(sub + fee)))].filter(Boolean));
      save.disabled = !items.size;
    }
    openDialog(`Modifier la commande n° ${o.number}`, list,
      h('div', { class: 'field' }, h('label', { for: 'eAdd' }, 'Ajouter un plat'), addSel),
      h('div', { class: 'field' }, h('label', { for: 'eMode' }, 'Mode'), modeSel), zoneField, addrField,
      h('div', { class: 'field' }, h('label', { for: 'eNote' }, 'Instructions du client'), note),
      total, err, h('div', { class: 'dlg-acts' }, closeBtn('Ne rien changer'), save));
    draw();
  }

  // ---------- Affichage ----------
  function actions(o) {
    const b = (label, ic, fn, cls = '') => h('button', { type: 'button', class: 'btn ' + cls, onclick: fn }, icon(ic), label);
    const remove = b('Supprimer', 'trash', () => removeDialog(o), 'wide del-big'), accept = b('Accepter', 'check', setStatus(o, 'en_preparation'), 'wide ok');
    switch (o.status) {
      case 'nouveau': return [o.tel ? callLink(o, 'main wide') : waiting().includes(o) && b('Vu, j\'attends son appel', 'bell-slash', () => { handled.add(o.id); renderLive(); }, 'wide'), accept, remove];
      case 'en_preparation': case 'prete': case 'en_livraison':
        return [b(o.mode === 'livraison' ? 'Livrée et payée' : 'Récupérée et payée', 'check', e => finish(e.currentTarget, o), 'wide ok')];
      default: return [callLink(o, ''), waLink(o)];
    }
  }
  // Le reste sert rarement : rangé sous « Autres actions » pour ne pas gêner.
  function moreActions(o) {
    const b = (label, ic, fn, cls = '') => h('button', { type: 'button', class: 'btn ' + cls, onclick: fn }, icon(ic), label);
    const neu = o.status === 'nouveau';
    return h('div', { class: 'btns' }, ['nouveau', 'en_preparation'].includes(o.status) && b('Modifier', 'pen', () => editDialog(o)),
      neu && o.tel && b('Pas de réponse', 'phone-slash', e => act(e.currentTarget, 'admin_missed_call', { p_id: o.id }, 'Appel sans réponse noté')),
      !neu && callLink(o, ''), waLink(o), !neu && b('Supprimer', 'trash', () => removeDialog(o), 'danger'));
  }
  function card(o, past) {
    const blocked = o.tel && state.blocked.includes(o.tel), s = n => n > 1 ? 's' : '';
    const when = past
      ? h('span', { class: 'ago' }, new Date(o.created_at).toLocaleDateString('fr-FR', { timeZone: 'Africa/Algiers' }) + ' ' + hour(o.created_at))
      : h('span', { class: 'ago', 'data-at': o.created_at }, ago(o.created_at));
    return h('article', { class: 'card' + (!past && waiting().includes(o) ? ' fresh' : ''), 'data-no': o.number },
      h('div', { class: 'top' }, o.tel ? [h('span', { class: 'no' }, 'n° ' + o.number), h('span', { class: 'name' }, `${o.prenom} ${o.nom}`.trim())] : h('span', { class: 'no big' }, 'n° ' + o.number), when),
      h('div', { class: 'meta' }, h('strong', {}, o.mode === 'livraison' ? 'Livraison' + ({ ville: ' en ville', alentours: ' aux alentours' }[o.zone] || '') : 'À emporter'), o.addr && ` : ${o.addr}`,
        past && h('span', { class: 'soft' }, ` (${STATUS(o)}${o.cancel_reason ? ', ' + MOTIFS[o.cancel_reason].toLowerCase() : ''})`),
        !past && !o.tel && o.status === 'nouveau' && h('span', { class: 'soft' }, ` (s'annule seule à ${hour(+new Date(o.created_at) + 30 * 60000)} sans appel)`),
        o.missed_calls > 0 && o.status === 'nouveau' && h('span', { class: 'flag' }, `${o.missed_calls} appel${s(o.missed_calls)} sans réponse, dernier à ${hour(o.last_call_at)}`),
        o.bad_orders > 0 && h('span', { class: 'flag' }, `Attention : ${o.bad_orders} commande${s(o.bad_orders)} non confirmée${s(o.bad_orders)} auparavant avec ce numéro`)),
      o.lat && h('a', { class: 'btn pos', target: '_blank', rel: 'noopener', href: `https://www.google.com/maps?q=${o.lat},${o.lng}` }, icon('location-dot'), 'Voir la position du client'),
      o.note && h('p', { class: 'note' }, icon('comment'), ' ', o.note),
      byPlace(o.items).map(([k, rows]) => h('div', { class: 'place place-' + k }, h('div', { class: 'place-name' }, icon(PLACES[k].icon), PLACES[k].name),
        rows.map(i => h('div', { class: 'row' }, h('span', {}, h('b', {}, i.qty + ' × '), i.name), h('span', {}, da(i.unit_price * i.qty)))))),
      o.delivery_fee > 0 && h('div', { class: 'row' }, h('span', {}, 'Livraison'), h('span', {}, da(o.delivery_fee))),
      h('div', { class: 'row total' }, h('span', {}, 'Total'), h('b', {}, da(o.total))),
      h('div', { class: 'acts' }, actions(o)),
      h('details', { class: 'more' }, h('summary', {}, past ? 'Détail des étapes' : 'Autres actions'), !past && moreActions(o), (o.events || []).map(e => h('div', {}, hour(e.at) + ' : ' + e.label)),
        state.role === 'responsable' && o.tel && h('button', { type: 'button', class: 'btn danger', onclick: e => blockPhone(e.currentTarget, o.tel, !blocked) },
          blocked ? 'Débloquer ce numéro' : 'Bloquer ce numéro')),
      past && state.role === 'responsable' && h('button', { type: 'button', class: 'btn danger del', onclick: () => deleteDialog(o) }, icon('trash'), 'Supprimer'));
  }
  function deleteDialog(o) {
    openDialog(`Supprimer la commande n° ${o.number} ?`, h('p', {}, 'Pour enlever un essai. Elle disparaît de l\'historique et des statistiques, et on ne peut pas la récupérer.'),
      h('div', { class: 'dlg-acts' }, closeBtn('Garder'), h('button', { type: 'button', class: 'btn danger', onclick: async e => {
        await act(e.currentTarget, 'admin_delete_order', { p_id: o.id }, `Commande n° ${o.number} supprimée`); dlg.close(); } }, 'Supprimer définitivement')));
  }
  const blockPhone = (btn, tel, on) => act(btn, 'admin_block_phone', { p_tel: tel, p_blocked: on }, on ? 'Numéro bloqué pour les commandes en ligne' : 'Numéro débloqué');
  const fill = (el, cards, empty) => el.replaceChildren(...(cards.length ? cards : [h('p', { class: 'empty' }, empty)]));
  function renderAges() { document.querySelectorAll('[data-at]').forEach(e => { e.textContent = ago(e.dataset.at); }); }
  function renderLive() {
    // La plus récente en haut de chaque colonne.
    const by = (...st) => orders.filter(o => st.includes(o.status)).sort((x, y) => y.number - x.number);
    const neu = by('nouveau'), run = by('en_preparation', 'prete', 'en_livraison');
    $('nNew').textContent = neu.length || ''; $('nRun').textContent = run.length || '';
    fill($('listNew'), neu.map(o => card(o)), 'Aucune nouvelle commande. Ça sonne dès qu\'il y en a une.');
    fill($('listRun'), run.map(o => card(o)), 'Rien à préparer.');
    document.title = (neu.length ? `(${neu.length}) À appeler — ` : 'Commandes — ') + 'Capri';
  }
  function suspendDialog() {
    openDialog('Suspendre les commandes ?', h('p', {}, 'Les clients ne pourront plus commander en ligne jusqu\'à la réouverture.'),
      h('div', { class: 'dlg-acts' }, closeBtn('Rester ouvert'), h('button', { type: 'button', class: 'btn danger',
        onclick: async e => { await act(e.currentTarget, 'admin_set_open', { p_open: false }, 'Commandes suspendues'); dlg.close(); } }, 'Suspendre')));
  }
  function renderShell() {
    const open = state.menu.orders_open, btn = $('openBtn');
    $('closedBar').hidden = open; $('navHist').hidden = state.role !== 'responsable'; backupBar();
    btn.hidden = state.role !== 'responsable';
    btn.textContent = open ? 'Suspendre les commandes' : 'Rouvrir les commandes';
    btn.onclick = open ? suspendDialog : () => act(btn, 'admin_set_open', { p_open: true }, 'Commandes rouvertes');
  }
  const plain = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  let menuPlace = 'capri';
  function priceDialog(p) {
    const input = h('input', { id: 'newPrice', inputmode: 'numeric', autocomplete: 'off', value: String(p.price) });
    const err = h('p', { class: 'err', role: 'alert' }), save = h('button', { class: 'btn main' }, 'Enregistrer');
    let confirmed = 0;
    const submit = async e => {
      e.preventDefault();
      const raw = input.value.replace(/\s/g, ''), n = /^\d+$/.test(raw) ? Number(raw) : 0;
      if (n < 10 || n > 100000) { err.textContent = 'Écrivez un prix en chiffres, entre 10 et 100 000 DA.'; return input.focus(); }
      // Un zéro en trop ou en moins se corrige avant d'arriver chez les clients.
      if (n !== confirmed && (n > p.price * 3 || n * 3 < p.price)) {
        confirmed = n; err.textContent = `${da(n)}, c'est très différent de ${da(p.price)}. Si c'est bien le prix, appuyez encore sur Enregistrer.`; return;
      }
      if (await act(save, 'admin_set_price', { p_product: p.id, p_price: n }, `${p.name} : ${da(n)}, visible sur le site`)) dlg.close();
      else err.textContent = 'Le prix n\'a pas été changé.';
    };
    openDialog(p.name, h('form', { onsubmit: submit }, h('p', {}, `${PLACES[p.place].name}, prix actuel : ${da(p.price)}`),
      h('label', { for: 'newPrice' }, 'Nouveau prix (DA)'), input, err, h('div', { class: 'dlg-acts' }, closeBtn('Retour'), save)));
    input.select();
  }
  function renderMenu() {
    if (!state) return;
    const q = plain($('menuQ').value.trim()), found = state.menu.products.filter(p => p.place === menuPlace && plain(p.name).includes(q) && (!$('menuOff').checked || !p.available));
    document.querySelectorAll('[data-place]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.place === menuPlace)));
    const cats = Object.entries(PLACES[menuPlace].cats).filter(([c]) => found.some(p => p.category === c));
    $('menuList').replaceChildren(...(cats.length ? [] : [h('p', { class: 'empty' }, 'Aucun produit ne correspond.')]), ...cats.flatMap(([c, [label]]) => [h('h3', {}, label),
      ...found.filter(p => p.category === c).map(p => h('div', { class: 'menu-row' + (p.available ? '' : ' off') },
        h('span', {}, p.name),
        state.role === 'responsable' ? h('button', { type: 'button', class: 'btn price', 'aria-label': `Changer le prix : ${p.name}, ${da(p.price)}`, onclick: () => priceDialog(p) }, da(p.price), icon('pen'))
          : h('span', { class: 'price' }, da(p.price)),
        h('button', { type: 'button', class: 'btn', 'aria-label': (p.available ? 'Marquer épuisé : ' : 'Remettre en vente : ') + p.name,
          onclick: e => act(e.currentTarget, 'admin_set_available', { p_product: p.id, p_available: !p.available }) }, p.available ? 'Disponible' : 'Épuisé')))]));
    const blocked = state.role === 'responsable' ? state.blocked : [];
    $('blockedBox').replaceChildren(...(blocked.length ? [h('h3', {}, 'Numéros bloqués')] : []), ...blocked.map(t => h('div', { class: 'menu-row' },
      h('span', {}, telLisible(t)), h('button', { type: 'button', class: 'btn', onclick: e => blockPhone(e.currentTarget, t, false) }, 'Débloquer'))));
  }

  // ---------- Horaires ----------
  const { JOURS, SEMAINE } = CapriHoraires;
  function renderHours() {
    if (!state) return;
    const manager = state.role === 'responsable';
    $('hoursList').replaceChildren(...SEMAINE.map(d => {
      const t = state.menu.hours[d], day = JOURS[d], times = h('div', { class: 'times' },
        h('input', { type: 'time', id: 'o' + d, 'aria-label': 'Ouverture ' + day, value: t?.[0] ?? '11:30', disabled: !manager }), h('span', {}, 'à'),
        h('input', { type: 'time', id: 'c' + d, 'aria-label': 'Fermeture ' + day, value: t ? t[1].replace('24:00', '00:00') : '22:00', disabled: !manager }));
      const off = h('span', { class: 'times closed' }, 'Fermé toute la journée');
      const box = h('input', { type: 'checkbox', id: 'd' + d, checked: Boolean(t), disabled: !manager, onchange: () => sync() });
      const sync = () => { times.hidden = !box.checked; off.hidden = box.checked; };
      sync();
      return h('div', { class: 'day' }, h('label', { class: 'check', for: 'd' + d }, box, day[0].toUpperCase() + day.slice(1)), times, off);
    }));
    $('hoursSave').hidden = !manager; $('hoursErr').textContent = manager ? '' : 'Seul le responsable peut changer les horaires.';
  }
  async function saveHours(e) {
    e.preventDefault();
    const hours = {}; $('hoursErr').textContent = '';
    for (const d of SEMAINE) {
      if (!$('d' + d).checked) continue;
      const o = $('o' + d).value, c = $('c' + d).value === '00:00' ? '24:00' : $('c' + d).value;
      if (!o || !c || o >= c) { $('hoursErr').textContent = `Vérifiez ${JOURS[d]} : la fermeture doit être après l'ouverture, et avant minuit.`; $('c' + d).focus(); return; }
      hours[d] = [o, c];
    }
    if (await act($('hoursSave'), 'admin_set_hours', { p_hours: hours }, 'Horaires enregistrés')) renderHours();
  }

  // ---------- Sauvegarde : responsable seulement, rappel chaque semaine ----------
  function backupBar() {
    const last = state.last_backup, jours = last ? Math.floor((Date.now() - new Date(last)) / 864e5) : Infinity;
    $('backupBar').hidden = state.role !== 'responsable' || last === undefined || jours < 7;
    $('backupInfo').textContent = last ? 'Dernière sauvegarde : ' + new Date(last).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Algiers' }) + '.' : 'Aucune sauvegarde pour le moment.';
  }
  async function backup(e) {
    const btn = e.currentTarget; btn.disabled = true;
    try {
      const data = await call('admin_backup'), url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
      const a = h('a', { href: url, download: `sauvegarde-capri-${today()}.json` });
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
      state.last_backup = data.date; backupBar();
      toast(`Sauvegarde téléchargée : ${data.orders.length} commande${data.orders.length > 1 ? 's' : ''}. Gardez ce fichier en lieu sûr.`);
    } catch (err) { if (err.denied) leave(err.message); else toast(err.message); }
    finally { btn.disabled = false; }
  }

  // ---------- Historique et statistiques : responsable seulement ----------
  const monthName = m => { const s = new Date(m + '-15T12:00:00Z').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' }); return s[0].toUpperCase() + s.slice(1); };
  function pickMonth() {
    const m = $('month').value, [y, n] = m.split('-').map(Number);
    $('from').value = m + '-01'; $('to').value = m + '-' + new Date(Date.UTC(y, n, 0)).getUTCDate();
    loadHistory();
  }
  function fillMonths() {
    const [y, n] = today().split('-').map(Number);
    $('month').replaceChildren(...Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(y, n - 1 - i, 1)).toISOString().slice(0, 7)).map(m => h('option', { value: m }, monthName(m))));
  }
  function renderStats(s) {
    const tile = (label, value, hint) => h('div', { class: 'tile' }, h('span', {}, label), h('strong', {}, value), hint && h('small', {}, hint));
    const months = s.months.slice(0, s.months.findLastIndex(m => m.delivered) + 1), max = Math.max(1, ...months.map(m => m.revenue));
    $('stats').replaceChildren(
      h('div', { class: 'tiles' }, tile('Ventes', da(s.revenue), Object.entries(PLACES).filter(([k]) => s.places[k]).map(([k, p]) => p.name + ' ' + da(s.places[k])).join(', ')),
        tile('Commandes terminées', String(s.delivered), 'sur ' + s.orders + ' reçue' + (s.orders > 1 ? 's' : '')),
        tile('Panier moyen', s.delivered ? da(Math.round(s.revenue / s.delivered)) : '–'), tile('Annulées', String(s.cancelled))),
      h('div', { class: 'stat-cols' },
        h('div', {}, h('h3', {}, 'Plats les plus vendus'), s.top.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Plat'), h('th', {}, 'Vendus'), h('th', {}, 'Ventes'))),
          h('tbody', {}, s.top.map(t => h('tr', {}, h('td', {}, t.name, h('small', {}, ' ' + PLACES[t.place].name)), h('td', {}, String(t.qty)), h('td', {}, da(t.revenue)))))) : h('p', { class: 'soft' }, 'Rien de vendu ce mois-ci.')),
        h('div', {}, h('h3', {}, 'Mois par mois'), months.length ? h('table', { class: 'months' }, h('thead', {}, h('tr', {}, h('th', {}, 'Mois'), h('th', {}, 'Commandes'), h('th', {}, 'Ventes'))),
          h('tbody', {}, months.map(m => h('tr', {}, h('td', {}, monthName(m.month), m.revenue > 0 && h('span', { class: 'mbar', style: `width:${m.revenue / max * 100}%` })), h('td', {}, String(m.delivered)), h('td', {}, da(m.revenue)))))) : h('p', { class: 'soft' }, 'Les mois s\'ajoutent ici au fur et à mesure.'))));
  }
  let histRun = 0;
  async function loadHistory() {
    const run = ++histRun, from = $('from').value, to = $('to').value;
    if (!from || !to || state?.role !== 'responsable') return;
    try {
      const [r, s] = await Promise.all([call('admin_orders', { p_from: from, p_to: to < from ? from : to }), call('admin_stats', { p_month: $('month').value + '-01' })]);
      if (run === histRun && running) { hist = r; renderStats(s); renderHistory(); }
    } catch (e) { if (e.denied) leave(e.message); else toast(e.message); }
  }
  function renderHistory() {
    if (!hist) return;
    const st = $('fStatus').value, q = $('q').value.trim().toLowerCase(), digits = q.replace(/\D/g, '');
    const okStatus = o => !st || (st === 'cours' ? !['livree', 'annulee'].includes(o.status) : o.status === st);
    const okText = o => !q || `${o.prenom} ${o.nom}`.toLowerCase().includes(q) || String(o.number) === digits || (digits.length > 2 && (o.tel || '').includes(digits));
    const list = hist.orders.filter(o => okStatus(o) && okText(o)).reverse();
    $('sum').replaceChildren(h('b', {}, String(hist.count)), ` commande${hist.count > 1 ? 's' : ''} sur la période, dont `,
      h('b', {}, String(hist.delivered)), ` terminée${hist.delivered > 1 ? 's' : ''} pour `, h('b', {}, da(hist.revenue)),
      hist.count > hist.orders.length ? '. Seules les 500 dernières sont affichées, réduisez la période.' : '.');
    fill($('listHist'), list.map(o => card(o, true)), 'Aucune commande ne correspond.');
  }
  function show(v) {
    view = v;
    for (const id of ['live', 'history', 'menu', 'hours']) $(id).hidden = id !== v;
    document.querySelectorAll('nav button').forEach(b => b.dataset.view === v ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
    if (v === 'history') loadHistory();
    if (v === 'menu') renderMenu();
    if (v === 'hours') renderHours();
  }

  // ---------- Session ----------
  async function enter() {
    try { await call('admin_state'); } catch (e) { if (e.denied) return leave('Ce compte n\'a pas accès aux commandes.'); }
    running = true; loaded = false;
    $('login').hidden = true; $('app').hidden = false;
    fillMonths(); pickMonth();
    show('live'); soundBar(); keepAwake(); listen(); refresh();
  }
  async function leave(msg = '') {
    running = false; live = false; clearTimeout(timer);
    if (channel) { client.removeChannel(channel); channel = null; }
    if (dlg.open) dlg.close();
    await client.auth.signOut({ scope: 'local' }).catch(() => {});
    orders = []; state = null; hist = null;
    for (const id of ['listNew', 'listRun', 'listHist', 'stats', 'menuList', 'blockedBox']) $(id).replaceChildren();
    document.title = 'Commandes — Capri';
    $('app').hidden = true; $('login').hidden = false; $('loginErr').textContent = msg;
  }
  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    unlock();
    $('loginBtn').disabled = true; $('loginErr').textContent = '';
    try {
      const { error } = await client.auth.signInWithPassword({ email: $('email').value.trim(), password: $('pwd').value });
      if (error) $('loginErr').textContent = error.status === 400 ? 'Email ou mot de passe incorrect.' : 'Connexion impossible. Vérifiez votre réseau.';
      else { $('pwd').value = ''; await enter(); }
    } finally { $('loginBtn').disabled = false; }
  });
  $('logout').addEventListener('click', () => leave());
  const testRing = () => unlock().then(() => ring(true));
  $('soundBtn').addEventListener('click', testRing); $('ringTest').addEventListener('click', testRing);
  // Le navigateur coupe le son à chaque ouverture de la page : le premier appui, où que ce soit, le rétablit.
  document.addEventListener('click', () => { if (running && audio?.state !== 'running') unlock().catch(() => {}); });
  document.querySelectorAll('nav button').forEach(b => b.addEventListener('click', () => show(b.dataset.view)));
  $('filters').addEventListener('submit', e => e.preventDefault());
  $('month').addEventListener('change', pickMonth);
  for (const id of ['backupBtn', 'backupNow']) $(id).addEventListener('click', backup);
  $('from').addEventListener('change', loadHistory); $('to').addEventListener('change', loadHistory);
  $('menuQ').addEventListener('input', renderMenu); $('menuOff').addEventListener('change', renderMenu);
  document.querySelectorAll('[data-place]').forEach(b => b.addEventListener('click', () => { menuPlace = b.dataset.place; renderMenu(); }));
  $('hoursForm').addEventListener('submit', saveHours);
  $('fStatus').addEventListener('change', renderHistory); $('q').addEventListener('input', renderHistory);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && running) { keepAwake(); refresh(); } });
  addEventListener('offline', () => { if (running) $('net').hidden = false; });
  addEventListener('online', () => { if (running) refresh(); });

  if (!client) {
    $('login').hidden = false; $('loginBtn').disabled = true;
    $('loginErr').textContent = 'La base de données n\'est pas encore branchée (js/config.js).';
    return;
  }
  if (cfg.demo) { $('email').value = cfg.demo.email; $('pwd').value = cfg.demo.password; }
  client.auth.getSession().then(({ data }) => data.session ? enter() : ($('login').hidden = false));
})();
