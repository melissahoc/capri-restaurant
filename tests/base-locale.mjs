// PostgreSQL temporaire, séparé des autres bases du PC, avec le minimum de Supabase (rôles, auth.uid, realtime).
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { join } from 'node:path';
import pg from 'pg';

const BIN = process.env.PG_BIN || 'C:/Program Files/PostgreSQL/17/bin';
const bin = n => existsSync(join(BIN, n + '.exe')) ? join(BIN, n + '.exe') : n;
const sql = f => readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8');
export const IDS = {
  hassan: '00000000-0000-4000-8000-000000000001',
  serveur: '00000000-0000-4000-8000-000000000002',
  inconnu: '00000000-0000-4000-8000-000000000003',
};

const freePort = () => new Promise((ok, ko) => {
  const s = createServer().once('error', ko).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); });
});

// version : 'finale', 'numero' (avant 07) ou 'complete' (après le script de retour).
export async function startDb(version = 'finale') {
  const ctx = {};
  try { return await init(await freePort(), ctx, version); }
  catch (e) { await ctx.stop?.(); throw e; } // ne jamais laisser un PostgreSQL de test derrière soi
}

async function init(port, ctx, version) {
  const dir = mkdtempSync(join(tmpdir(), 'capri-pg-'));
  execFileSync(bin('initdb'), ['-D', dir, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale', '-N'], { stdio: 'ignore' });
  const proc = spawn(bin('postgres'), ['-D', dir, '-p', String(port), '-c', 'listen_addresses=127.0.0.1', '-c', 'fsync=off'], { stdio: 'ignore' });
  const pool = new pg.Pool({ host: '127.0.0.1', port, user: 'postgres', database: 'postgres', max: 10 });
  pool.on('error', () => {});
  const stop = ctx.stop = async () => {
    await pool.end();
    try { execFileSync(bin('pg_ctl'), ['-D', dir, 'stop', '-m', 'immediate'], { stdio: 'ignore' }); } catch { proc.kill(); }
    await new Promise(r => setTimeout(r, 300));
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  for (let i = 0; ; i++) {
    try { await pool.query('select 1'); break; }
    catch (e) { if (i > 60) throw e; await new Promise(r => setTimeout(r, 250)); }
  }
  await pool.query(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; grant usage on schema auth, public to anon, authenticated;
    create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as
      $$ select (nullif(current_setting('request.jwt.claims', true), '')::json->>'sub')::uuid $$;
    create publication supabase_realtime;
    -- Comme Supabase : tout ce qui est créé dans public est ouvert par défaut.
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;`);
  await pool.query(sql('01_base.sql'));
  await pool.query(sql('02_carte.sql'));
  await pool.query(sql('03_deux_lieux.sql'));
  await pool.query(sql('04_prix.sql'));
  await pool.query(sql('04_prix.sql')); // relancé par erreur : doit rester sans effet
  await pool.query(sql('05_numero.sql'));
  await pool.query(sql('05_numero.sql'));
  await pool.query(sql('06_les_deux_versions.sql'));
  await pool.query(sql('06_les_deux_versions.sql'));
  if (version === 'finale') for (let i = 0; i < 2; i++) { await pool.query(sql('07_version_finale.sql')); await pool.query(sql('08_limite_et_sauvegarde.sql')); await pool.query(sql('09_zones_livraison.sql')); }
  if (version === 'complete') await pool.query(sql('retour-version-complete.sql'));
  await pool.query(`insert into auth.users values ('${IDS.hassan}','hassan@capri.test'),('${IDS.serveur}','serveur@capri.test'),('${IDS.inconnu}','inconnu@capri.test')`);
  await pool.query(`insert into public.staff values ('${IDS.hassan}','responsable'),('${IDS.serveur}','personnel')`);
  // Ouvert jour et nuit pour que les essais ne dépendent pas de l'heure.
  await pool.query(`update public.settings set hours = (select jsonb_object_agg(d, '["00:00","24:00"]'::jsonb) from generate_series(0,6) d)`);
  return {
    pool,
    // Exécute une requête avec les droits d'un visiteur (user = null) ou d'un compte connecté.
    async as(user, text, params = [], ip = '') {
      const c = await pool.connect();
      try {
        await c.query('begin');
        await c.query(`select set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true)`,
          [user ? JSON.stringify({ sub: user }) : '', JSON.stringify(typeof ip === 'object' ? ip : ip ? { 'x-forwarded-for': ip } : {})]);
        await c.query('set local role ' + (user ? 'authenticated' : 'anon'));
        const r = await c.query(text, params);
        await c.query('commit');
        return r.rows;
      } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
    },
    stop,
  };
}
