# Brancher la vraie base de données (Supabase)

À faire une seule fois. Tant que ce n'est pas fait, le site en ligne ne peut pas recevoir de commandes : ne pas le publier avant.

## 1. Créer le projet

1. Créer un compte sur https://supabase.com, de préférence au nom du restaurant.
2. Créer un projet : nom `capri`, région européenne (plus proche de l'Algérie).
3. Conserver le mot de passe de la base dans un endroit sûr. Il ne sert pas au site et ne doit être envoyé à personne.

## 2. Installer la base

Dans **SQL Editor**, coller puis lancer (**Run**), dans cet ordre :

1. tout le contenu de `supabase/01_base.sql` ;
2. tout le contenu de `supabase/02_carte.sql` ;
3. tout le contenu de `supabase/03_deux_lieux.sql` (Capri et Amarenas, horaires modifiables) ;
4. tout le contenu de `supabase/04_prix.sql` (prix modifiables).

En cas d'erreur, s'arrêter et copier le message : ne pas relancer les fichiers plusieurs fois.

## 3. Créer le compte de Hassan

1. **Authentication > Users > Add user > Create new user** : son email, un mot de passe long, et laisser « Auto confirm user? » coché.
2. Dans **SQL Editor**, remplacer l'email puis lancer :

   ```sql
   insert into public.staff (user_id, role)
   select id, 'responsable' from auth.users where email = 'EMAIL_DE_HASSAN';
   ```

   Le résultat doit indiquer une ligne ajoutée. Zéro ligne : l'email ne correspond pas au compte créé.
3. Pour un employé, même chose avec `'personnel'` : il gère les commandes et les plats épuisés, mais ne peut ni suspendre les commandes ni bloquer un numéro.
4. Dans les réglages d'**Authentication**, désactiver « Allow new users to sign up ».

Retirer l'accès de quelqu'un : supprimer son compte dans **Authentication > Users**.

## 4. Relier le site

Le bouton **Connect** du projet donne l'adresse du projet et la clé publiable. Les reporter dans `js/config.js` :

```js
window.CAPRI_CONFIG = { url: 'https://….supabase.co', key: 'sb_publishable_…' };
```

Cette clé est faite pour être visible dans un site. La clé qui commence par `sb_secret_` (ou `service_role`) ne doit jamais y figurer.

## 5. Vérifier avant d'ouvrir au public

- [ ] Commander depuis un téléphone : la commande arrive dans `admin.html` sur un autre appareil, avec la sonnerie.
- [ ] Changer son statut : la page de suivi du client change aussi.
- [ ] Se connecter avec un mauvais mot de passe : refusé.
- [ ] Laisser l'admin ouvert dix minutes, puis commander à nouveau : la commande arrive toujours.
- [ ] Annuler les commandes d'essai.

Les commandes ne sont acceptées que du samedi au jeudi, de 11 h 30 à 22 h (heure d'Alger). Les essais se font donc pendant ces heures.

## À savoir

- Une offre gratuite Supabase peut mettre en pause un projet resté une semaine sans activité, et n'inclut pas de sauvegarde automatique. À revoir avant l'ouverture au public.
- La sonnerie ne fonctionne que si la page admin est ouverte et la tablette allumée.
