"""Donne au site sa vraie adresse pour Google : python outils/referencement.py https://restaurant.capri-amarenas.com
À lancer quand l'adresse marche. Peut être relancé avec une autre adresse."""
import re, sys
from pathlib import Path
racine, base = Path(__file__).resolve().parent.parent, sys.argv[1].rstrip('/')
if not re.fullmatch(r'https://[a-z0-9.-]+(/[a-z0-9-]+)*', base): sys.exit('Adresse invalide : https://exemple.com')
urls = []
for nom in ('index', 'menu', 'commande', 'contact', 'reservation'):
    f = racine / f'{nom}.html'
    url = base + '/' + ('' if nom == 'index' else nom); urls.append(url)
    s = re.sub(r'<link rel="canonical"[^>]*>\n|<meta property="og:(?:url|image)"[^>]*>\n', '', f.read_bytes().decode('utf-8').replace('\r\n', '\n'))
    s, n = re.subn(r'(<meta property="og:locale"[^>]*>\n)', lambda m: m[1] + f'<link rel="canonical" href="{url}">\n<meta property="og:url" content="{url}">\n<meta property="og:image" content="{base}/img/partage.jpg">\n', s)
    assert n == 1, nom
    if nom == 'index':
        s = re.sub(r'\n   "url": "[^"]*",\n   "image": "[^"]*",', '', s)
        s, n = re.subn(r'("name": "(Capri|Amarenas)",)', lambda m: m[1] + f'\n   "url": "{base}/",\n   "image": "{base}/img/{"facade.jpg" if m[2] == "Capri" else "amarenas-coupe.webp"}",', s)
        assert n == 2
    f.write_bytes(s.encode('utf-8'))
(racine / 'sitemap.xml').write_bytes(('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + ''.join(f'<url><loc>{u}</loc></url>\n' for u in urls) + '</urlset>\n').encode())
(racine / 'robots.txt').write_bytes(f'User-agent: *\nAllow: /\nSitemap: {base}/sitemap.xml\n'.encode())
print(len(urls), 'pages déclarées pour', base)
