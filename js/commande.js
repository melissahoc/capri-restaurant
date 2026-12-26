(() => {
  const { h, icon, da, call, store, PLACES, byPlace } = Capri;
  const $ = id => document.getElementById(id);
  let menu = null, place = new URLSearchParams(location.search).get('lieu') === 'amarenas' ? 'amarenas' : 'capri', cat = Object.keys(PLACES[place].cats)[0], mode = store.get('capri_mode', 'livraison'), zone = store.get('capri_zone', 'ville'), sending = false;
  let cart = store.get('capri_panier', {}); // { idProduit: quantité }

  const product = id => menu.products.find(p => p.id === id);
  const lines = () => Object.entries(cart).map(([id, qty]) => ({ p: product(id), qty }));
  const zones = () => menu.delivery_fee_far !== undefined;
  const canOrder = () => menu && menu.orders_open && menu.in_hours;

  function notice(text, kind = '') {
    const n = $('orderNotice');
    n.textContent = text; n.className = 'order-notice ' + kind; n.hidden = !text;
  }

  // ---------- Carte ----------
  function visual(p) {
    const [, ic] = PLACES[p.place].cats[p.category];
    const tile = h('div', { class: 'item-img item-img-icon' }, icon(ic));
    const photo = p.image || window.CAPRI_PHOTOS?.[p.id];
    if (!photo) return tile;
    const img = h('img', { class: 'item-img', alt: '', loading: 'lazy', width: 72, height: 72, onerror: () => img.replaceWith(tile),
      src: /^[\w-]+$/.test(photo) ? `https://images.unsplash.com/photo-${photo}?w=144&h=144&fit=crop&auto=format` : photo });
    return img;
  }
  function renderPlaces() {
    document.body.dataset.lieu = place;
    $('places').replaceChildren(...Object.entries(PLACES).map(([k, p]) => h('button', { type: 'button', class: 'place-btn place-' + k, 'aria-pressed': String(k === place),
      onclick: () => { if (k !== place || $('search').value) { $('search').value = ''; place = k; cat = Object.keys(p.cats)[0]; history.replaceState(null, '', '?lieu=' + k); renderPlaces(); renderNav(); renderItems(); $('places').querySelector('[aria-pressed=true]').focus(); } } },
      icon(p.icon), h('strong', {}, p.name), h('span', {}, p.kind))));
  }
  function renderNav() {
    $('menuNav').replaceChildren(...Object.entries(PLACES[place].cats).map(([k, [label]]) =>
      h('button', { type: 'button', class: 'menu-nav-btn' + (k === cat ? ' active' : ''), 'aria-pressed': String(k === cat),
        onclick: () => { cat = k; renderNav(); renderItems(); $('menuNav').querySelector('.active').focus(); } }, label)));
  }
  // Recherche dans les deux cartes, sans tenir compte des accents ni des majuscules.
  const plain = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replaceAll('œ', 'oe');
  function found() {
    const words = plain($('search').value).split(/\s+/).filter(Boolean).map(w => w.length > 3 ? w.replace(/s$/, '') : w);
    if (!words.length) return null;
    const inName = p => words.every(w => plain(p.name).includes(w));
    return menu.products.filter(p => { const t = plain([p.name, PLACES[p.place].name, PLACES[p.place].cats[p.category][0]].join(' ')); return words.every(w => t.includes(w)); })
      .sort((a, b) => inName(b) - inName(a) || (b.place === place) - (a.place === place));
  }
  function renderItems() {
    const hits = found(), list = hits || menu.products.filter(p => p.place === place && p.category === cat);
    $('menuNav').hidden = !!hits;
    const info = hits && h('p', { class: 'search-info', role: 'status' }, hits.length ? `${hits.length} résultat${hits.length > 1 ? 's' : ''} chez Capri et Amarenas` : 'Aucun produit trouvé. Essayez un seul mot, par exemple « pizza ».');
    $('items').replaceChildren(...(info ? [info] : []), ...list.map(p => {
      const glace = p.place === 'amarenas';
      // Toucher n'importe où sur le plat l'ajoute ; le bouton « + » sert au clavier et aux lecteurs d'écran.
      const card = h('div', { onclick: () => p.available && add(p, card), class: 'item-card' + (p.available ? ' can-add' : '') + (glace ? ' glace-card' : '') + (p.available ? '' : ' item-off') }, visual(p),
        h('div', { class: 'item-card-body' }, h('div', { class: 'item-name' }, p.name), hits && h('div', { class: 'item-place' }, PLACES[p.place].name),
          p.description && h('div', { class: 'item-desc' }, p.description),
          h('div', { class: 'item-footer' }, h('div', { class: 'item-price' + (glace ? ' item-price-glace' : '') }, p.available ? da(p.price) : 'Indisponible'),
            p.available && h('button', { type: 'button', class: 'btn-add' + (glace ? ' btn-add-glace' : ''), 'aria-label': 'Ajouter ' + p.name }, '+'))));
      return card;
    }));
  }
  let addedTimer;
  function pop(el) { el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); }
  function add(p, card) {
    const btn = card.querySelector('.btn-add');
    if ((cart[p.id] || 0) >= 20) return added('Quantité limitée à 20 par plat');
    cart[p.id] = (cart[p.id] || 0) + 1;
    card.classList.remove('adding'); void card.offsetWidth; card.classList.add('adding');
    btn.textContent = '✓'; btn.classList.add('done');
    setTimeout(() => { btn.textContent = '+'; btn.classList.remove('done'); }, 700);
    $('cartLive').textContent = 'Ajouté au panier : ' + p.name;
    renderCart();
    added(`✓ Ajouté : ${p.name}${cart[p.id] > 1 ? ' (' + cart[p.id] + ')' : ''}`);
    pop($('cartBar')); pop($('cartTitle'));
  }
  function added(text) {
    const el = $('added');
    el.hidden = true; void el.offsetWidth; el.textContent = text; el.hidden = false;
    clearTimeout(addedTimer); addedTimer = setTimeout(() => { el.hidden = true; }, 1600);
  }

  // ---------- Panier ouvert par-dessus la carte (téléphone et tablette) ----------
  const small = matchMedia('(max-width:1024px)');
  function sheet(open) {
    if (open === $('cartPanel').classList.contains('open')) return;
    $('cartPanel').classList.toggle('open', open); $('cartShade').hidden = !open;
    document.body.style.overflow = open ? 'hidden' : '';
    for (const el of document.querySelectorAll('.navbar, .order-inner > :first-child, footer')) el.inert = open;
    if (open) { $('cartPanel').setAttribute('role', 'dialog'); $('cartPanel').setAttribute('aria-modal', 'true'); $('cartTitle').focus({ preventScroll: true }); }
    else { $('cartPanel').removeAttribute('role'); $('cartPanel').removeAttribute('aria-modal'); if (!$('cartBar').hidden) $('cartBar').focus({ preventScroll: true }); }
  }

  // ---------- Panier ----------
  function change(id, d) {
    cart[id] += d;
    if (cart[id] <= 0) delete cart[id];
    cart[id] = cart[id] > 20 ? 20 : cart[id];
    if (!cart[id]) delete cart[id];
    renderCart();
  }
  // Annule avant l'envoi : rien n'est encore parti au restaurant.
  function askCancel(open) {
    $('cartConfirm').hidden = !open; $('cartCancel').hidden = open || sending || !Object.keys(cart).length;
    (open ? $('cancelNo') : $('cartCancel').hidden ? $('cartTitle') : $('cartCancel')).focus({ preventScroll: true });
  }
  function cancelCart() {
    if (sending) return;
    cart = {}; $('clientNote').value = ''; store.del('capri_envoi');
    clearErrors(); notice(''); renderCart();
    if (!small.matches) $('cartTitle').focus({ preventScroll: true });
    $('cartLive').textContent = 'Commande annulée, votre panier est vide.'; added('Commande annulée');
  }
  function renderCart() {
    store.set('capri_panier', cart); store.set('capri_mode', mode); store.set('capri_zone', zone);
    const ls = lines(), sub = ls.reduce((s, l) => s + l.p.price * l.qty, 0), fee = mode !== 'livraison' ? 0 : zones() && zone === 'alentours' ? menu.delivery_fee_far : menu.delivery_fee;
    const n = ls.reduce((s, l) => s + l.qty, 0);
    document.querySelectorAll('.delivery-opt[data-mode]').forEach(b => {
      b.classList.toggle('selected', b.dataset.mode === mode); b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
    });
    document.querySelectorAll('[data-zone]').forEach(b => { b.classList.toggle('selected', b.dataset.zone === zone); b.setAttribute('aria-pressed', String(b.dataset.zone === zone)); });
    $('feeOption').textContent = 'dès ' + da(menu.delivery_fee); $('feeVille').textContent = da(menu.delivery_fee); $('feeAlentours').textContent = da(menu.delivery_fee_far ?? 500);
    $('zones').hidden = mode !== 'livraison' || !zones();
    // Tant que la base ne connaît qu'un tarif, le client est prévenu que les alentours sont ajustés au téléphone.
    $('zoneInfo').hidden = mode !== 'livraison' || zones();
    $('zoneInfo').textContent = `Tizi Ouzou ville : ${da(menu.delivery_fee)}. Alentours : 500 DA, ajusté pendant l'appel.`;
    const groups = byPlace(ls, l => l.p.place);
    $('cartItems').replaceChildren(...(n ? groups.flatMap(([k, rows]) => [h('div', { class: 'cart-place cart-place-' + k }, icon(PLACES[k].icon), PLACES[k].name), ...rows.map(({ p, qty }) => h('div', { class: 'cart-item' }, h('span', { class: 'cart-item-name' }, p.name),
      h('div', { class: 'cart-item-qty' },
        h('button', { type: 'button', class: 'qty-btn', 'aria-label': 'Retirer un ' + p.name, onclick: () => change(p.id, -1) }, '−'), h('span', {}, String(qty)),
        h('button', { type: 'button', class: 'qty-btn', 'aria-label': 'Ajouter un ' + p.name, onclick: () => change(p.id, 1) }, '+')),
      h('span', { class: 'cart-item-price' }, da(p.price * qty))))]) : [h('div', { class: 'cart-empty' }, icon('utensils'), 'Votre panier est vide')]));
    $('cartSummary').style.display = n ? 'block' : 'none';
    $('subtotalVal').textContent = da(sub);
    $('delLabel').textContent = mode === 'livraison' ? 'Livraison' : 'À emporter';
    $('delVal').textContent = fee ? da(fee) : 'Gratuit';
    $('totalVal').textContent = da(sub + fee);
    $('customerForm').classList.toggle('visible', n > 0);
    $('addrGroup').classList.toggle('show', mode === 'livraison');
    $('orderBtn').disabled = !n || sending || !canOrder();
    $('orderBtn').textContent = sending ? 'Envoi en cours…' : !menu.orders_open ? 'Commandes suspendues' : !menu.in_hours ? 'Fermé pour le moment' : 'Envoyer ma commande';
    if (!n || sending) $('cartConfirm').hidden = true;
    $('cartCancel').hidden = !n || sending || !$('cartConfirm').hidden;
    $('cartBar').hidden = !n;
    $('cartBarCount').textContent = n;
    if (!n) sheet(false);
    $('cartBarTotal').textContent = da(sub + fee);
    document.querySelectorAll('.process-step').forEach((s, i) => s.classList.toggle('active', i <= (n ? 1 : 0)));
  }

  // ---------- Envoi ----------
  const FIELDS = { clientPrenom: 'prenom', clientNom: 'nom', clientTel: 'tel', clientAddr: 'addr', clientNote: 'note' };
  function clearErrors() {
    document.querySelectorAll('.field-error').forEach(e => e.remove());
    document.querySelectorAll('[aria-invalid]').forEach(e => { e.removeAttribute('aria-invalid'); e.removeAttribute('aria-describedby'); });
  }
  function fieldError(id, msg) {
    const el = $(id);
    el.setAttribute('aria-invalid', 'true'); el.setAttribute('aria-describedby', id + 'Err');
    el.parentNode.append(h('span', { class: 'field-error', id: id + 'Err' }, msg));
  }
  // Coordonnées gardées sur ce téléphone seulement, après une commande envoyée.
  const COORD = ['clientPrenom', 'clientNom', 'clientTel', 'clientAddr'];
  function fillSaved() {
    const s = store.get('capri_client', null);
    $('saved').hidden = !s;
    if (s) COORD.forEach(id => { if (!$(id).value && typeof s[id] === 'string') $(id).value = s[id]; });
  }
  function saveClient() {
    const old = store.get('capri_client', {});
    // À emporter, l'adresse n'est pas demandée : on garde celle d'avant.
    store.set('capri_client', Object.fromEntries(COORD.map(id => [id, id === 'clientAddr' && mode !== 'livraison' ? old.clientAddr || '' : $(id).value.trim()])));
  }
  // La même demande garde la même clé : après une coupure réseau, la renvoyer ne crée pas de doublon.
  function clientKey(body) {
    const sig = JSON.stringify(body), prev = store.get('capri_envoi', null);
    if (prev?.sig === sig) return prev.key;
    const key = crypto.randomUUID();
    store.set('capri_envoi', { sig, key });
    return key;
  }
  async function send(e) {
    e.preventDefault();
    if (sending) return;
    clearErrors(); notice('');
    const v = Object.fromEntries(Object.entries(FIELDS).map(([id, k]) => [k, $(id).value.trim()]));
    v.tel = v.tel.replace(/[^\d+]/g, '').replace(/^(\+|00)2130?/, '0');
    if (v.prenom.length < 2) fieldError('clientPrenom', 'Indiquez votre prénom');
    if (!/^0[5-7]\d{8}$/.test(v.tel)) fieldError('clientTel', 'Numéro invalide : 10 chiffres, ex. 0770 00 00 00');
    if (mode === 'livraison' && v.addr.length < 5) fieldError('clientAddr', 'Écrivez votre adresse de livraison');
    if (!$('clientAccord').checked) fieldError('clientAccord', 'Cochez cette case pour envoyer votre commande');
    const bad = document.querySelector('[aria-invalid]');
    if (bad) return bad.focus();
    const body = { ...v, mode, ...(mode === 'livraison' && zones() ? { zone } : {}), addr: mode === 'livraison' ? v.addr : '', items: Object.entries(cart).map(([id, qty]) => ({ id, qty })) };
    sending = true; renderCart();
    try {
      // Un prix ou une disponibilité a pu changer pendant que le client remplissait le formulaire.
      if (await load()) { sending = false; renderCart(); $('orderNotice').focus(); return; }
      const o = await call('create_order_complete', { p: { ...body, client_key: clientKey(body) } });
      saveClient(); store.del('capri_panier'); store.del('capri_envoi'); store.set('capri_suivi', o.id);
      location.href = 'suivi.html#' + o.id;
    } catch (err) {
      sending = false; renderCart();
      notice(err.message, 'error'); $('orderNotice').focus();
      if (err.hint === 'menu') load().catch(() => {});
    }
  }

  // Relit la carte ; répond true si le panier du client a changé.
  async function load() {
    const fresh = await call('get_menu');
    if (JSON.stringify(fresh) === JSON.stringify(menu)) return false;
    const before = menu, old = id => before?.products.find(p => p.id === id)?.price;
    menu = fresh;
    // Plats retirés de la carte ou devenus indisponibles depuis la dernière visite.
    const gone = Object.keys(cart).filter(id => !product(id)?.available);
    const names = gone.map(id => product(id)?.name).filter(Boolean);
    gone.forEach(id => delete cart[id]);
    renderPlaces(); renderNav(); renderItems(); renderCart();
    if (gone.length) notice('Retiré de votre panier, plus disponible : ' + (names.join(', ') || 'un plat') + '.', 'warn');
    const moved = before ? Object.keys(cart).filter(id => product(id).price !== old(id)).map(id => `${product(id).name} : ${da(product(id).price)}`) : [];
    if (moved.length) notice((gone.length ? $('orderNotice').textContent + ' ' : '') + 'Prix mis à jour. ' + moved.join(', ') + '. Vérifiez votre total avant d\'envoyer.', 'warn');
    CapriHoraires.appliquer(menu.hours);
    const next = CapriHoraires.prochaine(menu.hours);
    const closed = !menu.orders_open ? ['Commandes en ligne en pause', 'Appelez-nous, nous prenons votre commande au téléphone : ']
      : !menu.in_hours ? ['Nous sommes fermés pour le moment', (next ? `Vous pourrez commander ${next}. ` : '') + 'Regardez la carte en attendant. Téléphone : '] : null;
    $('closedBanner').hidden = !closed;
    if (closed) $('closedBanner').replaceChildren(h('strong', {}, closed[0]), closed[1], h('a', { href: 'tel:+213773191233' }, Capri.TEL));
    return gone.length + moved.length > 0;
  }
  const reload = () => { if (menu && !sending && !document.hidden) load().catch(() => {}); };

  $('customerForm').addEventListener('submit', send);
  $('search').addEventListener('input', () => { if (menu) renderItems(); });
  $('search').addEventListener('focus', () => { if (small.matches) $('search').parentNode.scrollIntoView({ block: 'start' }); });
  $('search').addEventListener('keydown', e => { if (e.key === 'Enter') $('search').blur(); });
  $('savedDel').addEventListener('click', () => { store.del('capri_client'); COORD.forEach(id => { $(id).value = ''; }); fillSaved(); $('clientPrenom').focus(); });
  fillSaved();
  $('clientTel').addEventListener('input', e => { e.target.value = e.target.value.replace(/[^\d+ ]/g, '').slice(0, 17); });
  document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => { mode = b.dataset.mode; if (menu) renderCart(); }));
  document.querySelectorAll('[data-zone]').forEach(b => b.addEventListener('click', () => { zone = b.dataset.zone; if (menu) renderCart(); }));
  $('cartCancel').addEventListener('click', () => askCancel(true)); $('cancelNo').addEventListener('click', () => askCancel(false)); $('cancelYes').addEventListener('click', cancelCart);
  $('cartBar').addEventListener('click', () => sheet(true));
  $('cartClose').addEventListener('click', () => sheet(false)); $('cartShade').addEventListener('click', () => sheet(false));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') sheet(false); });
  small.addEventListener('change', () => sheet(false));
  const last = store.get('capri_suivi', null);
  if (last) { $('lastOrder').hidden = false; $('lastOrder').href = 'suivi.html#' + last; }
  load().catch(err => { $('closedBanner').textContent = err.message; $('closedBanner').hidden = false; $('items').replaceChildren(); });
  setInterval(reload, 8000);
  document.addEventListener('visibilitychange', reload);
})();
