# Régressions du réveil iPhone

Lance la commande depuis la racine du dépôt avec `swiftc` dans le `PATH`. La suite a été vérifiée sous Linux avec Swift 6.1.2.

```sh
sh tests/ios/run.sh
```

La commande compile les modèles et la logique de réveil de l’application dans un dossier temporaire. Elle utilise des réponses locales et des doublures des API iOS. Aucun compte Apple, simulateur, crédit Expo ni accès réseau n’est nécessaire. Une assertion en échec renvoie un code de sortie non nul.

Ce test vérifie les décisions de l’application. Pour vérifier la livraison APNs et la sonnerie réelle, lance **Tester le réveil** sur un iPhone signé, puis verrouille l’écran sans forcer la fermeture de Ringside.
