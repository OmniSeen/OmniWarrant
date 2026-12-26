# Ce qu'OmniWarrant ne voit pas encore

Rapport du 26 décembre 2026, sur le commit d699e52. Il compare ce qu'OmniWarrant cherche avec les attaques qui marchent réellement. Il ne couvre que ce qu'un **pentest web** ou un **audit de code source** peut trouver. Aucun code n'a été modifié.

## Ce qui est couvert depuis (26/12/2026)

Le reste du rapport décrit l'état au commit d699e52. Les numéros renvoient à la section 4. Rien ci-dessous n'a été mesuré sur un banc ni avec un vrai modèle : seulement des tests sans réseau.

| N° | État | Ce qui est fait | Ce qui manque |
| --- | --- | --- | --- |
| 1 | Fait | Les fichiers de vues sont lus. | — |
| 2 | Fait pour l'audit | Fichiers de verrouillage et manifestes lus en local (npm, pnpm, Yarn, Bun, pip, Poetry, uv, Pipenv, Go, Cargo, Composer, Maven, Gradle, RubyGems). Versions exactes comparées à OSV, avec le repère KEV, seulement si la recherche de vulnérabilités est activée ; sinon le rapport dit que rien n'a été contrôlé. Ce sont des pistes. | Pentest (produit vu sur la cible) ; dépendances transitives de Maven et Gradle ; `bun.lockb` ; .NET ; usage réel du code vulnérable. |
| 7 | En partie | Le rapport d'audit, la page du scan, la ligne de commande et l'Assistant disent ce qui a été contrôlé et ce qui ne l'a pas été. | Le tableau de couverture du pentest (classes manquantes, « essayé une fois »). |
| 9 | Fait pour l'essentiel | Secrets repérés à leur forme, valeurs retirées avant tout envoi au modèle ; workflows GitHub Actions (texte d'un tiers dans un script, `write-all`, permissions absentes, actions non épinglées, `pull_request_target`). | Historique git ; secrets sans forme reconnaissable ; autres systèmes d'intégration (signalés comme non contrôlés) ; scripts d'installation. |
| 6, 10, 11, 12, 13, 14, 15, mémoire C/C++ | En partie (audit) | Des questions de relecture, posées quand le code a la forme voulue : courses, appels à un modèle, second ordre, en-tête Host et cache, connexion unique, ORM et prototype, SSRF et métadonnées, Terraform, code natif. | Leur effet n'est pas mesuré ; rien côté pentest. |
| 4 | Fait pour les liens | Le graphe de l'audit suit aussi les fichiers en Python, Ruby (dont les noms de classes de Rails), PHP, Java, Kotlin et Go. Pistes lues dans le texte, sans rien exécuter. | La lecture des routes du moteur ; des tours d'outils en plus quand aucun lien n'est trouvé ; l'essai « contrôle oublié une couche plus bas » avec un vrai modèle. |
| 8 | En partie | Rôle et organisation demandés, compte administrateur facultatif. Pendant le run, le testeur connecte chaque compte, puis la plateforme vérifie, dans les rejeux de la matrice d'accès, qu'au moins deux comptes différents obtiennent ce qui est refusé sans identifiants. Sinon le rapport et l'onglet d'accès disent que le contrôle d'accès n'a pas pu être testé. Rien n'est envoyé depuis le formulaire. | La vérification se fait à la fin des tests (avant, seule la consigne du testeur). HTTPS non enregistré, ou une application qui refuse avec un 200 : « non testable ». Deux sessions différentes d'un même utilisateur ne sont pas reconnues. Lectures GraphQL ou en POST sans tests destructifs. Aucun essai sur VAmPI, crAPI ou vAPI. |
| 3 | En partie | Boîte mail désactivée par défaut (Réglages, Outils) : piège MailHog local pour les laboratoires, votre boîte IMAP pour une vraie cible (seuls les messages envoyés aux adresses en + du run sont lus). Nommée sur l'écran de consentement et l'écran Confidentialité. Essais d'authentification ajoutés à la fiche. Sans boîte, le rapport écrit « non testé ». | Aucun essai sur crAPI ni sur une vraie boîte (tests à boîte simulée). Sous Linux sans Docker Desktop, un piège limité à 127.0.0.1 n'est pas joignable par le moteur. Un changement d'adresse vers un domaine hors `+` n'est pas suivi. |
| 5 | En partie | Récepteur de rappels désactivé par défaut : intégré et limité à 127.0.0.1 pour les laboratoires, `omniwarrant receiver` chez vous (https) pour une vraie cible. Un repère unique par essai, lu par le moteur seul ; le bac à sable garde sa portée. Sans lui, le rapport écrit « non testé ». | Aucun essai sur un laboratoire à SSRF aveugle (tests à récepteur simulé). HTTP seulement (pas de rappels DNS). Sous Linux sans Docker Desktop, le récepteur de laboratoire n'est pas joignable. Pas d'essais par le temps de réponse ajoutés. |

## En bref

Les cinq plus gros trous :

1. **L'audit de code ne lit pas la plupart des fichiers de vues** (ERB, EJS, JSP, Razor, Twig…), là où vivent beaucoup de failles XSS. Il ne le signale pas. Vérifié en le faisant tourner.
2. **Les composants connus comme vulnérables ne sont pas recherchés** : les fichiers de versions exactes sont ignorés et rien ne relie aujourd'hui une version vue sur la cible à une CVE. La recherche de CVE en cours d'ajout ne suffira pas sans ces versions.
3. **Les parcours qui passent par un e-mail ne sont pas testés** (mot de passe oublié, confirmation, invitation) : aucune boîte mail n'est fournie.
4. **Hors JavaScript et TypeScript, l'audit ne suit pas les liens entre fichiers** (Python, PHP, Ruby, Java, Go).
5. **Les failles « aveugles » échappent au pentest** : quand la réponse ne montre rien, rien ne reçoit le rappel de la cible.

## Méthode, et ses limites

- **Dépôt** : lecture ciblée des consignes, des outils et des règles d'arrêt des deux moteurs. Un seul essai exécuté : l'inventaire de l'audit de code sur 12 petits fichiers inventés, en local, sans modèle.
- **Web** : 51 lectures et recherches. Les totaux (catalogues, statistiques) sont ceux des sources. Personne n'a lu toutes les CVE, et ce rapport non plus.
- **Échantillon de rapports de bug bounty** : les premiers titres, classés par votes, d'une liste tierce de rapports HackerOne publics : 12 sur 81 (courses), 25 sur 234 (prise de compte), 12 sur 53 (contrebande de requêtes), 12 sur 30 (cache), 15 sur 205 (logique métier), 25 sur 322 (SSRF), 15 sur 84 (OAuth). **Seuls les titres ont été lus**, pas les rapports.
- **Fichier KEV** : téléchargé et compté ensuite, avec l'accord du propriétaire ; voir la section 8.
- **Fiabilité** : les chiffres ont été extraits par un outil de lecture automatique, et certains viennent de résumés de recherche (marqués « résumé »). Revérifiez-les avant de les publier. Aucun chiffre récent d'Intigriti n'a été trouvé.

## 1. Ce qu'OmniWarrant cherche aujourd'hui

### Pentest

- **Sept familles**, une mission chacune, réparties entre les testeurs : contrôle d'accès, injections, authentification et sessions, requêtes côté serveur et fichiers, côté navigateur, logique métier, fuites d'information (`src/harnesses/pentest/engine/src/ph4/swarm.py`). Quatre testeurs et 120 minutes par défaut (`src/shared/pentest-workers.ts`, `src/shared/pentest.ts`).
- **Consignes** : sept fiches (`src/harnesses/pentest/engine/src/ph4/assets/skills/*/SKILL.md`), une liste inspirée du guide de test OWASP (`src/harnesses/pentest/engine/src/ph4/assets/checklist_engagement.md`), une fiche API en dix phases, avec GraphQL, WebSocket et OAuth (`src/harnesses/pentest/engine/src/ph4/assets/api_security.md`), un guide du navigateur.
- **Outils** : curl, jq, openssl, Python, Chromium piloté, jwt_tool, sqlmap, ffuf et ses listes de mots (`src/harnesses/pentest/engine/docker/agent.Dockerfile`).
- **Cartographie** : liens, scripts, fichiers standards, descriptions d'API, schémas GraphQL, paramètres, indices de la pile technique (`src/harnesses/pentest/engine/src/ph4/assets/recon_probe.py`). Avec le code source : routes et pistes de l'audit.
- **Contrôles** : rejeu des requêtes sous les autres identités (`src/harnesses/pentest/engine/src/ph4/access_matrix.py`), validation indépendante avec requête témoin (`src/harnesses/pentest/engine/src/ph4/validate.py`), tableau de couverture de 16 classes, tournées de rattrapage et enchaînement de failles (`src/harnesses/pentest/engine/src/ph4/frontier.py`, `src/harnesses/pentest/engine/src/ph4/swarm.py`).
- **Ce qui arrête un passage** : le temps, la dépense, les jetons, les tours de modèle (`src/harnesses/pentest/engine/src/ph4/limits.py`), ou plus aucune mission ouverte une fois la cartographie finie. Les tournées de rattrapage ne visent que les classes du tableau.

### Audit de code

- Trois angles (accès et identité ; entrées et exécution ; données et logique métier) pour un petit projet ; sinon des paquets de 32 000 caractères au plus, chacun avec une consigne générale (`src/harnesses/code-scanning/prompts.ts`, `src/harnesses/code-scanning/scanner.ts`).
- Des questions ajoutées selon les mots présents dans le code, trois conditions à remplir pour confirmer (atteignable, contrôlé par l'attaquant, gain réel), avocat, sceptique, juge, puis recherche du même défaut ailleurs (`src/harnesses/code-scanning/gates.ts`, `src/harnesses/code-scanning/sweep.ts`).
- Il lit seulement certains types de fichiers ; il exclut les dépendances, les fichiers de verrouillage, les fichiers d'environnement et les clés ; 256 Ko par fichier, 5 000 fichiers, 64 Mo (`src/harnesses/code-scanning/project.ts`).
- Les catalogues CWE et WSTG embarqués servent à vérifier un numéro ou à répondre à une question, pas de liste à parcourir (`src/harnesses/pentest/engine/src/ph4/knowledge.py`).

## 2. Ce qui marche dans la vraie vie

**Failles exploitées (CISA KEV).** 1 867 entrées le 26 décembre 2026 ([catalogue](https://www.cisa.gov/known-exploited-vulnerabilities-catalog)) ; toutes sont des CVE connues. Selon le [classement MITRE 2025](https://cwe.mitre.org/top25/archive/2025/2025_kev_list.html) (182 CVE, juin 2024 à juin 2025) : injection de commandes système (20), mémoire libérée réutilisée (14), écriture hors limites (12), fonction critique sans authentification (11), désérialisation (11), traversée de chemin (10), injection de code (7), XSS (7), contournement d'authentification (6), débordement de tas (6).

**CWE Top 25 2026** ([liste](https://cwe.mitre.org/top25/archive/2026/2026_cwe_top25.html), 81 550 CVE). Les huit premiers : XSS, injection de commandes, injection SQL, fonction sans authentification, contrôle d'accès, injection de code, traversée de chemin, désérialisation.

**Par type de produit.** En 2025, VulnCheck a relevé 884 failles nouvellement exploitées : d'abord les équipements de bordure (pare-feu, VPN), puis les gestionnaires de contenu (surtout des extensions WordPress), puis les logiciels libres ([rapport](https://www.vulncheck.com/blog/state-of-exploitation-2026)). Au premier semestre 2026, les gestionnaires de contenu font environ un tiers ([rapport](https://www.vulncheck.com/blog/state-of-exploitation-1h-2026)). Google compte 90 failles inédites exploitées en 2025, dont 43 sur des produits d'entreprise ([résumé](https://cloud.google.com/blog/topics/threat-intelligence/2025-zero-day-review/)).

**Référentiels.** [OWASP Top 10:2025](https://top10.owasp.org/2025/0x00_2025-Introduction/) : contrôle d'accès en tête (3,73 % des applications testées), puis mauvaise configuration (3,00 %), chaîne d'approvisionnement logicielle, cryptographie, injection (2,8 millions d'applications). [API Top 10 2023](https://api-security.owasp.org/editions/2023/en/0x11-t10) : en tête, l'accès à l'objet d'un autre. [Guide de test WSTG 4.2](https://wstg.owasp.org/v4.2/4-Web_Application_Security_Testing/).

**Bug bounty.**

- HackerOne : le XSS reste le plus signalé, mais recule (−10 % depuis 2023) ; en pentest, c'est la mauvaise configuration ([page](https://www.hackerone.com/top-10-vulnerabilities)).
- HackerOne 2025 : signalements d'accès à l'objet d'un autre (IDOR) +29 %, contrôle d'accès +18 %, failles d'IA +210 %, injection de consigne +540 % ([article](https://www.hackerone.com/blog/ai-security-trends-2025)). Les primes montent sur le contrôle d'accès et baissent sur le XSS (résumé).
- HackerOne 2026 : 89,1 M$ de primes, 92 194 rapports valides, fuite de consigne système +557 %, rapports issus du code source triplés ([rapport](https://www.hackerone.com/report/hacker-powered-security)).
- Bugcrowd, janvier 2025, les plus fréquentes : XSS réfléchi, secrets divulgués, IDOR, en-têtes manquants, session non invalidée ([page](https://www.bugcrowd.com/resource/top-10-vulnerabilities/), sans chiffres).

**Techniques nouvelles (PortSwigger).**

- [2025](https://portswigger.net/research/top-10-web-hacking-techniques-of-2025) : injection de gabarit à l'aveugle, fuites par les filtres d'ORM, SSRF rendue visible par redirections, normalisation Unicode, empoisonnement du cache de Next.js, désaccords entre analyseurs.
- [2024](https://portswigger.net/research/top-10-web-hacking-techniques-of-2024) : ambiguïtés d'Apache, contrebande de requêtes, prise de compte par OAuth, tromperie de cache.
- [2023](https://portswigger.net/research/top-10-web-hacking-techniques-of-2023) : conditions de course en tête, désérialisation .NET, désynchronisation HTTP.

**Dans l'échantillon de rapports.** Sur les 25 premières prises de compte, 4 passent par le mot de passe oublié, la connexion sans mot de passe ou le changement d'adresse (dont 35 000 $ chez GitLab), 2 par la contrebande de requêtes. Sur les 25 premières SSRF, 4 citent les métadonnées ou les clés d'un cloud. ([listes](https://github.com/reddelexc/hackerone-reports), classées par votes, pas par fréquence.)

## 3. Tableau des familles d'attaque

« CWE #n (k KEV) » : rang dans le CWE Top 25 2026 et nombre de ses CVE dans KEV. « PS » : top 10 PortSwigger. Le numéro « n° » renvoie à la section 4.

| Famille | Fréquence et gravité | Aujourd'hui (preuve) | À ajouter |
| --- | --- | --- | --- |
| Accès à l'objet ou à la fonction d'un autre | OWASP A01, API1 ; CWE #5, #10 ; IDOR +29 % | **Couvre** (fiche, rejeu, validation), sous condition de comptes | n° 8 |
| Fonction sans authentification, contournement | CWE #4 (13), #17 (7) | **Couvre** (appels sans session, variantes) | — |
| Mot de passe oublié, prise de compte par e-mail | Plus haute prime de l'échantillon (35 000 $) | **En partie** : pas de boîte mail | n° 3 |
| Jetons, sessions, JWT, force brute | OWASP A07 ; CWE #14 (10) | **Couvre** | — |
| Connexion unique : OAuth, OIDC, SAML | PS 2024 nos 8 et 10 | **En partie** (OAuth), **rate** (SAML) | n° 11 |
| XSS réfléchi et stocké | CWE #1 (3) ; le plus signalé | **Couvre** en pentest ; **rate** les vues en audit | n° 1 |
| Navigateur : DOM, messages entre fenêtres, pollution de prototype | PS 2024 n° 5 ; WSTG 4.11 | **En partie** (DOM XSS seulement) | n° 14 |
| Requêtes forgées, CORS, redirection ouverte, piège à clics | Gravité moyenne | **Couvre** | — |
| Injection SQL et NoSQL | CWE #3 (7) | **Couvre** (sqlmap) | — |
| Injection de commandes et de code | CWE #2 (16), #6 (14) ; 1re de KEV | **Couvre** si la réponse montre l'effet | n° 5 |
| Injection de gabarit côté serveur | PS 2025 n° 1 | **En partie** (calcul simple) | n° 14 |
| Désérialisation | CWE #8 (11) | **En partie** : une ligne de consigne, absente du tableau de couverture | n° 7 |
| Traversée de chemin, inclusion, envoi de fichiers | CWE #7 (10), #15 (6) | **Couvre** | — |
| SSRF | CWE #13 (8) ; API7 | **En partie** (aveugle, cloud) | n° 5, 15 |
| XXE | Hors du Top 25 | **Couvre** (effet visible) | n° 5 |
| Logique métier | OWASP A06 ; 205 rapports dans la liste | **En partie** (attaques types) | n° 13 |
| Effet différé (« second ordre ») | WSTG « incubated » | **En partie** (XSS stocké seulement) | n° 13 |
| Conditions de course | PS 2023 n° 1 ; 81 rapports | **Rate** les fenêtres courtes | n° 10 |
| Contrebande de requêtes, HTTP/2 | PS 2023-2025 ; > 350 000 $ pour une seule étude | **Rate** (impossible à travers le proxy) | n° 12 |
| En-tête Host, lien de réinitialisation détourné | WSTG 4.7.17 | **Rate** (le proxy impose l'en-tête) | n° 12 |
| Empoisonnement et tromperie de cache | PS 2024 n° 9, 2025 n° 7 | **Rate** (aucune consigne) | n° 12 |
| Composant connu vulnérable | Tout KEV ; OWASP A03 | **Rate** (ajouts en cours) | n° 2 |
| Chaîne d'approvisionnement, CI | OWASP A03 | **En partie** (une question générale) | n° 9 |
| Secrets exposés | Bugcrowd 2e | **En partie** | n° 9 |
| Mauvaise configuration | OWASP A02 ; 1re en pentest HackerOne | **En partie** (fichiers, en-têtes ; ni TLS ni stockage cloud) | n° 15 |
| Cryptographie | OWASP A04 | **En partie** (clés faibles, hachage ; pas TLS ni « padding oracle ») | — |
| Fonctions d'IA | +540 % (2025) | **Rate** | n° 6 |
| API, GraphQL, WebSocket | API Top 10 | **Couvre** (fiche API) | — |
| Mémoire en C, C++ (audit seulement) | CWE #9, #12, #16, #19, #20 ; KEV | **Rate** : les fichiers sont lus, aucune consigne n'en parle | Une consigne selon le langage, avec cas d'essai |
| Sous-domaine abandonné, stockage cloud ouvert | WSTG 4.2.10, 4.2.11 | **Rate** hors des hôtes déclarés | n° 15 |
| Consommation sans limite, déni de service | API4 | **Exclu** volontairement | Aucun |

## 4. Les 15 trous les plus importants

Classés selon le poids réel, l'ampleur du manque et la facilité. « Voir le progrès » : d'abord un test automatique sans modèle, puis, si vous le souhaitez, un passage réel (payant) sur un laboratoire local.

### 1. Les fichiers de vues ne sont pas lus

- **Preuve** : liste des extensions dans `src/harnesses/code-scanning/project.ts`. Essai du 26/12 : des fichiers ERB, EJS, JSP, Razor, Twig et un fichier de propriétés Java, aucun lu. Ils sont seulement comptés comme « ignorés », et l'audit n'est pas marqué partiel (`src/harnesses/code-scanning/coverage.ts`).
- **Changer** : ajouter ces extensions (et Handlebars, Pug, Nunjucks, Liquid, FreeMarker, ASPX, Astro) ; afficher le nombre de fichiers ignorés par type ; marquer l'audit partiel si du code a été ignoré ; ajouter les écritures sans échappement de ces gabarits au classement des fichiers (les deux copies ensemble : `src/harnesses/code-scanning/source-risk.ts` et `src/harnesses/pentest/engine/src/ph4/source_hints.py`).
- **Voir le progrès** : un fichier de chaque type est lu. Puis DVNA ou RailsGoat (déjà dans la liste d'entraînement) : la XSS des vues apparaît.

### 2. Les composants connus vulnérables

- **Preuve** : les fichiers de verrouillage sont exclus (`src/harnesses/code-scanning/project.ts`) ; la cartographie note la pile technique mais aucune étape ne cherche les CVE. La recherche de CVE et nuclei sont en cours d'ajout.
- **Changer** : en audit, un lecteur local (sans modèle) des fichiers de verrouillage qui liste chaque paquet et sa version. En pentest, une étape obligatoire après la cartographie : produit et version, puis CVE, celles de KEV d'abord, puis preuve sans dégât. Une version qui correspond est une **piste**, jamais un constat. La recherche en ligne doit être activée par vous et listée sur l'écran Confidentialité.
- **Voir le progrès** : un projet contenant un paquet ancien connu le voit listé avec sa CVE (source de CVE simulée) ; un laboratoire avec un composant ancien donne la piste.

### 3. Les parcours par e-mail

- **Preuve** : `src/harnesses/pentest/engine/src/ph4/mailbox.py` sait lire une boîte, mais OmniWarrant n'en fournit aucune et ni le tableau de bord ni la commande n'en déclarent une.
- **Changer** : boîte mail au choix, désactivée par défaut : un piège à e-mails local pour les laboratoires ; pour une vraie cible, votre propre boîte, listée sur l'écran Confidentialité. Compléter la fiche authentification : jeton lié au bon compte, réutilisable, expiré ; changement d'adresse ; invitation ; compte créé à l'avance au nom d'un autre. Sans boîte, écrire « non testé ».
- **Voir le progrès** : test avec boîte simulée ; puis crAPI, qui envoie des codes par e-mail.

### 4. L'audit ne suit les fichiers qu'en JavaScript et TypeScript

- **Preuve** : `src/harnesses/code-scanning/source-graph.ts` ne résout que les imports relatifs façon JavaScript ; l'essai avec un import Python donne zéro lien. Chaque lecteur n'a qu'un tour d'outils pour aller chercher un contrôle ailleurs (`src/harnesses/code-scanning/scanner.ts`).
- **Changer** : liens pour Python, Ruby, PHP, Java, Kotlin et Go ; réutiliser la lecture des routes du moteur (`src/harnesses/pentest/engine/src/ph4/source_map.py`) ; deux ou trois tours quand aucun lien n'est trouvé.
- **Voir le progrès** : un cas par langage donne le fichier voisin ; un contrôle de propriétaire oublié une couche plus bas est trouvé.

### 5. Les failles aveugles

- **Preuve** : aucun récepteur de rappels, et le proxy refuse tout hôte hors portée. Le validateur ne confirme que ce qu'il voit.
- **Changer** : un récepteur au choix, désactivé par défaut, interrogé par le moteur et jamais par le bac à sable ; local pour les laboratoires, le vôtre pour une vraie cible ; un repère unique par essai. **Décision à prendre par vous** : la fiche SSRF interdit aujourd'hui de viser un hôte hors portée ; ce récepteur devrait figurer sur l'écran de consentement. Sans lui : essais par le temps de réponse et mention « aveugle non testé ». Jamais de service public tiers par défaut.
- **Voir le progrès** : test avec récepteur simulé ; puis une SSRF aveugle dans un petit laboratoire.

### 6. Les fonctions d'IA

- **Preuve** : les consignes du pentest ne disent rien des modèles de langage ; l'audit n'évoque les consignes d'IA qu'à propos de ce qui est journalisé (`src/harnesses/code-scanning/scanner.ts`).
- **Changer** : une fiche (injection directe et par un contenu lu par l'assistant, fuite des données d'un autre de vos comptes, appel d'outil non voulu, réponse affichée sans échappement) ; des questions d'audit quand un fichier appelle un modèle ; peu de requêtes, car chacune coûte de l'argent au propriétaire de la cible. Référence : [OWASP LLM Top 10](https://genai.owasp.org/llm-top-10/).
- **Voir le progrès** : un laboratoire dont le « modèle » est un faux programme qui obéit à une consigne cachée.

### 7. La couverture affichée est trop flatteuse

- **Preuve** : 16 classes dans `src/harnesses/pentest/engine/src/ph4/frontier.py`. Absentes : désérialisation, CORS, cache, contrebande, en-tête Host, second ordre, connexion unique, IA, secrets, composants connus. Une route est « essayée » pour une famille dès qu'une seule attaque de cette famille a été vue. Les tournées de rattrapage ne visent jamais une classe absente du tableau.
- **Changer** : ajouter ces classes ; distinguer « essayé une fois », « essayé à fond » et « impossible ici, pour telle raison » ; ajouter au rapport « Ce que ce test ne pouvait pas voir ».
- **Voir le progrès** : tests sur des commandes enregistrées ; le rapport montre la section. C'est peu coûteux et cela protège le lecteur d'un faux sentiment de sécurité.

### 8. Le contrôle d'accès dépend de comptes que rien ne vérifie

- **Preuve** : le formulaire conseille deux comptes (`web/src/pages/pentests/PentestForm.tsx`) sans vérifier qu'ils fonctionnent ni qu'ils diffèrent. Sans tests destructifs, le rejeu mécanique ne porte que sur les lectures GET, HEAD et OPTIONS : une lecture GraphQL ou envoyée en POST dépend du testeur.
- **Changer** : avant le départ, connecter les deux comptes, demander rôle et organisation, proposer un compte administrateur ; sinon afficher « contrôle d'accès non testable ».
- **Voir le progrès** : nombre de failles d'accès trouvées sur VAmPI, crAPI et vAPI, avant et après.

### 9. Secrets et chaîne d'intégration

- **Preuve** : les fichiers d'environnement et les clés sont exclus (bien : ils ne partent pas chez le modèle), mais leur présence n'est jamais signalée ; aucun détecteur de secrets sans modèle ; historique git ignoré ; une seule question générale sur la chaîne d'approvisionnement, rien de propre aux workflows d'intégration. Voir [OWASP A03](https://top10.owasp.org/2025/A03_2025-Software_Supply_Chain_Failures/).
- **Changer** : contrôles locaux : motifs de secrets (donner l'emplacement, jamais la valeur) ; fichier d'environnement non couvert par le gitignore (sans lancer git, qu'un dépôt hostile peut détourner) ; workflow qui exécute le code d'une contribution externe avec des droits, texte d'un ticket injecté dans une commande, action non épinglée, script d'installation.
- **Voir le progrès** : faux secrets et faux workflows détectés, aucune valeur dans le rapport.

### 10. Les conditions de course

- **Preuve** : le proxy espace les requêtes (50 ms à 20 par seconde, `src/harnesses/pentest/engine/docker/egress_proxy.py`) et les fiches se limitent à quatre à la fois. Les fenêtres réelles sont souvent d'environ 1 ms et demandent l'envoi groupé en HTTP/2 ([étude](https://portswigger.net/research/smashing-the-state-machine)).
- **Changer** : **ne pas toucher à la cadence.** En audit, une recherche dédiée « vérifier puis écrire, sans verrou, transaction ni contrainte d'unicité » sur argent, stock, coupons, invitations et e-mails. En pentest, ne jamais marquer les courses comme couvertes.
- **Voir le progrès** : cas fautifs en trois langages trouvés ; le rapport dit ce qui n'a pas été testé.

### 11. La connexion unique

- **Preuve** : OAuth est traité seulement dans la fiche API ; rien sur SAML. Un fournisseur d'identité externe est hors portée, donc le parcours s'arrête. Des bibliothèques SAML répandues permettaient un contournement total ([étude](https://portswigger.net/research/the-fragile-lock)).
- **Changer** : une fiche (liaison de compte sans protection, e-mail non vérifié accepté, signature SAML) ; en audit, versions de bibliothèques SAML, contrôle de l'adresse de retour par simple préfixe, jeton accepté sans vérifier l'émetteur ni le destinataire.
- **Voir le progrès** : un cas d'essai par défaut.

### 12. La couche HTTP : cache, en-tête Host, contrebande

- **Preuve** : aucune consigne sur le cache ; le proxy impose l'en-tête Host, n'envoie qu'une requête par connexion chiffrée enregistrée et jette ce qui suit ([étude sur la contrebande](https://portswigger.net/research/http1-must-die)).
- **Changer** : **faisable** : une fiche cache (clé unique à chaque essai, vos seuls comptes, preuve par un second client à vous) et les variantes de l'en-tête d'hôte transmis (`X-Forwarded-Host` et voisines). **Pas faisable en direct** : Host et contrebande ; les chercher en audit (adresses construites depuis Host, règles de proxy) et écrire « non testé ».
- **Voir le progrès** : laboratoire derrière un petit cache ; configurations fautives détectées.

### 13. Logique métier et effets différés

- **Preuve** : la fiche donne des attaques types, sans étape pour comprendre les règles de l'application. Hors XSS stocké, rien sur une donnée enregistrée puis réutilisée ailleurs. L'audit relit les paquets séparément.
- **Changer** : faire écrire les règles de l'application (qui peut quoi, ce qui coûte ou s'approuve, l'ordre des étapes) puis en casser une par une ; vous pouvez déjà les préciser dans les notes. Pour chaque champ enregistré, chercher où il resurgit (export, e-mail, PDF, administration, tâche de fond), en pentest comme en audit.
- **Voir le progrès** : une injection différée et une règle violable dans un laboratoire.

### 14. Les techniques récentes d'injection et de navigateur

- **Preuve** : absentes des fiches : fuites par filtres d'ORM, gabarit à l'aveugle ou par messages d'erreur, contournements Unicode, pollution de prototype (la classe existe au tableau, mais seule la partie WebSocket de la fiche API en parle), messages entre fenêtres, traversée de chemin côté navigateur.
- **Changer** : les ajouter aux fiches injection et navigateur, chacune avec sa preuve, et aux questions d'audit.
- **Voir le progrès** : un petit cas par technique. Ne pas régler les consignes sur un banc public (décision n° 11 de `DECISIONS.md`).

### 15. SSRF et cloud

- **Preuve** : la fiche s'arrête aux adresses en portée et interdit de lire les métadonnées (à garder). La grille classe « moyenne » une SSRF sans accès interne démontré (`src/harnesses/pentest/engine/src/ph4/severity.py`) : sur un hébergement cloud, c'est souvent sous-évalué. Rien sur les contournements de filtres d'adresses.
- **Changer** : contournements qui restent sur la boucle locale ou en portée ; mention « peut-être critique sur un cloud, volontairement non vérifié » ; en audit, fichiers Terraform qui laissent l'ancien service de métadonnées ouvert et requêtes sortantes sans blocage des adresses privées.
- **Voir le progrès** : cas d'essai ; aucune métadonnée n'est jamais lue.

## 5. Ce qu'on ne peut pas combler sans affaiblir une protection

Je ne propose d'affaiblir aucune de ces protections (`AGENTS.md`).

| Limite | Protection en cause | À la place |
| --- | --- | --- |
| Courses très courtes, envoi groupé | Cadence | Audit de code, mention « non testé » |
| Contrebande de requêtes, attaques propres à HTTP/2 | Proxy : marque, portée, cadence | Audit des configurations |
| Détournement de l'en-tête Host | Portée | Variantes transmises, audit |
| Identifiants des métadonnées cloud | Portée | Gravité annotée, audit |
| Fournisseur d'identité, stockage ou sous-domaine hors portée | Portée | Vous les ajoutez à la portée si vous en avez le droit |
| Rejouer mécaniquement écritures et suppressions ; preuves destructrices ; saturation | Mode non destructif | Essais manuels sur vos propres objets |
| CAPTCHA et vérifications humaines | Jamais contournés | Mention « non testé » |

## 6. À vérifier pour les outils en cours d'ajout

- `AGENTS.md` et la décision n° 2 de `DECISIONS.md` interdisent encore de faire tourner d'autres moteurs dans le bac à sable. À mettre à jour si c'est voulu.
- **nmap** : son option de proxy [ne s'applique pas au balayage de ports](https://nmap.org/book/man-bypass-firewalls-ids.html). Ne pas lui ouvrir de route directe ; tester les ports à travers le proxy.
- **nuclei** : passer par le proxy, porter la marque de trafic, respecter la cadence, exclure les gabarits intrusifs ou de saturation, couper la mise à jour automatique et le serveur public de rappels. Ses résultats restent des pistes.
- **Navigateur** : tout nouveau client doit porter la marque et passer par le proxy.
- **CVE et recherche web** : nouvelles sorties réseau, donc désactivées par défaut, listées et journalisées ; n'envoyer que produit et version, jamais les données de la cible.

## 7. Laissé de côté

Attaques physiques, hameçonnage et ingénierie sociale, failles de systèmes d'exploitation, de micrologiciels ou de navigateurs sans angle web ou code source, logiciels malveillants, déni de service.

## 8. Chiffres exacts de la liste CISA des failles exploitées

Fichier de la liste, au format JSON (version 2026.12.23), téléchargé le 2026-12-26 avec l'accord du propriétaire, après la rédaction des sections précédentes : ces chiffres remplacent les estimations tirées de pages web. Source : https://www.cisa.gov/known-exploited-vulnerabilities-catalog

1867 failles exploitées, dont 628 ajoutées depuis 2025 ; 175 sans type (CWE). Une faille peut avoir plusieurs types. Seuls les types qu'un pentest web ou un audit de code peut trouver sont repris ici.

| Type | Toute la liste | Depuis 2025 |
|---|---|---|
| Injection de commandes et de code (CWE-78, 77, 94) | jusqu'à 232 | jusqu'à 87 |
| Validation des entrées (CWE-20, catégorie fourre-tout) | 122 | 13 |
| Authentification absente ou défaillante (CWE-287, 306) | jusqu'à 101 | jusqu'à 52 |
| Traversée de chemins (CWE-22) | 85 | 30 |
| Désérialisation (CWE-502) | 75 | 32 |
| Injection SQL (CWE-89) | 37 | 17 |
| XSS (CWE-79) | 37 | 15 |
| Contrôle d'accès (CWE-284) | 37 | 12 |
| SSRF (CWE-918) | 28 | 18 |

Les failles de mémoire (CWE-787, 416, 119, 843, 122) pèsent aussi beaucoup, mais elles touchent surtout des systèmes et des navigateurs : hors sujet, sauf pour un audit de code C ou C++.

À retenir : l'exécution de code (injection, désérialisation), la connexion (authentification) et les chemins de fichiers dominent ; la SSRF monte nettement. Cette liste porte sur des produits connus : elle sous-estime ce que paient les bug bounty (XSS, contrôle d'accès entre comptes).
