// Démonstration locale : sert le site et imite l'API Supabase au-dessus d'un PostgreSQL temporaire.
// Lancer : npm run demo. Les données disparaissent à l'arrêt. Comptes fictifs, valables ici seulement.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IDS, startDb } from './base-locale.mjs';

const PORT = Number(process.env.PORT || 8765), ROOT = fileURLToPath(new URL('..', import.meta.url));
const PASSWORD = 'demo-capri';
const USERS = { 'hassan@capri.test': IDS.hassan, 'serveur@capri.test': IDS.serveur, 'inconnu@capri.test': IDS.inconnu };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const db = await startDb();

const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const session = email => {
  const exp = Math.floor(Date.now() / 1000) + 3600, user = { id: USERS[email], email, aud: 'authenticated', role: 'authenticated' };
  return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: user.id, exp, role: 'authenticated' })}.${b64('local')}`,
    token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: email, user };
};
const userOf = req => {
  try { return JSON.parse(Buffer.from(req.headers.authorization.split('.')[1], 'base64url')).sub || null; } catch { return null; }
};

// Mêmes règles de sécurité que chez Cloudflare (fichier _headers), pour que les essais les vérifient aussi.
const REGLES = (await readFile(new URL('../_headers', import.meta.url), 'utf8')).split(/\r?\n(?=\/)/).map(b => [b.split(/\r?\n/)[0], /Content-Security-Policy: (.+)/.exec(b)?.[1].trim()]);
const csp = path => REGLES.filter(([p, r]) => r && (p === '/*' || p === path.replace(/\.html$/, ''))).map(x => x[1]);
const server = createServer(async (req, res) => {
  const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); };
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    let body = '';
    for await (const c of req) body += c;
    const rpc = path.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/);
    if (rpc) {
      const args = Object.entries(JSON.parse(body || '{}')).filter(([k]) => /^p[a-z_]*$/.test(k));
      const sql = `select public.${rpc[1]}(${args.map(([k], i) => `${k} => $${i + 1}`).join(', ')}) r`;
      try { return json(200, (await db.as(userOf(req), sql, args.map(([, v]) => v), req.socket.remoteAddress))[0].r ?? null); }
      catch (e) { return json(e.code === '42501' ? 403 : 400, { code: e.code, message: e.message, hint: e.hint, details: null }); }
    }
    if (path === '/auth/v1/token') {
      const b = JSON.parse(body), email = b.email || b.refresh_token;
      return USERS[email] && (b.refresh_token || b.password === PASSWORD) ? json(200, session(email)) : json(400, { code: 400, msg: 'Connexion refusée' });
    }
    if (path === '/auth/v1/logout') return json(204);
    if (path === '/js/config.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      return res.end(`window.CAPRI_CONFIG = ${JSON.stringify({ url: `http://localhost:${PORT}`, key: 'sb_publishable_demo', demo: { email: 'hassan@capri.test', password: PASSWORD } })};`);
    }
    const file = normalize(ROOT + sep + (path === '/' ? 'index.html' : path));
    if (!file.startsWith(ROOT) || !TYPES[extname(file)]) return json(404, {});
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] + '; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': csp(path) });
    res.end(data);
  } catch (e) { json(e.code === 'ENOENT' ? 404 : 500, {}); }
});
server.listen(PORT, '127.0.0.1', () => console.log(`Démo : http://localhost:${PORT}/commande.html et http://localhost:${PORT}/admin.html`));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => { server.close(); await db.stop(); process.exit(0); });
