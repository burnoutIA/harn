# Règles de calcul (font foi)

Tous les montants sont des entiers, en centimes. Les taux sont en pour cent (`5.5`, `20`).

## R1. Arrondi
Un montant s'arrondit au centime le plus proche ; un demi-centime s'éloigne de zéro (2,5 → 3 ; -2,5 → -3). Les imprécisions des nombres flottants ne doivent pas changer le résultat : 5,5 % de 100 centimes font 5,5, donc 6.

## R2. Répartition
Répartir un montant entre des lignes se fait au prorata de poids : chaque part est d'abord tronquée vers zéro, puis les centimes restants vont un par un aux plus grands restes, à égalité à la première ligne. La somme des parts est toujours exactement le montant. Si tous les poids sont nuls, toutes les parts sont nulles.

## R3. Remises
- Une remise a un `code`, un `type` (`pourcent` ou `fixe`), une `valeur`, et parfois `minimum` (montant hors taxes de la commande, avant toute remise, à partir duquel elle s'applique) et `fin` (dernier jour de validité inclus, `AAAA-MM-JJ`).
- Les remises en pourcentage ne se cumulent pas entre elles : seule la plus forte s'applique. Les remises fixes se cumulent, et s'appliquent après le pourcentage.
- Le même code donné deux fois ne compte qu'une fois. Un code inconnu, expiré ou sous son minimum est ignoré.
- Le total des remises ne dépasse jamais le montant hors taxes des articles. Les frais de port ne sont jamais remisés.
- La remise totale est répartie entre les lignes (R2), au prorata de leur montant hors taxes.

## R4. TVA
- La TVA se calcule par taux : on additionne les montants nets (après remise) de toutes les lignes du même taux, port compris, puis on arrondit une seule fois par taux.
- Les frais de port suivent le taux qui pèse le plus lourd dans les montants nets des articles ; à égalité, le taux le plus élevé.

## R5. Stock
- Une réservation est tout ou rien : si un seul article manque, rien n'est réservé. Le même article sur plusieurs lignes compte pour la somme de ses quantités.
- Une réservation tient 15 minutes ; à 15 minutes pile, elle est expirée. Le stock d'une réservation expirée redevient disponible sans qu'on ait à le demander.
- Confirmer retire les articles du stock pour de bon. On ne confirme ni une réservation expirée, ni annulée, ni déjà confirmée. Annuler deux fois ne rend le stock qu'une fois ; annuler une réservation confirmée est refusé.

## R6. Remboursement
- On rembourse une quantité de certains articles d'une commande payée. Le port n'est pas remboursé, sauf quand le dernier article encore dû est remboursé : il est alors rendu en entier, TVA comprise.
- Chaque ligne vaut son montant payé toutes taxes comprises : la TVA de chaque taux est répartie (R2) entre les lignes de ce taux, port compris (le port en dernier), au prorata de leur montant net.
- Rembourser q unités d'une ligne de quantité Q, après en avoir déjà remboursé d, rend `arrondi(payé × (d + q) / Q) - arrondi(payé × d / Q)`. La somme de tous les remboursements d'une commande entièrement remboursée est donc exactement le total payé.
- Une quantité qui dépasse ce qui reste à rembourser, nulle, négative ou non entière, ou un article absent de la commande : erreur, et rien n'est remboursé, même pour les autres articles de la demande.

## R7. Conditions des remises
Une remise peut porter une `condition`, un texte comme `total >= 5000 et (ville = 'Lyon' ou non pro)`. Elle ne s'applique que si la condition est vraie ; une remise dont la condition est mal écrite est ignorée.
- Un champ est un nom (lettres, chiffres, `_`, sans chiffre au début ; `Ville` et `ville` sont deux champs différents). Une valeur est un nombre (`12`, `-3,5`), un texte entre apostrophes (une apostrophe s'y écrit `''`) ou un champ.
- Une comparaison s'écrit valeur, opérateur, valeur, avec `=`, `<>`, `<`, `>`, `<=`, `>=`. On ne les enchaîne pas : `1 < 2 < 3` est mal écrit. Un champ peut aussi être seul : il est vrai s'il vaut `true`, un nombre non nul ou un texte non vide. Un nombre ou un texte seul est mal écrit.
- `non`, `ou`, `et`, majuscules ou minuscules, du plus prioritaire au moins prioritaire : `ou` lie donc plus fort que `et`. Les parenthèses passent avant tout.
- Un champ absent rend fausse toute comparaison où il figure, `<>` compris. Deux textes se comparent sans tenir compte des majuscules, et seulement avec `=` et `<>`. Entre deux types différents, `=` est faux et `<>` vrai. `<`, `>`, `<=`, `>=` sont faux si les deux côtés ne sont pas des nombres.
- Une condition mal écrite l'est tout entière, même si son début suffit à décider.
