"""Prépare le site à déposer chez l'hébergeur : python outils/dossier-hebergement.py sortie.zip"""
import re, sys, zipfile
from pathlib import Path
racine = Path(__file__).resolve().parent.parent
fichiers = sorted([*racine.glob('*.html'), *racine.glob('js/*.js'), *racine.glob('css/*.css'), *racine.glob('img/*'), *racine.glob('favicon.svg'), *racine.glob('*.webmanifest'), *racine.glob('robots.txt'), *racine.glob('sitemap.xml')])
restes = 0
with zipfile.ZipFile(sys.argv[1], 'w', zipfile.ZIP_DEFLATED) as z:
    z.write(racine / 'outils/htaccess.txt', '.htaccess')
    for f in fichiers:
        nom, data = f.relative_to(racine).as_posix(), f.read_bytes()
        if nom == 'confidentialite.html':
            # Chez un autre hébergeur, ni Cloudflare (hébergement) ni GitHub ne servent les pages ; Cloudflare fournit encore les icônes.
            assert data.count(': Cloudflare, qui héberge le site, GitHub, Google'.encode()) == 1
            data = data.replace(', qui héberge le site, GitHub, Google'.encode(), b', Google')
        if re.search(rb'service_role|sb_secret_', data): sys.exit(f'Clé secrète dans {nom} : arrêt.')
        n = data.count(b'class="todo"'); restes += n
        if n: print(f'{nom} : {n} information(s) à compléter')
        z.writestr(nom, data)
print(len(fichiers) + 1, 'fichiers,', 'PAS ENCORE PUBLIABLE' if restes else 'prêt à publier')
