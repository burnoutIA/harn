# Tickets à traiter

1. **Totaux faux d'un centime.** La compta signale des factures à un centime près, surtout avec beaucoup de petites lignes ou des avoirs (montants négatifs).
2. **Remises refusées le dernier jour.** Un client avait jusqu'au 31 inclus et son code a été refusé le 31 au matin. D'autres ont cumulé deux pourcentages, ou gagné deux fois la même remise.
3. **Le port coûte plus ou moins cher selon l'ordre des articles.**
4. **Stock fantôme.** Des articles restent bloqués après un paiement abandonné ou refusé, et on a vendu trois exemplaires d'un article dont il en restait deux.
5. **Panier.** Le total affiché ne bouge pas toujours après un changement de quantité. Un développeur jure aussi qu'un nouveau client a vu les articles d'un autre.
6. **Remboursements.** À écrire : `rembourser(commande, demande)` dans `src/remboursement.js` (voir l'en-tête du fichier), selon la règle R6.
7. **Remises sous condition.** À écrire : `evaluer(condition, contexte)` dans `src/condition.js`, selon la règle R7, puis à brancher : `calculerRemise` reçoit le contexte en cinquième argument, et `passerCommande` lui passe les champs de `client` plus `total`, le montant hors taxes avant remise.

Les règles de `docs/REGLES.md` font foi. Les signatures décrites en tête de chaque fichier ne changent pas : d'autres programmes les utilisent. Un des tests visibles date d'avant les règles actuelles et se trompe : corrigez le test, pas le code.
