# Direction UX/UI

Atelier de travail pour des organisateurs : navigation latérale stable, bibliothèque de champs à gauche, badge au centre et propriétés à droite. Sur écran étroit, le badge passe en premier puis les outils et les propriétés se suivent dans la page.

Palette forêt/ivoire et accents sauge, surfaces opaques, hiérarchie sobre, typographie système et icônes SVG cohérentes. L’action principale est l’enregistrement ; l’aperçu, la duplication et l’export sont secondaires. Les modules futurs sont informatifs et ne simulent pas des écrans fonctionnels.

Les recherches du catalogue ui-ux-pro-max ont retourné des compositions de pages marketing plutôt qu’un atelier d’édition. Aucun résultat n’a été retenu comme système vérifié ; la composition applique les recommandations générales d’accessibilité et d’interaction des skills fournis. Le skill Ionic guide l’adaptation tactile ; le frontend reste en Angular natif, sans dépendance Ionic nécessaire pour cet outil desktop.

Alternatives au glisser-déposer : position et taille numériques, déplacement aux flèches avec pas accéléré via Maj. Focus visible, nom accessible des champs, annonces de statut, formulaire de connexion dans un dialogue natif avec gestion modale du focus, mouvement réduit et suppression annulable.

Références consultées : [Angular](https://angular.dev/overview), [Web Interface Guidelines](https://raw.githubusercontent.com/vercel-labs/web-interface-guidelines/main/command.md), skills locaux Angular, Ionic Design et UI UX Pro Max.

Validation réalisée : compilation Angular stricte et tests API. Le navigateur intégré n’a pas pu accéder au serveur local Windows ; la revue visuelle, les essais tactiles et l’audit AXE restent à réaliser dans un navigateur local.
