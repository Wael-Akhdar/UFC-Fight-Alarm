# Ringside

[Programme](https://ufc-reveil.ufc-reveil.workers.dev/?lang=fr) · [TestFlight privé](https://appstoreconnect.apple.com/apps/6851796074/testflight/ios)

## Activer un réveil sur iPhone

Dans le programme, choisis une affiche ou recherche un combattant. Touche **Me réveiller pour ce combat**, puis **Autoriser** si ton iPhone te le demande.

**Mes réveils** indique le nombre de combats encore à disputer avant le tien. Tu peux aussi y annuler un réveil. Si tu utilises encore une alarme à heure fixe d’une ancienne version, tu peux la remplacer par le suivi du direct.

### Quand le réveil sonne

- Sur les soirées UFC où le diffuseur détaille le déroulement des combats, Ringside suit la carte et attend l’entrée des combattants ou le début confirmé du combat.
- Si la source publie uniquement des résultats, la fin confirmée du combat précédent dans la même partie de la soirée déclenche le signal.
- En ouverture ou après une pause entre deux parties de la soirée, Ringside attend l’entrée des combattants ou le début confirmé du combat. Ce signal sert aussi de secours si le résultat précédent manque.
- L’heure affichée est une estimation locale. Un dépassement de cette heure ne déclenche rien. Les affiches marquées **Programme seul** n’ont pas de source de résultats suffisante pour proposer le réveil.

### Vérifier la sonnerie

Sur iOS 26 ou plus récent, ouvre **Mes réveils** et touche **Tester le réveil**, puis verrouille l’iPhone sans forcer la fermeture de Ringside. Le serveur envoie le signal de test après environ 20 secondes. Une fois le signal reçu, Ringside demande à AlarmKit de faire sonner l’iPhone trois secondes plus tard. Vérifie que le réveil s’affiche et qu’il faut l’arrêter. Si le signal n’est pas arrivé après 90 secondes, l’application te le signale au retour.

Le résultat doit être publié et l’iPhone doit avoir une connexion. [iOS peut retarder l’exécution en arrière-plan](https://developer.apple.com/documentation/uikit/uiapplicationdelegate/application(_:didreceiveremotenotification:fetchcompletionhandler:)). Une alerte sonore de secours de huit secondes dépend des réglages de son et de concentration. Seul le réveil [AlarmKit](https://developer.apple.com/documentation/alarmkit/scheduling-an-alarm-with-alarmkit) peut sonner en mode silencieux.

## Site web

Le navigateur doit rester au premier plan, écran allumé et volume multimédia audible. Les autorisations et les contraintes du navigateur sont distinctes de celles de l’application iPhone.

## Programme

Les cartes UFC et PFL proviennent d’ESPN. La boxe, le kick-boxing et le muay-thaï sont renseignés dans [le calendrier](worker/src/calendar.js). Les dates sont en UTC et les écrans convertissent les heures dans le fuseau du téléphone.

Le combat du 24 décembre 2026 entre Jake Paul et Cédric Doumbè reste dans les archives du calendrier et les scénarios de test. [MMA Fighting](https://www.mmafighting.com/boxing/527791/paul-vs-doumbe-results-live-updates-of-the-undercard-and-main-event-boxing) a publié les résultats. La page d’accueil privilégie les prochaines affiches.

[Guide technique](README.md) · [Tests iOS](tests/ios/README.md) · [Illustrations](ARTWORK.md)
