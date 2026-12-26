# Commandes en temps réel : plan

**Objectif :** le client envoie sa demande depuis le site, Hassan la reçoit aussitôt dans l'admin, appelle pour confirmer, puis fait avancer la commande.

**Architecture :** site statique + Supabase. Le navigateur n'écrit jamais dans une table : tout passe par des fonctions PostgreSQL qui recalculent les prix et vérifient les droits. L'admin est prévenu par Realtime, avec une relecture régulière en secours.

## Règles
- Le client envoie des identifiants de plats et des quantités, jamais de prix.
- Statuts : `nouveau` > `en_preparation` > `prete` > `en_livraison` (livraison seulement) > `livree` ; `annulee` possible avant la fin, avec un motif.
- Seul un compte inscrit dans `staff` lit les commandes. `responsable` peut aussi suspendre les commandes et bloquer un numéro.
- Le suivi client passe par un identifiant impossible à deviner et ne renvoie ni téléphone ni adresse.
- Horaires au fuseau Africa/Algiers ; vendredi fermé.

## Tâches
1. `supabase/01_base.sql`, `supabase/02_carte.sql` : tables, règles d'accès, fonctions, carte. Test : `tests/base.test.mjs`.
2. `commande.html`, `js/commun.js`, `js/commande.js` : carte lue en base, panier conservé, envoi.
3. `suivi.html`, `js/suivi.js` : état de la commande.
4. `admin.html`, `js/admin.js` : connexion, sonnerie, appel, modification, statuts, historique, disponibilité.
5. `tests/serveur-local.mjs` : démonstration locale sur PostgreSQL, sans Supabase.
6. `docs/brancher-supabase.md` : mise en service.

## Cas à surveiller
- Double envoi après une coupure réseau : une seule commande.
- Plat devenu indisponible pendant la commande : message clair, panier corrigé.
- Deux appareils admin sur la même commande : le second est prévenu.
- Prix modifié entre la commande et l'appel : le client garde le prix commandé.
- Perte de connexion de l'admin : bandeau visible.
