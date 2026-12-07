# 05 — Sécurité et RBAC

## 1. Authentification
- Mots de passe hachés en **argon2id** ; politique définie par le tenant (doc 01, TN-12) ; vérification contre une liste de mots de passe compromis (top 100k).
- Access token JWT de 15 min (claims : `sub`, `tid`, `sid`, `perm_ver`) + refresh token rotatif (cookie `httpOnly`, `Secure`, `SameSite=Lax`) ; détection de réutilisation → révocation de toute la famille de jetons.
- 2FA **TOTP** (+ 10 codes de secours) ; OTP par SMS ou e-mail en secours ; obligatoire pour la plateforme.
- Verrouillage progressif ; limitation de débit (Redis) par IP et par compte sur `/auth/*`.
- Réinitialisation du mot de passe par lien à usage unique (30 min), puis invalidation des sessions.
- Portail client : connexion par mot de passe ou **lien magique** (15 min, usage unique, réponse toujours 202, limitation par IP et par compte) ; la réservation en ligne exige un `Idempotency-Key`, un champ piège (honeypot), un captcha configurable et une limitation de débit.

## 2. Autorisation
- **RBAC à permissions fines** `module.action[.scope]`, avec une **portée par établissement** (`user_properties`).
- Rôles système prédéfinis (non supprimables, clonables) :

| Rôle système | Permissions clés |
|---|---|
| Propriétaire | `*` (y compris l'abonnement, la sécurité et le branding) |
| Admin (prompt) | Tout sauf l'abonnement ; utilisateurs, rôles, sécurité, paramétrage |
| Manager (prompt) | Tout l'opérationnel de ses établissements et départements + rapports + plannings |
| Front Desk (prompt) | `reservations.*`, `front_desk.*`, `guests.read`, `guests.create`, `guests.update` (fusion, export et anonymisation réservés au Manager et au-dessus), `folio.post`, `folio.pay`, `cash.session`, `waitlist.*` |
| Housekeeping (prompt) | `housekeeping.*`, `maintenance.create`, `tasks.update_own`, `inventory.consume` (linge, produits) |
| Restaurant Staff (prompt) | `restaurant.orders.*`, `restaurant.tables.*`, `restaurant.reservations.*`, `folio.charge_room`, `pos.pay` |
| Spa Staff (prompt) | `spa.appointments.*`, `spa.records.read/write` (soins attribués), `folio.charge_room` |
| Maintenance (prompt) | `maintenance.*` (bons affectés), `assets.read`, `inventory.consume` (pièces) |
| Caissier | `folio.pay`, `cash.*` |
| Comptable | `reports.*`, `invoices.read`, `city_ledger.*`, `exports.*`, `accounting.read`, `accounting.configure`, `accounting.export`, `accounting.close` (pas `accounting.reopen`) |
| Client (portail) | Son profil, ses réservations, ses demandes, ses factures, ses points (politique `guest_id = self` : l'identifiant du client vient du compte du jeton, jamais de la requête ; la ressource d'un autre répond 404) |

- Permissions analytiques (L16) : `analytics.read` (tableau de bord TO / ADR / RevPAR et rapports de base : Front Desk, Manager, Comptable, Admin, Propriétaire), `analytics.advanced` (départements et prévisions : Manager, Comptable, Admin, Propriétaire ; plan Medium ou Premium), `analytics.staff` (performance individuelle du personnel : Manager, Admin, Propriétaire ; **pas** Front Desk ni Comptable), `reports.export` (exports CSV / Excel / PDF) et `reports.schedule` (envois planifiés, plan Premium). Les destinataires d'un envoi planifié doivent eux-mêmes pouvoir lire le rapport. Chaque export et chaque création ou modification d'un envoi est audité ; un établissement d'un autre tenant répond 404 (RLS), un établissement hors du périmètre du rôle 403.
- Permissions comptables (L22a) : `accounting.read` (plan de comptes, correspondances, écritures et balance, historique des exports et des clôtures : Manager, Comptable, Admin, Propriétaire), `accounting.configure` (plan de comptes et correspondances ; `accounting.manage` reste accepté comme alias : Comptable, Admin, Propriétaire), `accounting.export` (génération et téléchargement des exports ; fonctionnalité `accounting_export`, plans Medium et Premium, sinon `402 FEATURE_NOT_IN_PLAN` : Comptable, Admin, Propriétaire), `accounting.close` (clôture mensuelle, tous les plans : Comptable, Admin, Propriétaire) et `accounting.reopen` (**sensible** : réouverture d'un mois clôturé avec motif obligatoire, auditée ; Admin et Propriétaire seulement, jamais le Comptable). Chaque création de compte, correspondance, export, téléchargement, clôture et réouverture est écrite dans `audit_logs`.
- Permissions du portail côté personnel : `portal.read` (files : réservations en ligne, acomptes, demandes, demandes de service) et `portal.manage` (confirmer, refuser, valider ou rejeter un acompte avec motif) ; la validation d'un acompte exige aussi `folio.pay`. Les rôles Front Desk, Manager, Admin et Propriétaire les portent.
- **Messagerie interne et notifications (L10b)** : `messaging.read` (conversations, cloche, préférences), `messaging.send` (écrire, joindre, modifier ou supprimer ses messages ; portés par tous les rôles du personnel, managers et au-dessus via `*`) et `messaging.manage` (créer des groupes, ajouter ou retirer des membres ; Manager, Admin, Propriétaire). Un utilisateur ne voit que ses conversations : une conversation dont il n'est pas membre, ou d'un autre tenant, répond 404. Les rooms Socket.io `t:{tid}:c:{cid}` sont rejointes par le serveur après vérification d'appartenance (jamais choisies par le client ; l'événement `typing` exige que le socket soit déjà dans la room) ; l'ajout ou le retrait d'un membre et la désactivation d'un compte (déconnexion des sockets) mettent les rooms à jour. Abonnement `SUSPENDED` : lecture seule (402 sur toute écriture). Envoi limité à 30 messages par minute et par utilisateur (429). Texte brut uniquement (HTML refusé, liens http/https seulement), pièces jointes image ou PDF ≤ 5 Mo vérifiées par signature, URL signée 5 min, antivirus non branché (`scanStatus = PENDING`). Suppression logique par l'auteur : le contenu n'est plus servi, l'audit reste. Les préférences de notification (`in_app` par défaut, `email`, `sms` seulement si le tenant a un adaptateur SMS réel) sont par utilisateur et par type ; elles sont appliquées à la création de chaque notification.
- **Effacement des données (PC-06)** : par défaut le client dépose une demande et le personnel la décide sous `guests.anonymize` (Manager et au-dessus, pas Front Desk) ; le réglage `portal.deletion_mode = auto` anonymise immédiatement, sans jamais toucher aux documents financiers (contre-passation, durées légales).
- Permissions sensibles (toujours auditées, éventuellement soumises à 2FA) : `folio.discount`, `folio.reverse`, `invoice.credit_note`, `cash.close_with_variance`, `pos.void`, `night_audit.run`, `loyalty.adjust`, `spa.records.read`, `hr.timeclock.edit`, `users.manage`, `security.manage`, `billing.manage`, `guests.export`, `accounting.reopen`.
- Côté API : middlewares Express `can('reservations.create')` + `requireFeature('spa')` + `subscriptionGuard`. Socket.io : vérifier la permission avant chaque émission ciblée. Côté interface : masquage, jamais comme unique contrôle.
- Le cache des permissions est invalidé via `perm_ver` (incrémenté à chaque changement de rôle).

## 3. Isolation des tenants
Voir doc 03 §4 (RLS + contexte + rooms Socket.io + tests cross-tenant). Fichiers : clés S3 préfixées `t/{tenant_id}/…`, accès uniquement via URL signée (5 min) délivrée après contrôle.

## 4. Impersonation (support)
Elle exige le rôle plateforme `SUPPORT`/`SUPER_ADMIN`, l'autorisation du tenant (`allow_impersonation`), un motif et une durée de 30 min max. Le jeton porte `impersonated_by` ; un bandeau est visible ; certaines actions sont bloquées (changement de mot de passe, sécurité, paiements). Elle est tracée des deux côtés.

## 5. Protection des données
- Données sensibles : pièces d'identité (numéro chiffré, scans en bucket privé chiffré), téléphone, e-mail.
- Conservation paramétrable des fiches de police (par défaut, durée légale locale) ; purge automatique.
- Export des données d'un client (droit d'accès) et anonymisation (droit à l'oubli) sauf obligations légales (factures).
- Journaux sans données sensibles (masquage automatique dans les logs).

## 6. Sécurité applicative (checklist ASVS L2)
En-têtes (CSP stricte, HSTS, X-Frame-Options), CSRF (double-submit sur les cookies), validation Zod sur toutes les entrées, requêtes paramétrées uniquement, upload (type MIME réel, taille, antivirus), SSRF (pas de fetch d'URL utilisateur hors liste blanche), dépendances scannées (Dependabot + `pnpm audit`), secrets en variables d'environnement ou coffre, sauvegardes chiffrées et restauration testée chaque mois, pentest avant la mise en production.

## 7. Audit
Tout événement d'écriture métier, d'authentification, de sécurité et de facturation produit une entrée `audit_logs` (avant/après en diff JSON). Les entrées sont immuables (pas d'UPDATE/DELETE, rôle DB dédié), consultables et exportables par le tenant, avec une rétention de 1 an minimum.

## 8. Import de données (L21)
- Permissions `imports.read` (historique et rapports : Admin, Propriétaire, Manager) et `imports.run` (assistant d'import : Admin, Propriétaire, Manager) ; `FRONT_DESK` et les autres rôles sont refusés. Routes `/api/v1/t/imports/*` protégées par `requireFeature('lodging.core')` (types hors forfait : `402 FEATURE_NOT_IN_PLAN`) et `can()` ; le `tenant_id` vient du contexte, jamais du fichier.
- Le fichier est stocké via l'abstraction `files` (bucket privé, `is_sensitive`, statut d'analyse antivirus `PENDING`) ; un fichier déclaré infecté est refusé (`FILE_INFECTED`). Limites de taille et de lignes par réglages ; type réel du fichier contrôlé (CSV ou XLSX).
- Injection de formules : les cellules commençant par `= + - @` sont neutralisées dans les CSV d'erreurs et les modèles générés.
- Consentements (marketing, etc.) : créés uniquement depuis une colonne explicite du fichier, avec la source `import:<id>` ; jamais déduits. Les doublons clients (L9) sont proposés, jamais fusionnés automatiquement.
- Historique immuable (`import_runs`) ; les valeurs personnelles des cellules sont effacées après `imports.retention_days` ; le rapport conservé ne contient aucune valeur de cellule. Lancement, reprise, annulation et simulation sont écrits dans `audit_logs` (`imports.job.*`, `imports.run.*`).
- Une période comptable clôturée (L22) bloque l'import des acomptes de réservation.
