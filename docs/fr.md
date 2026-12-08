# Tâches Asana, ClickUp ou Linear

Connecteur **non officiel**, sans lien avec Asana, ClickUp ni Linear. Jamais testé avec un vrai
compte pour l'instant : il suit la documentation publique des trois API.

## Ce qu'il fait

Vous choisissez UN fournisseur et UNE cible chez lui : un projet Asana, une liste ClickUp ou une
équipe Linear.

- **Un appareil « <Fournisseur> tasks »** à deux compteurs : les tâches ouvertes du jour, et les
  tâches ouvertes en retard. Cliquez sur « Scanner » dans la page de l'intégration, puis ajoutez
  l'appareil. Les tâches sont lues toutes les 5 minutes par défaut (2 à 60), redémarrage compris.
- **Déclencheur « Tâche à échéance »** : une tâche ouverte atteint son heure d'échéance. Une tâche
  due un jour sans heure se déclenche à l'heure réglée dans la configuration (9 par défaut).
- **Déclencheur « Tâche en retard »** : une tâche ouverte a dépassé son heure d'échéance, ou son jour
  d'échéance (dès le minuit suivant). Pour une tâche avec heure, les deux déclencheurs partent à
  cette heure-là.
- Chaque déclencheur part une fois par tâche et par échéance, redémarrage compris : un événement est
  écrit dans `/data` avant de partir, donc tant que `/data` ne peut être écrit ou lu, aucun
  déclencheur ne part. Variables : `name`, `due`, `all_day`, `url`, `provider`. Après l'installation
  ou un changement de cible, la première lecture apprend seulement les tâches (rien ne part) ; un
  événement de plus de 2 heures (intégration arrêtée) ne part pas. Une tâche apparue après son
  propre moment (par exemple une tâche du jour créée par une scène après l'heure de « Tâche à
  échéance ») ne déclenche pas ce moment-là : seulement les suivants.
- **ClickUp** : son API ne signale pas une échéance sans heure ; ClickUp garde un tel jour à 04:00
  dans le fuseau de l'utilisateur qui l'a posé. Une échéance ClickUp tombant exactement à 04:00 dans
  le fuseau de la configuration est donc lue comme un jour sans heure, toute autre comme une heure :
  une vraie échéance à 04:00 compte comme un jour, et un jour posé par un utilisateur d'un autre
  fuseau compte comme une heure.
- **Action de scène « Créer une tâche »** : un nom (500 caractères au plus), des notes (facultatif,
  5000 au plus), une échéance (facultatif : `AAAA-MM-JJ`, ou un nombre de jours à partir
  d'aujourd'hui, de 0 à 365). La tâche va dans la cible de la configuration et nulle part ailleurs.
  Sorties : `id`, `url`, `name`.
- **Bouton « Tester le compte »** : une requête au compte derrière le jeton, et les compteurs de la
  dernière lecture. Il ne lit pas les tâches.

## Configuration

1. **Fournisseur** : Asana, ClickUp ou Linear. Seuls ses champs sont lus.
2. **Jeton** : Asana, Mes applications > Jetons d'accès personnels ; ClickUp, Paramètres >
   Applications > Jeton d'API ; Linear, Paramètres > Sécurité et accès > Clés d'API personnelles.
   Gardé par Gladys dans sa base, jamais réaffiché, envoyé seulement au fournisseur choisi
   (`app.asana.com`, `api.clickup.com` ou `api.linear.app`).
3. **Cible** : Asana, les chiffres après `/project/` dans l'adresse du projet ; ClickUp, les chiffres
   après `/li/` dans l'adresse de la liste ; Linear, l'UUID de l'équipe (Ctrl+K, « Copy model UUID »
   sur la page de l'équipe).
4. **Fuseau horaire** (nom IANA, `Europe/Paris` par défaut) : les jours d'échéance y sont lus.
5. **Heure de « tâche à échéance »** pour un jour sans heure, **intervalle de lecture**, **tâches
   créées par 24 heures au plus** (10 par défaut, de 1 à 100).

## Limites et sécurité

- **Plafond** : les tâches créées sur 24 heures glissantes, gardées dans `/data` d'un redémarrage à
  l'autre. Tant que `/data` ne peut être lu ou écrit, 2 tâches par 24 heures au plus, comptées en
  mémoire seulement : chaque redémarrage les rend.
- **Pas de second essai** : une création sans réponse claire (délai dépassé, connexion coupée, 429,
  5xx, réponse inattendue) a pu être faite : elle compte, et n'est pas refaite, pour ne jamais créer
  deux tâches. Vérifiez la cible.
- **Une requête à la fois** ; après un 429, l'intégration attend ce que le fournisseur demande (60 s
  à 6 h), après un 5xx 60 s, doublées en cas de répétition.
- **Jeton refusé** : un 401 sur les tâches confirmé par un 401 du compte arrête toute lecture et
  création avec ce jeton, redémarrage compris, jusqu'à ce que vous en saisissiez un autre ou que
  « Tester le compte » l'accepte. Un 401 sur les tâches alors que le compte répond signifie « pas
  d'accès à la cible » : les lectures continuent, espacées (jusqu'à une heure).
- Plus de 1000 tâches listées dans la cible (Asana : toutes ses tâches ouvertes, avec ou sans
  échéance ; ClickUp et Linear : les tâches ouvertes dues jusqu'à aujourd'hui) : les compteurs ne
  sont pas publiés.
- Le jeton n'est écrit ni dans les journaux, ni dans le statut, ni dans `/data`.

## Limites de débit

Asana : 150 requêtes par minute (domaine gratuit) ; ClickUp : 100 par minute et par jeton ; Linear :
2 500 par heure. Une lecture coûte une requête par tranche de 100 tâches, toutes les 5 minutes par
défaut.

Asana, ClickUp et Linear et leurs logos sont des marques de Asana, Inc., Mango Technologies, Inc. (ClickUp) et Linear Orbit, Inc. respectivement. Cette intégration est non officielle, sans lien avec Asana, Inc., Mango Technologies, Inc. ni Linear Orbit, Inc., ni approuvée par elles.
