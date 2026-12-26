// Outils partagés par commande, suivi et admin.
window.Capri = (() => {
  const cfg = window.CAPRI_CONFIG || {};
  const client = cfg.url && cfg.key && window.supabase ? window.supabase.createClient(cfg.url, cfg.key) : null;
  const TEL = '0773 19 12 33';

  // Crée un élément ; le texte passe toujours par textContent, jamais par innerHTML.
  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === false || v == null) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    el.append(...children.flat().filter(c => c != null && c !== false));
    return el;
  }
  const icon = name => h('i', { class: 'fa-solid fa-' + name, 'aria-hidden': 'true' });
  const da = n => Number(n).toLocaleString('fr-FR') + ' DA';
  const telLisible = t => String(t).replace(/(\d{4})(\d{2})(\d{2})(\d{2})/, '$1 $2 $3 $4');

  async function call(fn, args = {}) {
    const fail = (message, extra) => Object.assign(new Error(message), extra);
    if (!client) throw fail('Le service de commande n\'est pas disponible. Appelez le ' + TEL + '.', { offline: true });
    const { data, error } = await client.rpc(fn, args).abortSignal(AbortSignal.timeout(20000));
    if (!error) return data;
    if (error.code === 'P0001') throw fail(error.message, { hint: error.hint });
    if (error.code === '42501' || /^PGRST30/.test(error.code || '')) throw fail('Votre session a expiré ou ce compte n\'a pas accès.', { denied: true });
    throw fail('Connexion impossible. Vérifiez votre réseau et réessayez.', { offline: true });
  }

  const store = {
    get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* stockage refusé : la page marche sans */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* idem */ } },
  };
  // Deux lieux voisins, un seul logiciel : chaque produit sort de Capri ou d'Amarenas.
  const PLACES = {
    capri: { name: 'Capri', kind: 'Restaurant', icon: 'utensils', cats: { entrees: ['Entrées', 'leaf'], pizzas: ['Pizzas', 'pizza-slice'], pates: ['Pâtes', 'wheat-awn'],
      plats: ['Plats', 'utensils'], grillades: ['Grillades', 'fire'], sauces: ['Sauces', 'bowl-food'], desserts: ['Desserts', 'cake-candles'], boissons: ['Boissons', 'glass-water'] } },
    amarenas: { name: 'Amarenas', kind: 'Glacier', icon: 'ice-cream', cats: { glaces: ['Glaces', 'ice-cream'], yaourts: ['Yaourts et sundaes', 'bowl-food'],
      douceurs: ['Crêpes et desserts', 'cake-candles'], boissons: ['Boissons', 'glass-water'] } },
  };
  // Range des lignes par lieu : [[lieu, lignes], …], sans les lieux vides.
  const byPlace = (rows, place = r => r.place) => Object.keys(PLACES).map(k => [k, rows.filter(r => place(r) === k)]).filter(([, l]) => l.length);
  return { cfg, client, h, icon, da, telLisible, call, store, PLACES, byPlace, TEL };
})();
