# 04 — Modèle de données (logique)

Conventions : PK `id UUID v7`, `created_at`, `updated_at`, `created_by`. Toute table métier tenant a `tenant_id` (FK + RLS) et, si pertinent, `property_id`. Montants en `BIGINT` + `currency CHAR(3)`. Suppression logique (`deleted_at`) uniquement pour les référentiels.

## 1. Plateforme (sans RLS — accès admin uniquement)
| Table | Colonnes principales |
|---|---|
| `platform_users` | email, password_hash, name, role (`SUPER_ADMIN`/`FINANCE`/`SUPPORT`/`READ_ONLY`), totp_secret_enc, is_active, failed_attempts, locked_until, last_login_at |
| `platform_password_history`, `platform_mfa_backup_codes` | platform_user_id, hash / code_hash, used_at, created_at |
| `plans` | code (`STANDARD`/`MEDIUM`/`PREMIUM`), name, description, trial_days, sort, is_public, is_active |
| `plan_prices` | plan_id, billing_cycle (`MONTHLY`/`QUARTERLY`/`YEARLY`), currency, amount, valid_from, valid_to |
| `plan_features` | plan_id, feature_key, enabled |
| `plan_quotas` | plan_id, quota_key, limit (NULL = illimité) |
| `tenants` | slug (unique), name, legal_name, country, phone, email, status, default_locale, default_currency, timezone, allow_impersonation, perm_ver, notes, tags |
| `tenant_domains` | tenant_id, hostname (unique), type (`SUBDOMAIN`/`CUSTOM`), verified_at, tls_status |
| `tenant_overrides` | tenant_id, kind (`FEATURE`/`QUOTA`/`DISCOUNT`), key, value, ends_at |
| `subscriptions` | tenant_id, plan_id, billing_cycle, status (`TRIALING`/`ACTIVE`/`PAST_DUE`/`SUSPENDED`/`CANCELLED`), trial_ends_at, current_period_start, current_period_end, grace_ends_at, cancel_at, pending_plan_id, pending_cycle, pending_effective_at, suspended_at, cancelled_at, price_snapshot |
| `subscription_events` | subscription_id, from_status, to_status, reason, actor |
| `platform_invoices` | tenant_id, subscription_id, number (unique), issue_date, due_date, period_start, period_end, subtotal, tax, total, amount_paid, status (`ISSUED` = ouverte), kind (`SUBSCRIPTION`/`RENEWAL`/`PRORATA`/`ADDON`/`MANUAL`), void_reason, voided_at, pdf_file_id |
| `platform_invoice_lines` | invoice_id, label, qty, unit_amount, amount |
| `payments` | tenant_id, amount, currency, method (`MIXX`/`MOOV_MONEY`/`CASH`/`CARD`), reference, paid_at, status (`PENDING_VALIDATION`/`CONFIRMED`/`REVERSED`), provider (défaut `manual`), provider_payload, attachment_file_id, note, recorded_by, validated_by, reversed_by, reversal_reason, receipt_number, receipt_file_id (posé une fois). **UNIQUE (method, reference) WHERE reference IS NOT NULL AND status <> 'REVERSED'** |
| `payment_allocations` | payment_id, invoice_id, amount |
| `tenant_credits` | tenant_id, amount, source_payment_id, consumed_amount |
| `payment_declarations` | tenant_id, amount, method, reference, paid_at, attachment_file_id, status (`SUBMITTED`/`APPROVED`/`REJECTED`), reviewed_by, reject_reason, payment_id |
| `platform_settings` | key, value (JSONB) — infos de facturation, instructions de paiement, délais de grâce et de purge, relances |
| `announcements`, `support_tickets`, `support_messages` | — |
| `platform_audit_logs` | actor_id, action, entity, entity_id, before, after, ip, user_agent, at |
| `sequences` | scope (`platform` ou `tenant_id:property_id`), key, year, next_value |

## 2. Tenant — IAM, sécurité et branding (RLS)
| Table | Colonnes principales |
|---|---|
| `users` | tenant_id, email, phone, name, password_hash, status (`INVITED`/`PENDING_VERIFICATION`/`ACTIVE`/`DISABLED`), disabled_from_status (statut détenu à la désactivation, rétabli à la réactivation : un propriétaire inscrit non vérifié redevient `PENDING_VERIFICATION`), totp_secret_enc, must_change_password, failed_attempts, locked_until, last_login_at |
| `password_history` | tenant_id, user_id, hash, created_at |
| `mfa_backup_codes` | tenant_id, user_id, code_hash, used_at |
| `user_properties` | user_id, property_id |
| `roles` | tenant_id, name, is_system, description |
| `role_permissions` | role_id, permission_key (ex. `reservations.create`) |
| `user_roles` | user_id, role_id |
| `security_policies` | tenant_id, pwd_min_length, pwd_require_classes, pwd_expiry_days, pwd_history, mfa_mode (`OFF`/`OPTIONAL`/`REQUIRED_FOR_ROLES`/`REQUIRED_ALL`), mfa_roles, session_idle_minutes, max_sessions, lockout_threshold, lockout_minutes, ip_allowlist (CIDR[]), allow_impersonation |
| `sessions` | user_id, refresh_hash, kind (`STANDARD`/`IMPERSONATION`), impersonated_by, ip, user_agent, expires_at, revoked_at (sessions portail / plateforme : Redis) |
| `audit_logs` | tenant_id, user_id, impersonated_by, action, entity, entity_id, before, after, ip, at (partitionnée par mois) |
| `branding` | tenant_id, logo_file_id, logo_dark_file_id, favicon_file_id, primary_color, secondary_color, login_bg_file_id, login_message, doc_header, doc_footer, legal_mentions, signature_file_id, email_sender_name, legal_form, tax_id (NIF), rccm, tax_regime, legal_address, public_languages, public_contact |
| `message_templates` | tenant_id, channel, code, locale, subject, body |

## 3. Tenant — opérationnel (RLS)
| Table | Colonnes principales |
|---|---|
| `properties` | tenant_id, name, address, city, country, phone, email, tax_id, rccm, currency, timezone, checkin_time, checkout_time, business_date, closed_through_date (dernière journée clôturée par l'audit de nuit : aucune écriture de folio ni encaissement daté à cette date ou avant — trigger `hm_closed_day_guard`) |
| `room_types` | property_id, code, name, name_i18n, description_i18n, max_adults, max_children, base_occupancy, beds, size_m2, amenities[], photos[] |
| `rooms` | property_id, room_type_id, number, floor, building, hk_status, is_active, features[] |
| `room_blocks` | room_id, from_date, to_date, reason (`MAINTENANCE`/`OUT_OF_SERVICE`) |
| `taxes` | property_id, code, name, type (`PERCENT`/`FIXED_PER_PERSON_NIGHT`/`FIXED_PER_NIGHT`), value, inclusive, applies_to |
| `rate_plans` | property_id, code, name, meal_plan (`RO`/`BB`/`HB`/`FB`), cancellation_policy_id, is_public, company_id |
| `seasons` | property_id, name, from_date, to_date, priority |
| `rates` | rate_plan_id, room_type_id, season_id, dow_mask, price, extra_adult, extra_child, min_stay, max_stay, closed_to_arrival, closed_to_departure |
| `policies` | property_id, kind (`CANCELLATION`/`DEPOSIT`), rules (JSONB) |
| `guests` | tenant_id, first_name, last_name, gender, birth_date, birth_place, nationality, profession, phone, email, address, id_doc_type, id_doc_number_enc, id_doc_file_id, tags[], vip, is_blacklisted + blacklist_reason / blacklisted_at / blacklisted_by (motif obligatoire : CHECK), notes, merged_into_id + merged_at (fusion de doublons : suppression logique, CHECK de cohérence), anonymized_at (anonymisation irréversible) — recherche et alertes : voir §3 ter |
| `companies` | tenant_id, name, tax_id (NIF), address, contact (JSON : nom, fonction, e-mail, téléphone), credit_limit, rate_plan_id (tarif négocié), conditions, payment_terms_days — compte débiteur : `folios` kind `COMPANY` (une par établissement) |
| `reservations` | property_id, number, status, source, segment, booker_guest_id, company_id, group_id, arrival, departure, adults, children, notes, option_expires_at, cancelled_at, cancel_reason, penalty_kind (`CANCELLATION`/`NO_SHOW`), penalty_amount (facturé, 0 si exonéré), penalty_computed_amount, penalty_currency, penalty_waived, penalty_business_date, penalty_lines (JSONB, détail par ligne) — pénalité : tout NULL ou tout renseigné (CHECK) ; `custom_fields` ne contient que des champs personnalisés (clé `_sys` refusée) |
| `reservation_rooms` | reservation_id, room_type_id, room_id (nullable jusqu'à l'affectation), rate_plan_id, arrival, departure, status, daily_prices (JSONB) |
| `unit_nights` | tenant_id, unit_id (= `rooms.id`), night, reservation_room_id — **UNIQUE (unit_id, night)** |
| `waitlist_entries` | property_id, guest_id, room_type_id, arrival, departure, adults, children, status (`WAITING`/`OFFERED`/`ACCEPTED`/`EXPIRED`/`CANCELLED`), offered_at, offer_expires_at, priority, reservation_id (UNIQUE, réservation créée à l'acceptation) |
| `reservation_guests` | reservation_room_id, guest_id, is_primary |
| `groups` | property_id, name, company_id, master_folio_id, allotment_reservation_id (UNIQUE : réservation sans réservant qui retient le bloc), release_date (libération des chambres non attribuées) |
| `group_blocks` | group_id, room_type_id, rooms (> 0) — bloc contracté par type, **UNIQUE (group_id, room_type_id)** ; les chambres retenues restent les lignes de la réservation d'allotement (retenues = lignes actives, attribuées = lignes des réservations du groupe) |
| `stays` | reservation_room_id, checked_in_at, checked_in_by, checked_out_at, checked_out_by |
| `police_records` | property_id, stay_id, guest_id, business_date, provenance, destination, purpose, snapshot (JSONB, copie légale), signature_file_id — **immuable** |
| `stay_events` | stay_id, type (`ROOM_CHANGE`/`EXTEND`/`SHORTEN`/`EARLY_DEPARTURE`/`CHECKOUT_OVERRIDE`), reason, actor_id, payload, at — **immuable** |
| `folios` | property_id, kind (`STAY`/`GROUP`/`COMPANY`/`OTHER`), reservation_id + reservation_room_id (FK RESTRICT, posés dès le premier acompte, avant l'arrivée), stay_id / group_id / company_id, number, status (`OPEN`/`CLOSED`), balance — CHECK de cohérence du `kind` ; **UNIQUE (tenant_id, property_id, company_id) WHERE kind = 'COMPANY'** (un compte débiteur par société et établissement) |
| `folio_lines` | folio_id, business_date, type (`ROOM`/`EXTRA`/`POS`/`TAX`/`DISCOUNT`/`ADJUSTMENT`), product_id, label, qty, unit_amount, amount, tax_amount, reversal_of_id, pos_order_id, reason (motif obligatoire des contre-passations et remises — CHECK) |
| `invoices` | property_id, folio_id, number, kind (`INTERIM` : séjour en cours, folio laissé ouvert / `FINAL` / `COMPANY` : compte débiteur / `CREDIT_NOTE`), issue_date, customer_snapshot, totals, status (`ISSUED`/`PARTIALLY_PAID`/`PAID`/`CREDITED` — pas de `VOID` : une facture émise s'annule par avoir), ledger_amount (part payable par le compte débiteur), credit_note_of_id, pdf_file_id — immuable sauf statut et PDF ; le statut d'une facture à `ledger_amount > 0` doit correspondre à ses imputations (trigger) |
| `ledger_allocations` | settlement_id (règlement sur un compte débiteur), invoice_id, currency, amount, reversal_of_id — **append-only** ; un règlement annulé écrit des contre-imputations ; trigger : pas plus que le règlement ni que `ledger_amount` |
| `receipts_payments` (`folio_payments`) | folio_id, amount, method (`MIXX`/`MOOV_MONEY`/`CASH`/`CARD`/`BANK_TRANSFER`/`CITY_LEDGER`), reference, cash_session_id, is_deposit, reversed_by_id, business_date (date d'exploitation à l'encaissement), receipt_number (`REC-AAAA-000001`, sans trou par établissement et année via `sequences` clé `receipt`, UNIQUE par établissement) — **UNIQUE (tenant_id, method, reference) WHERE reference IS NOT NULL AND status <> 'REVERSED' AND amount > 0** |
| `cash_sessions` | property_id, user_id, opened_at, opening_float, closed_at, counted_amount, expected_amount, variance (espèces, devise de la session), expected / counted (JSONB par moyen et devise, figés à la clôture — rapport Z), note — **UNIQUE (tenant_id, property_id, user_id) WHERE closed_at IS NULL** |
| `cash_movements` | cash_session_id, type (`IN`/`OUT`), amount, reason |
| `night_audits` | property_id, business_date, status, started_by, completed_at, locked_at (clôture de la journée), summary (JSONB : état d'exécution — étapes, décisions, alertes ; les KPI sont dans `daily_stats_property`) |
| `hk_tasks` | property_id, room_id, date, assigned_to, type (`CHECKOUT`/`STAYOVER`), status, notes, sort_order, estimated_minutes, inspected_at/by — plan du jour ; **UNIQUE (room_id, date, type)** (génération idempotente) |
| `maintenance_tickets` | property_id, room_id, title, description, priority, status, assigned_to, photos[], blocks_room |
| `products` | property_id, category_id, name, price, tax_id, is_stock_item, stock_item_id |
| `outlets` (POS) | property_id, name, type |
| `pos_orders`, `pos_order_lines` | outlet_id, table, room_id, folio_id, status, totals ; lignes |
| `stock_items`, `warehouses`, `stock_movements`, `stock_counts` | — |
| `suppliers`, `purchase_orders` | (S) |
| `files` | tenant_id, key, mime, size, checksum, is_sensitive |
| `outbox_events` | tenant_id, type, payload, processed_at |

## 3 bis. Modules du prompt « complexe touristique » (RLS)

Remarques :
- `rooms` désigne toute **unité** (chambre, suite, villa, bungalow).
- `reservations` est le **dossier** multi-services : statut `PENDING` (avec `pending_expires_at`), `CONFIRMED`, `CHECKED_IN`, `CHECKED_OUT`, `COMPLETED`, `CANCELLED`, `NO_SHOW`, et colonne `channel` (`FRONT_DESK`/`PORTAL`/`PHONE`/`AGENCY`).

| Domaine | Table | Colonnes principales |
|---|---|---|
| Portail | `guest_accounts` | tenant_id, guest_id, email, password_hash, email_verified_at, locale, last_login_at — UNIQUE (tenant_id, email) |
| Portail | `guest_requests` | stay_id, guest_id, type (`ROOM_SERVICE`/`AMENITY`/`MAINTENANCE`/`OTHER`), details, status, handled_by, linked_order_id / maintenance_request_id |
| Portail | `deposit_declarations` | reservation_id, amount, method (`MIXX`/`MOOV_MONEY`/`BANK_TRANSFER`), reference, attachment_file_id, status (`SUBMITTED`/`APPROVED`/`REJECTED`), reviewed_by, folio_payment_id |
| CRM | `guest_preferences` | guest_id, key, value |
| CRM | `communications` | guest_id, channel (`EMAIL`/`SMS`/`WHATSAPP`/`PHONE`/`NOTE`), direction, kind (`MESSAGE` envoyé par la plateforme / `NOTE` / `CALL` / `SPECIAL_REQUEST` saisis par le personnel), subject, body, template_code, sent_at, user_id |
| CRM | `consents` | guest_id, purpose (`MARKETING`/`PROFILING`), granted, at, source — **immuable** (trigger : ni UPDATE ni DELETE ; seule la fusion de doublons peut ré-affecter `guest_id`) ; l'état courant d'une finalité est sa dernière ligne |
| Fidélité | `loyalty_programs` | tenant_id, points_per_unit + unit_amount (ex. 1 pt / 1 000 XOF), point_value (XOF), expiry_months, rules (JSONB validé Zod : multiplicateurs par département, par type de ligne, par défaut ; politique de palier), auto_enroll, is_active — **un seul programme actif par tenant** |
| Fidélité | `loyalty_tiers` | program_id, code, name, min_points, discount_percent, perks (JSONB : liste de libellés), sort, vip |
| Fidélité | `loyalty_accounts` | guest_id, tier_id, balance (≥ 0), lifetime_points (≥ 0) — maintenus par le service dans la transaction qui écrit le registre, compte verrouillé `FOR UPDATE` |
| Fidélité | `loyalty_transactions` | account_id, type (`EARN`/`REDEEM`/`EXPIRE`/`ADJUST`/`REVERSAL`), points signés (crédit > 0, débit < 0), source_type, source_id, expires_at, lot_id, reversal_of_id, meta (JSONB), note, created_by — **immuable** |
| RH | `departments` | property_id, code (`FRONT_DESK`/`HOUSEKEEPING`/`RESTAURANT`/`SPA`/`MAINTENANCE`/`ADMIN`…), name |
| RH | `employees` | tenant_id, user_id (nullable, **UNIQUE** : une fiche par compte), department_id, **matricule** (UNIQUE par tenant, badge de la tablette), email, position, hire_date, end_date, contract_type, phone, emergency_contact, skills[], pin_hash (**argon2**), pin_set_at, pin_failed_count, pin_locked_until (verrou après `hr.pin_max_attempts` échecs), **données sensibles** : id_number_enc (AES-256-GCM), salary_amount (entier, unité mineure) + salary_currency — lecture/écriture réservées à `hr.sensitive.read` ; désactivation logique (deleted_at) |
| RH | `shift_templates` | department_id, name, start_time, end_time (fin < début = nuit), break_minutes, color, is_active |
| RH | `staff_schedules` | employee_id, department_id, date (jour local de début), start_at, end_at, break_minutes, shift_template_id, status (`DRAFT`/`PUBLISHED`), published_at/by, note ; **UNIQUE (employee_id, date)**, CHECK end_at > start_at ; un planning publié alimente les disponibilités du spa (praticiens en mode `HR`) |
| RH | `time_entries` | employee_id, clock_in_at, clock_out_at, source (`WEB`/`KIOSK`/`MANUAL`), schedule_id, anomaly, work_date (jour local de l'établissement), late_minutes, early_leave_minutes, worked_minutes, overtime_minutes, note, corrected_at/by ; **un seul pointage ouvert par employé** (index unique partiel), **DELETE révoqué** (immuable : correction = `time_entry_corrections`) |
| RH | `leaves` | employee_id, type (code de `leave_types`), from_date, to_date, days (jours décomptés, hors jours exclus), status (`REQUESTED`/`APPROVED`/`REJECTED`/`CANCELLED`), reason, approved_by, decided_at, decision_note |
| RH | `leave_types` | tenant_id, code (UNIQUE par tenant), name_i18n, paid, annual_days (null = illimité), requires_approval, color, is_active, sort |
| RH | `leave_balances` | employee_id, type_code, year, allowance_days ; **UNIQUE (employee_id, type_code, year)** — le consommé est calculé depuis `leaves` (pas de compteur dérivé) |
| RH | `time_entry_corrections` | time_entry_id, before_clock_in_at/out_at, after_clock_in_at/out_at, reason (obligatoire), corrected_by — le pointage d'origine est conservé ; permission `hr.timeclock.edit` + audit |
| RH | `employee_documents` | employee_id, kind (contrat, pièce d'identité…), name, storage_key, mime_type, size_bytes, uploaded_by, deleted_at — accès `hr.sensitive.read`, URL signée courte |
| Tâches | `tasks` | property_id, title, description, department_id, assigned_to, due_at, priority (`URGENT`/`HIGH`/`NORMAL`/`LOW`), status (`TODO`/`IN_PROGRESS`/`DONE`/`CANCELLED`), proof_file_ids[], source_type, source_id, started_at, completed_at/by, created_by |
| Tâches | `task_comments` | task_id, author_id, body |
| Messagerie | `conversations`, `conversation_members`, `messages` | type (`DIRECT`/`DEPARTMENT`/`GROUP`) ; `unique_key` (`d:{uidBas}:{uidHaut}` ou `p:{department_id}`, unique par tenant, nul pour GROUP) ; `last_message_at` ; membre : `last_read_at` (accusés de lecture et non-lus dérivés), `auto` (membre synchronisé avec les RH, par opposition aux ajouts manuels) ; message : sender_id, body (≤ 4000, texte brut), `file_ids[]` (lignes de `files`, URL signée 5 min), `mention_ids[]`, `edited_at`, `deleted_at/by` (suppression logique par l'auteur, audit conservé ; DELETE révoqué sur `messages`) |
| Notifications | `notifications` | user_id, type, title, body, link, read_at ; `notification_preferences` (user_id, type, channels) |
| Restaurant | `outlets` | property_id, type (`RESTAURANT`/`BAR`/`ROOM_SERVICE`), name, opening_hours |
| Restaurant | `floor_plans`, `dining_tables` | outlet_id ; table : number, zone, capacity, pos_x, pos_y, shape, status |
| Restaurant | `menu_categories`, `menu_items` | outlet_id ; item : name_i18n, price, tax_id, dietary_tags[] (`VEGAN`/`VEGETARIAN`/`HALAL`/`GLUTEN_FREE`…), allergens[], photo_file_id, is_available, recipe_id |
| Restaurant | `daily_specials` | outlet_id, menu_item_id, from_date, to_date, special_price |
| Restaurant | `orders`, `order_items` | outlet_id, table_id, room_id, stay_id, folio_id, waiter_id, type (`DINE_IN`/`ROOM`/`TAKEAWAY`), status (`OPEN`/`SENT`/`SERVED`/`PAID`/`CHARGED_TO_ROOM`/`VOID`), totals ; item : qty, unit_price, modifiers, status, void_reason |
| Restaurant | `table_reservations` | outlet_id, reservation_id (nullable), guest_id, party_size, start_at, end_at, table_id, is_resident, status |
| Spa | `spa_services` | property_id, name_i18n, category, duration_min, buffer_min, price, tax_id, required_skill, room_type_required, recipe_id |
| Spa | `therapists` | employee_id, skills[], gender |
| Spa | `treatment_rooms` | property_id, name, capabilities[] |
| Spa | `appointments` | reservation_id (nullable), guest_id, spa_service_id, therapist_id, treatment_room_id, start_at, end_at, status, preferences (JSONB), folio_id — **EXCLUDE GiST** sur (therapist_id, tstzrange) et (treatment_room_id, tstzrange) |
| Spa | `treatment_records` | appointment_id, guest_id, therapist_notes, contraindications (accès restreint `spa.records`) |
| Forfaits | `packages`, `package_components` | name_i18n, price, valid_from/to ; composants : type (`ROOM_NIGHT`/`SPA`/`MEAL`/`ACTIVITY`), ref_id, qty, revenue_share |
| Activités | `activities`, `activity_slots`, `activity_bookings` | activity : name_i18n, price_per_person, capacity, guide_employee_id ; slot : start_at, end_at, capacity, booked ; réservation : slot_id, guest_id, participants, status, folio_id |
| Stocks | `warehouses` | property_id, department_id, name |
| Stocks | `inventory_items` | tenant_id, sku, name, unit, category, min_qty, reorder_qty, avg_cost, supplier_id, lead_time_days |
| Stocks | `stock_levels` | item_id, warehouse_id, qty |
| Stocks | `stock_movements` | item_id, warehouse_id, type (`IN`/`OUT`/`TRANSFER`/`LOSS`/`CONSUMPTION`/`ADJUST`), qty, unit_cost, source_type, source_id — **immuable** |
| Stocks | `recipes`, `recipe_lines` | (menu ou soin) → item_id, qty |
| Stocks | `suppliers`, `purchase_orders`, `purchase_order_lines`, `goods_receipts` | PO : status (`DRAFT`/`SENT`/`PARTIAL`/`RECEIVED`/`CANCELLED`) |
| Stocks | `reorder_suggestions` | item_id, warehouse_id, suggested_qty, reason, generated_at, status |
| Maintenance | `assets` | property_id, room_id (nullable), name, category, serial, install_date |
| Maintenance | `maintenance_requests` | property_id, room_id, asset_id, location (zone libre), source (`STAFF`/`GUEST`/`AUTO`/`PREVENTIVE`), title, description, priority (`URGENT`/`HIGH`/`NORMAL`/`LOW`), status (`OPEN`/`ASSIGNED`/`IN_PROGRESS`/`ON_HOLD`/`RESOLVED`/`CLOSED`/`CANCELLED`), photos[] (ids `files`), blocks_room, due_at (délai par priorité, setting `maintenance.sla_hours`), preventive_plan_id + preventive_due_date — **UNIQUE (preventive_plan_id, preventive_due_date)** : une demande par plan et par échéance |
| Maintenance | `work_orders` | request_id, assigned_to, status (`OPEN`/`IN_PROGRESS`/`DONE`/`CANCELLED`), started_at, completed_at, due_at, labor_minutes, parts (JSONB `[{label, quantity, unitCost, stockItemId?}]`), parts_cost (BIGINT, XOF entier, `CHECK >= 0`), resolution — la sortie de stock est un point d'accroche (`setPartsConsumer`, lot stock) |
| Maintenance | `preventive_plans` | asset_id / room_id, title, frequency_type (`DAYS`/`WEEKS`/`MONTHS`/`OCCUPIED_NIGHTS`), frequency_value, priority, last_generated_at, next_due_at (jour d'échéance, minuit UTC ; null pour `OCCUPIED_NIGHTS`) |
| Maintenance | `room_status_history` | room_id, from_status, to_status, at, user_id, reason — une ligne par transition housekeeping, check-out ou hors service / remise en service |

Ajouts aux tables existantes :
- `folio_payments.method` accepte aussi `LOYALTY_POINTS`.
- `folio_lines.type` accepte aussi `SPA`, `ACTIVITY`, `PACKAGE`, `MINIBAR`, `PENALTY`.
- `folio_lines.department_code` sert aux rapports de chiffre d'affaires par département.

## 3 ter. Extensibilité et compléments (doc 08)
| Domaine | Table | Colonnes principales |
|---|---|---|
| Commercial | `addons`, `addon_prices`, `tenant_addons` | code, feature_keys[], quota_deltas (JSONB) ; prix par cycle ; tenant, starts_at, ends_at, status |
| Commercial | `coupons`, `coupon_redemptions` | code, type (`PERCENT`/`AMOUNT`/`FREE_MONTHS`), value, duration, max_redemptions, eligible_plans, expires_at |
| Commercial | `feature_rollouts` | feature_key, percentage, tenant_ids[], status |
| Légal | `legal_documents`, `legal_acceptances` | type (`TOS`/`DPA`/`PRIVACY`), version, content, published_at ; tenant/user, version, accepted_at, ip |
| Paramétrage | `settings` | scope (`PLATFORM`/`TENANT`/`PROPERTY`/`USER`), scope_id, key, value (JSONB) |
| Paramétrage | `custom_field_definitions` | tenant_id, entity, key, label_i18n, type, options, required, sort ; colonne `custom_fields JSONB` sur les entités clés |
| Paramétrage | `lookup_values` | tenant_id, list_key (`SOURCE`/`SEGMENT`/`CANCEL_REASON`/`TASK_TYPE`…), code, label_i18n, active |
| Fiscalité | `tax_rules` | country, code, kind, base, rate, inclusive, exemptions (JSONB), effective_from/to |
| Fiscalité | `fiscal_documents` | invoice_id, provider, status (`PENDING`/`SUBMITTED`/`ACCEPTED`/`REJECTED`/`ERROR`/`SKIPPED` = pas de fiscalisation applicable, sans numéro fiscal), fiscal_number, qr_code, payload, error |
| Devises | `exchange_rates` | tenant_id, base, quote, rate (numeric(18,8)), valid_on ; `folio_payments` reçoit en plus `tendered_currency`, `tendered_amount`, `rate` |
| Import | `import_jobs`, `import_rows` | entity, file_id, mapping (JSONB), status, totals ; ligne : payload, errors, created_entity_id |
| Comptabilité | `ledger_accounts`, `account_mappings`, `accounting_exports`, `period_closings` | plan SYSCOHADA ; mapping (département, mode de paiement, taxe) → compte ; période, fichier ; période verrouillée |
| Opérations | `minibar_templates`, `minibar_counts` | — |
| Opérations | `lost_found_items` | property_id, room_id, guest_id (propriétaire / restitution), description, found_at, location, storage_location, status (`FOUND`/`CLAIMED`/`RETURNED`/`DISPOSED`), returned_at, returned_to, disposal_due_at (délai `lost_found.disposal_days`), disposal_kind (`DESTROYED`/`DONATED`), disposed_at, photo_file_ids[] |
| Opérations | `lost_found_events` | item_id, action (`DECLARED`/`UPDATED`/`CLAIMED`/`RETURNED`/`DESTROYED`/`DONATED`), note, user_id, at — **journal append-only** (trigger `hm_reject_mutation`) |
| Intégrations | `api_keys`, `webhook_subscriptions`, `webhook_deliveries` | scopes, hash, last_used_at ; url, events[], secret_enc ; status, attempts, response_code |
| Analytique | `daily_stats_property`, `daily_stats_department` | business_date, occupied, available, revenue_room, revenue_total, revenue_by_dept (JSONB), adr, revpar, vat_total (TVA), tourist_tax_total (taxe de séjour), taxes (JSONB par code), payments_by_method (JSONB, encaissements de la date d'exploitation), payments_total, arrivals, departures, in_house, no_shows, covers, appointments — source des KPI de l'audit de nuit |

**CRM (L9, migration `20261128000100_l9_crm`).** Colonnes additives sur `guests` (`vip`, `blacklist_reason`/`blacklisted_at`/`blacklisted_by`, `merged_into_id`/`merged_at`, `anonymized_at`), `companies` (`conditions`, `payment_terms_days`) et `communications` (`kind`). Règles portées par la base : motif obligatoire pour une liste noire (`guests_blacklist_reason_check`), cohérence d'une fusion (`guests_merge_check` : `merged_into_id` ≠ id, `deleted_at` et `merged_at` posés), historique des consentements append-only (trigger `hm_consent_guard`, `DELETE` retiré à `hm_app`), fonction `hm_norm_phone()` (clé de téléphone normalisée +228 pour la détection de doublons). La fusion pose `hm.guest_merge = 'on'` pour la durée de sa transaction : c'est le seul cas où `consents.guest_id` et `police_records.guest_id` peuvent être ré-affectés (le snapshot légal de la fiche de police n'est jamais modifié). Toutes les FK vers `guests` sont traitées par la fusion (réservations, occupants, fiches de police, communications, consentements, préférences, compte portail, comptes fidélité, liste d'attente, demandes, restaurant, spa, activités, objets trouvés) : un test compare la liste au catalogue PostgreSQL. Paramètre `settings` `crm.retention_months` (durée de conservation, défaut 36 mois après la dernière activité).

**Fidélité (L9b, migration `20261129000100_l9b_loyalty`).** Colonnes additives `loyalty_programs.auto_enroll`, `loyalty_tiers.vip`, `loyalty_transactions.lot_id` (lot visé par un débit ciblé) et `.meta` (détail du calcul). Règles portées par la base : un seul programme actif par tenant (index unique partiel), valeurs positives du programme, remise 0–100 %, signe des points par type (`EARN` > 0, `REDEEM`/`EXPIRE` < 0), une expiration nomme son lot, une contre-passation nomme ce qu'elle annule, un `ADJUST` a un motif ; une seule acquisition par facture et une seule utilisation par paiement (`loyalty_transactions_source_key`), un lot n'expire qu'une fois, un avoir ne contre-passe qu'une fois une acquisition ; le trigger `hm_loyalty_tx_guard` vérifie que lot et contre-passation appartiennent au même compte (et qu'une contre-passation exacte est l'opposé de sa ligne). Le registre reste append-only (trigger `loyalty_transactions_append_only`, `hm_app` limité à SELECT/INSERT).
- **Gain** : à l'émission de chaque facture d'un folio client (intermédiaire ou finale ; ni avoir ni facture de compte société), dans la transaction d'émission. Base = Σ montant HT des lignes de la facture × multiplicateur (département, sinon type de ligne, sinon défaut ; une remise ou une contre-passation suit la ligne d'origine ; taxes exclues), réduite de la part du folio payée en points ; points = ⌊ base × points_per_unit / unit_amount ⌋. Bénéficiaire : le client de la facture (suivi des fusions, aucun après anonymisation), inscrit automatiquement si `auto_enroll`. `expires_at` = émission + `expiry_months`.
- **Avoir** : contre-passation (`REVERSAL`, `lot_id` = l'acquisition) proportionnelle à la part créditée, cumulée sur les avoirs de la facture (arrondi au point le plus proche), le reste à l'avoir total. Le solde ne devient jamais négatif : les points déjà utilisés ne sont pas repris (écart tracé dans `meta.shortfall` et l'audit).
- **Paiement** : `folio_payments.method = LOYALTY_POINTS` ⇒ `REDEEM` (source `folio_payment`) de `points`, montant = points × `point_value`, plafonné au solde du folio ; refus si programme inactif, client non membre ou solde insuffisant (après expiration des lots échus). L'annulation du paiement écrit un `REVERSAL` du `REDEEM` (nouveau lot à expiration fraîche).
- **Expiration** : lots FIFO (rejeu du registre : chaque crédit ouvre un lot ; un débit ciblé consomme d'abord son lot, les autres débits le lot qui expire le plus tôt, les lots sans expiration — fusion — en dernier). Job BullMQ quotidien `loyalty-expiry-dispatch` → `loyalty-expiry` par tenant (programme actif et feature `loyalty`) : un `EXPIRE` par lot échu, puis recalcul des paliers.
- **Paliers** : points qualifiants = acquisitions nettes de leurs contre-passations sur 12 mois glissants (`rules.tierPolicy`, ou `LIFETIME`) ; montée immédiate à l'acquisition, descente au recalcul quotidien si `downgrade`. Un palier `vip` pose `guests.vip`, le quitter pour un palier non VIP l'enlève.
- **Rapport** (`GET /loyalty/report`) : points en circulation et passif (points × valeur actuelle du point), mouvements par type et par période (fuseau du tenant), montant encaissé en points.

**Restaurant (L11, migration `20261201000000_l11_restaurant`).** Colonnes additives : `outlets.kitchen_config` (postes cuisine `{ code, name, printer? }`, écran, imprimante) et `outlets.reservation_config` (durée du créneau, couverts par créneau, priorité résidents `NONE`/`ADVANCE_WINDOW`/`QUOTA`) ; `menu_items.station`, `.modifier_groups` (JSONB `[{ code, name, required, multiple, options[{ code, name, price_delta }] }]`, prix des options déjà inclus dans `order_items.unit_price`) et `.sort` ; `orders.guest_id`, `.parent_order_id` (addition séparée), `.discount_total`, `.business_date` (jour comptable posé au règlement), `.bill_requested_at`, `.closed_by`, `.void_reason`/`.voided_at`/`.voided_by` ; `order_items.tax_id`, `.department_code`, `.station`, `.note`, `.discount_amount`/`.discount_reason`, `.is_complimentary`/`.comp_reason`, `.allergy_alerts` (JSONB `[{ allergen, allergy }]`, alerte EX-44 acquittée), `.preparing_at`/`.ready_at`/`.served_at`, `.voided_at`/`.voided_by` ; `table_reservations.stay_id` (lien au séjour du résident) et `.phone`. `order_item_status` gagne `PREPARING` et `READY` (flux cuisine `SENT` → `PREPARING` → `READY` → `SERVED`, sans retour).

- **`order_adjustments`** (nouvelle table, RLS + `GRANT SELECT, INSERT`, **append-only** par `hm_reject_mutation`) : `order_id`, `order_item_id` (nullable = toute la commande), `kind` (`DISCOUNT`/`COMP`/`VOID_ITEM`/`VOID_ORDER`), `amount` (TTC, entier, ≥ 0), `percent`, `reason` (≥ 3 caractères, CHECK), `business_date`, `created_by`. Source du rapport remises / offerts / annulations (OP-54).
- **Commande close immuable** : le trigger `hm_order_guard` refuse toute modification d'une commande `PAID`/`CHARGED_TO_ROOM`/`VOID` (seul `guest_id` peut changer, pour la fusion de clients) ; une commande payée ou reportée ne peut passer qu'en `VOID`, avec motif (`orders_void_reason_check`). `hm_order_item_guard` refuse tout INSERT/UPDATE/DELETE sur les lignes d'une commande close. La correction passe par l'annulation tracée : contre-passation des paiements (`reversePayment`) et des lignes de folio (`reversal_of_id`), jamais de suppression.
- **Règlement** : report sur chambre = lignes de folio `type POS`, `department_code` du plat, `source_type = 'pos_order'`, `pos_order_id` renseigné, sur le folio du séjour en cours (séjour non clôturé, chambre `CHECKED_IN`) ; idempotent par commande. Paiement immédiat = folio autonome `kind OTHER` (session de caisse, tous les modes dont `LOYALTY_POINTS`, numéro de reçu) ; les points de fidélité ne sont acquis que si une facture est émise (`invoice: true`). Les lignes POS alimentent d'office l'audit de nuit (revenu par département, paiements par mode) puisqu'elles passent par `folio_lines` / `folio_payments`.
- **Montants** : prix de carte entiers (XOF), TVA via `taxes` (`inclusive` ou non) ; remise répartie par plus fort reste sur les lignes, jamais de flottant.
- **Temps réel** : événements `restaurant.order_updated`, `.kitchen_ticket`, `.item_status`, `.floor_changed`, `.table_reservation_changed`, diffusés aux salles `t:{tid}:dept:RESTAURANT` et au département du point de vente ; un utilisateur rejoint `RESTAURANT` avec `restaurant.orders.read` (salles rejointes côté serveur uniquement).
- **Permissions** : `restaurant.outlets.manage`, `restaurant.discounts.apply`, `restaurant.comps.apply`, `restaurant.reports.read` (les deux premières sensibles, hors `orders.*`) ; annulation d'une ligne envoyée ou d'une commande = `pos.void`, encaissement = `pos.pay`, report sur chambre = `folio.charge_room`.
- **Hooks** : `setMenuAvailabilityProvider` (stock, L12 : un plat dont la recette n'est plus couverte devient indisponible) ; aucun mouvement de stock n'est créé par le lot L11.
- **Seeds** : Hôtel 2 Février (3 points de vente, 10 tables, carte togolaise complète avec allergènes, plat du jour) et Jess Hôtel (restaurant complété sans doublon) ; aucun restaurant pour Kpalimé, la fonctionnalité `restaurant` n'étant pas dans le plan Standard.

**Stocks et minibar (L12, migration `20261202000000_l12_inventory`).** Migration additive, RLS sur toutes les tables, aucune dérive du schéma Prisma. Module `server/src/modules/inventory`, API `/api/v1/t/inventory/*` (feature `inventory`, permissions `inventory.read`/`manage`/`consume`/`adjust`/`purchase_orders.manage`).
- **Colonnes additives** : `inventory_items` (`purchase_unit`/`purchase_factor`, `consumption_unit`/`consumption_factor`, `safety_qty`, `sale_price`) ; `stock_levels` (`min_qty`/`reorder_qty` propres au magasin, sinon seuils de l'article) ; `warehouses` (`kind` `STORE`/`KITCHEN`/`BAR`/`HOUSEKEEPING`/`MAINTENANCE`/`MINIBAR`/`OTHER`, `outlet_id`) ; `stock_movements` (`reversal_of_id`, `balance_after`, `total_cost`) ; `suppliers.lead_time_days` ; `purchase_orders` (`sent_at`, `closed_at`, `cancelled_at`, `cancel_reason`, `pdf_file_id`, statut `CLOSED`) ; `purchase_order_lines` (`purchase_factor`, `unit`) ; `goods_receipts.reference` ; `reorder_suggestions` (`supplier_id`, `current_qty`, `avg_daily`, `lead_days`, `safety_qty`, `on_order_qty`, `run_date`) ; `stock_count_lines.unit_cost` ; `minibar_counts` (`warehouse_id`, `currency`, `total_amount`, `posted_at`).
- **Mouvements immuables** : `hm_app` limité à SELECT/INSERT sur `stock_movements`, trigger append-only, `hm_stock_movement_guard` (contre-passation : même article, même magasin, quantité opposée), `reversal_of_id` unique (une contre-passation par mouvement), index unique partiel `stock_movements_source_key` (idempotence par `source_type` + `source_id` + article + magasin). Une correction = un mouvement inverse (`POST /movements/:id/reverse`), jamais de modification.
- **Quantités et coûts** : quantités `NUMERIC(14,3)` calculées en milli-unités entières (BigInt, arrondi au plus proche, demi vers l'infini), coût moyen pondéré (CMP) par article en XOF entier, partagé entre magasins ; un transfert conserve le CMP. Stock négatif refusé (`INSUFFICIENT_STOCK`, 409) sauf `inventory.allow_negative_stock`. Verrou `SELECT … FOR UPDATE` sur les niveaux, pris dans l'ordre des identifiants (pas d'interblocage entre sorties concurrentes).
- **Consommation liée aux services** : restaurant (sortie des ingrédients de la recette à l'envoi en cuisine, contre-passation à l'annulation de la ligne ; `setMenuAvailabilityProvider` rend indisponible un plat dont un ingrédient manque, setting `inventory.menu_auto_unavailable`), maintenance (`setPartsConsumer` : pièces d'un bon de travail), housekeeping (consommables saisis depuis la vue mobile, `inventory.consume`), minibar (ci-dessous).
- **Achats** : numéros `BC-{AAAA}-{seq:5}` sans trou, attribués à la création (une commande annulée garde son numéro) ; flux `DRAFT` → `SENT` → `PARTIAL`/`RECEIVED` → `CLOSED`, ou `CANCELLED` (motif obligatoire) ; réception partielle = `goods_receipts` + mouvements `IN` au coût de la ligne (recalcul du CMP) ; PDF du bon de commande (gabarit `purchase_order`, charte du tenant).
- **Réapprovisionnement** : suggestion = consommation moyenne journalière (fenêtre `inventory.reorder_window_days`) × délai (`lead_time_days` de l'article, du fournisseur, sinon `inventory.default_lead_time_days`) + stock de sécurité − disponible − en commande, arrondie au conditionnement d'achat ; une suggestion ouverte par (article, magasin). Job BullMQ quotidien `reorder-suggestions` (répartiteur plateforme → un job par tenant avec la feature `inventory`) ; `POST /suggestions/purchase-order` crée des brouillons groupés par fournisseur.
- **Alertes** : passage sous le seuil ⇒ notification (gabarit `low_stock_alert`, e-mail si `inventory.low_stock_email`) et événement temps réel `inventory.low_stock` vers la salle `INVENTORY` (`inventory.read`) et le département concerné ; `GET /alerts` liste les articles sous seuil.
- **Inventaires physiques (OP-76)** : `stock_counts` + `stock_count_lines` (quantité attendue figée au démarrage, coût CMP) ; un seul inventaire ouvert par magasin ; la validation écrit un `ADJUST` par écart (motif tracé), les mouvements du magasin étant refusés (`COUNT_OPEN`) tant que l'inventaire est ouvert.
- **Minibar (EX-32)** : `minibar_templates` (composition par type de chambre, prix de vente et taxe), `minibar_counts` (une ligne par comptage). Le comptage mobile saisit le restant ; la consommation est facturée sur le folio du séjour en cours (ligne `MINIBAR`, `source_type = 'minibar_count'`, idempotente) et sort du stock du magasin `MINIBAR` ; chambre non occupée = sortie de stock seule ; le réassort attendu est renvoyé à l'agent.
- **Rapports** : valeur par magasin, mouvements par type/article, consommation par département, pertes, coût matière du restaurant (coût recette × portions / ventes TTC).
- **Seeds** : uniquement pour les tenants dont le plan inclut `inventory` (catalogue d'articles, magasins, recettes liées à la carte, fournisseurs, minibar) ; aucun stock pour Kpalimé (plan Standard).

**Spa, forfaits et activités (L13, migration `20261203000000_l13_spa_activities`).** Migration additive, RLS (`tenant_isolation`, FORCE) sur les quatre nouvelles tables, aucune dérive du schéma Prisma. Modules `server/src/modules/spa` : API `/api/v1/t/spa/*` (feature `spa`, permissions `spa.appointments.read`/`manage`, `spa.services.manage`, `spa.records.read`/`write`, `spa.packages.manage`, `spa.reports.read`) et `/api/v1/t/activities/*` (feature `activities`, permissions `activities.read`/`manage`/`bookings.manage`/`reports.read`).
- **Nouvelles tables** : `therapist_hours` (horaires hebdomadaires : jour 0–6, minutes depuis minuit local, fin exclue ; point d'accroche des plannings RH L10), `spa_unavailabilities` (`ABSENCE` d'un praticien, `MAINTENANCE` d'une cabine, `CLOSURE` du spa), `package_bookings` (vente d'un forfait : réservation, folio, prix, ventilation figée), `package_entitlements` (droits issus d'un forfait : type, référence, quantité, consommé ≤ quantité, montant ventilé).
- **Colonnes additives** : `spa_services` (`description_i18n`, `prep_min`, `preferred_therapist_gender`, `allergens[]`, `contraindications[]`, `department_code`, `sort`) ; `therapists` (`property_id`, `color`) ; `treatment_rooms.sort` ; `appointments` (`stay_id`, `package_entitlement_id`, `prep_min`/`buffer_min` figés, `block_start_at`/`block_end_at`, `allergy_alerts`, `settlement` `ROOM`/`PAID`/`PACKAGE`/`NONE`, `settled_at`, `business_date`, horodatages de cycle de vie, `fee_amount`, `reminder_sent_at`, `reversed_at`/`reversed_by`/`reversal_reason`) ; `treatment_records.therapist_id` ; `packages` (`room_type_id`, `rate_plan_id`, `code`) ; `package_components.label` ; `activities` (`tax_id`, `category`, `meeting_point`, `min_age`) ; `activity_slots` (`guide_employee_id`, `notes`) ; `activity_bookings` (`stay_id`, `package_entitlement_id`, `unit_price`, `participant_names`, règlement, annulation) ; `warehouses.kind` accepte `SPA`.
- **Moteur de créneaux** : un créneau exige praticien qualifié (`required_skill`) ET cabine compatible (`room_type_required`) libres sur la plage bloquée `[début − préparation, fin + nettoyage)`, entièrement incluse dans les horaires du praticien, hors absences, maintenances et fermetures ; propositions triées par heure, puis préférence de genre (souple, ou stricte), puis charge du praticien. Les heures sont lues dans le fuseau de l'établissement (`properties.timezone`, changement d'heure géré), jamais codées en dur.
- **Concurrence** : le trigger `hm_appointment_block` calcule `block_start_at`/`block_end_at` ; les contraintes `EXCLUDE USING gist` `appointments_therapist_no_overlap` et `appointments_treatment_room_no_overlap` portent sur `tstzrange(block_start_at, block_end_at, '[)')` (rendez-vous annulés et no-show exclus). Deux réservations simultanées : une seule passe, l'autre reçoit 409 `SLOT_TAKEN` (ressource `THERAPIST` ou `ROOM`). Activités : compteur `activity_slots.booked` modifié uniquement sous `SELECT … FOR UPDATE` (CHECK `booked <= capacity`), 409 `SLOT_FULL`.
- **Immutabilité** : `hm_appointment_guard` interdit toute modification d'un rendez-vous terminé (`COMPLETED`/`CANCELLED`/`NO_SHOW`) hors champs de règlement, puis d'un rendez-vous réglé hors champs de contre-passation (une seule fois) ; suppression interdite. Une correction = contre-passation des lignes de folio et des paiements (`folio.reverse`, motif obligatoire, audit), le rendez-vous étant marqué `reversed_at`.
- **Règlement** : imputation chambre (`folio.charge_room`, séjour en cours) ou paiement immédiat (`pos.pay`, folio de passage, tous modes dont points fidélité, facture optionnelle), idempotents : index unique partiel `folio_lines_l13_source_key` sur (`source_type`, `source_id`) hors contre-passations pour `spa_appointment`, `spa_fee`, `activity_booking`, `activity_fee`, `package_component`. Annulation tardive (`spa.free_cancellation_hours`, `spa.late_cancellation_fee_percent`) et no-show (`spa.no_show_fee_percent`) : frais entiers enregistrés sur le rendez-vous et réglés comme un soin ; dispense réservée à `spa.services.manage`.
- **Alertes (EX-44)** : allergies du client (préférence `allergies`) croisées avec `spa_services.allergens`, contre-indications du soin, contre-indications déjà notées au dossier (détail masqué sans `spa.records.read`), liste noire ; la réservation exige `acknowledgeAlerts` et fige les alertes sur le rendez-vous.
- **Dossier de soins (OP-64)** : lecture réservée à `spa.records.read`, chaque lecture auditée (`spa.records.read`) ; écriture `spa.records.write` pendant ou après le soin ; le contenu n'est jamais recopié dans l'audit.
- **Forfaits (OP-63), modèle simple** : un forfait = un type de chambre + un plan tarifaire + des composants dont les parts (`revenue_share`, somme = 1, exactement un composant `ROOM_NIGHT`) ventilent le prix global (plus forts restes, montants entiers). La vente crée la réservation (prix des nuits = part hébergement répartie par nuit, postée par l'audit de nuit), le `package_booking`, un droit par composant, et poste immédiatement sur le folio de la chambre une ligne `PACKAGE` par composant hors hébergement (département `SPA`/`RESTAURANT`/`ACTIVITY`, taxes du département). Un soin ou une activité réservé sur un droit est à prix 0 (règlement `PACKAGE`) ; l'annulation du rendez-vous rend le droit ; l'annulation du forfait annule les rendez-vous planifiés, contre-passe les lignes `PACKAGE` et annule la réservation (refusée si un soin a été réalisé).
- **Rappels** : job BullMQ `spa-reminders` (répartiteur toutes les 15 min, un job par tenant avec la feature `spa`), gabarit `spa_appointment_reminder` (e-mail/SMS, `spa.reminder_hours`, `spa.reminder_channels`), `reminder_sent_at` posé avant l'envoi (jamais deux rappels).
- **Stock** : à la fin d'un soin dont le service a une recette, sortie `CONSUMPTION` du magasin `SPA` de l'établissement (`source_type = 'spa_appointment'`, idempotente), si la feature `inventory` est active.
- **Temps réel** : `spa.appointment_changed`, `spa.planning_changed` vers la salle `SPA` (`spa.appointments.read`) ; `activities.slot_changed` vers `ACTIVITIES` (`activities.read`).
- **Rapports** : CA spa réglé par praticien, soin et jour (frais inclus, contre-passations exclues) ; occupation praticiens (minutes réservées / minutes travaillées) et cabines (minutes réservées / amplitude d'ouverture du jour) ; activités : participants et CA par activité.
- **Seeds** : pour les tenants dont le plan inclut `spa` / `activities` (Hôtel 2 Février, Jess Hôtel) : massage au beurre de karité, hammam au savon noir, soin visage, 3 praticiens avec horaires, cabines, 4 rendez-vous, forfait « Escapade bien-être » (2 nuits + 1 massage), randonnée à la cascade de Womé, marché d'Akodésséwa, pirogue sur le lac Togo avec créneaux ; rien pour Kpalimé (plan Standard).

## 4. Index et contraintes notables
- `UNIQUE (tenant_id, property_id, number)` sur les chambres (`WHERE deleted_at IS NULL`), réservations, factures et folios.
- `UNIQUE (unit_id, night)` sur `unit_nights` (anti-surbooking).
- Contraintes d'exclusion GiST (`btree_gist`) sur `appointments` (praticien, cabine) et `table_reservations` (table).
- Hors service d'une chambre : `room_blocks` (période `[from, to)`, lien `maintenance_request_id`) ; l'inventaire (`availability/inventory.ts`) retire l'unité sur ces nuits. Le refus d'une mise hors service avec réservation affectée se fait sous le verrou consultatif d'inventaire.
- Index `(tenant_id, guest_id)` sur toutes les tables d'historique client ; `(tenant_id, status, priority)` sur `maintenance_requests` ; `(item_id, warehouse_id)` sur `stock_levels`.
- Les tables de correspondance avec le prompt : `users`, `clients` → `guests` (+ `guest_accounts`), `rooms`, `reservations`, `services` → `spa_services` / `activities` / `products`, `appointments`, `orders`, `inventory_items`, `maintenance_requests`, `invoices`, `staff_schedules` : toutes présentes.
- Index `(tenant_id, property_id, arrival)` et `(tenant_id, property_id, departure)` sur `reservation_rooms`.
- Chiffrement applicatif (AES-256-GCM, clé par tenant dérivée d'une KMS) de `id_doc_number_enc` et `totp_secret_enc`.

## Lot L10 — Staff & RH (OP-40 à OP-43, OP-45)

Migration `20261204000000_l10_staff_hr` (additive, RLS + FORCE RLS + droits `hm_app` sur chaque nouvelle table) :

- **Fuseau** : `work_date` et les retards/heures supplémentaires se calculent dans le fuseau de l'établissement (`properties.timezone`), jamais en UTC ni en constante.
- **Réglages** (`settings`, portée propriété) : `hr.min_rest_hours` (11), `hr.max_weekly_hours` (48), `hr.late_grace_minutes` (5), `hr.overtime_min_minutes` (15), `hr.standard_day_minutes` (480), `hr.shift_match_window_minutes` (180), `hr.open_entry_max_hours` (16), `hr.pin_max_attempts` (5), `hr.pin_lock_minutes` (15), `hr.pin_length` (4), `hr.leave_excluded_weekdays` ([0]).
- **Spa** : `therapists.hours_source` (`MANUAL` par défaut, `HR` = horaires dérivés des shifts publiés) ; les congés approuvés ferment l'agenda des praticiens dans les deux modes.
- **Fonctionnalités** : `hr.shifts` (modèles, planning, congés) et `hr.timeclock` (pointage, feuilles de temps) ; la fiche employé et les tâches sont disponibles sur tous les plans.
- **Permissions ajoutées** : `hr.schedules.manage`, `hr.timeclock.read`, `hr.timeclock.edit`, `hr.leaves.manage`, `hr.sensitive.read` (sensible, jamais couverte par `*`), `hr.self`, `hr.timeclock.kiosk`.

## Lot L15 — Portail client (PC-01 à PC-07)

Migration `20261205000000_l15_portal` (additive, RLS + FORCE RLS + droits `hm_app`) :

- **`booking_requests`** : demande de séjour **sans engagement** du plan Standard (sans la fonctionnalité `portal.booking`) : dates, occupation, coordonnées, message, statut (`PENDING` → `CONVERTED` en réservation / `DECLINED`), `guest_id` renseigné si le visiteur est connecté. Aucune chambre, aucun prix, aucun stock réservé. Anonymisée avec la fiche client (nom, e-mail, téléphone, message).
- **`contact_messages`** (FIX-9) : messages du formulaire de contact public de la vitrine (tous plans) : établissement, `guest_id` renseigné si le visiteur est connecté, nom, e-mail, téléphone facultatif, objet (≤ 150), message (≤ 2000), langue, statut (`NEW` → `HANDLED`, avec `handled_by` / `handled_at`). Lus et marqués traités par la réception (bureau du portail, permissions `portal.read` / `portal.manage`, traitement audité et idempotent). RLS tenant forcée ; exportés et anonymisés avec la fiche client (rattachement ou même e-mail).
- **`guest_data_requests`** : demande d'effacement (droit à l'oubli, PC-06) : `PENDING` → `DONE` / `REJECTED`, note du client et note de décision. Une seule demande `PENDING` par client.
- **Acomptes déclarés** : `deposit_declarations` porte le moyen (Mixx / Moov Money / virement), la référence, la pièce jointe et le statut `SUBMITTED` / `APPROVED` / `REJECTED`. La validation crée le paiement du folio (même moyen, même référence) et passe la réservation `PENDING` en `CONFIRMED`. Le montant attendu = pourcentage du réglage × total calculé par le serveur.
- **Réglages** (`settings`, clés `portal.*`, portée tenant) : `portal.deposit_percent`, `portal.deposit_required`, `portal.deposit_methods`, `portal.deposit_instructions` (par moyen), `portal.hold_hours`, `portal.site_intro`, `portal.deletion_mode` (`manual` par défaut : le personnel valide sous `guests.anonymize` ; `auto` : anonymisation immédiate, refusée tant qu'une réservation active existe).
- **Lien magique** : jeton à usage unique (15 min) stocké dans Redis sous `hm:gmagic:{tenant}:{hash}` (jamais en base), consommé par `GETDEL`.
- **Fusion / anonymisation** : `booking_requests.guest_id`, `guest_data_requests.guest_id` et `contact_messages.guest_id` sont repointés par la fusion de fiches ; l'anonymisation purge leurs données personnelles. Les consentements restent en ajout seul (nouvelle ligne à chaque choix).
- **Temps réel** : cible outbox `guest` (room `guestAccountId`, rejointe côté serveur) ; évènement `portal.guest_request.updated`.

## Lot L16 — Tableaux de bord & rapports (OP-100 à OP-104)

Migration `20261206000000_l16_analytics` (additive, RLS + FORCE RLS + droits `hm_app`). Aucun agrégat nouveau : les jours clos viennent de `daily_stats_property` / `daily_stats_department` alimentés par l'audit de nuit (immuables une fois la journée close) ; seule la journée d'exploitation ouverte est **estimée** et marquée comme telle.

- **`report_schedules`** : envoi planifié d'un rapport (`report_key`, `frequency` `DAILY|WEEKLY|MONTHLY`, `weekday` 1-7 ou `month_day` 1-28 selon la fréquence — contrainte CHECK —, `send_time` local « HH:MM », fuseau de l'établissement, `formats` `CSV|XLSX|PDF`, `locale`, `recipient_user_ids` = utilisateurs du tenant autorisés à lire ce rapport, `next_run_at` UTC maintenu par le dispatcher BullMQ).
- **`report_deliveries`** : historique des envois (`SENT|FAILED|SKIPPED`, période couverte, destinataires figés à l'envoi, pièces jointes dans `files`). `UNIQUE (schedule_id, run_key)` : un job rejoué n'envoie pas deux fois. Jamais supprimé : un plan déjà utilisé est seulement désactivé.
- **Index** (lecture) : `appointments (property_id, business_date)`, `maintenance_requests (property_id, created_at)`, plus les index des deux tables.
- **Jobs** (BullMQ, pas de `node-cron`) : un dispatcher répétable réclame les plans échus (`UPDATE … RETURNING`, recalcul de `next_run_at`) puis met en file un job d'envoi par plan, dans le contexte du tenant, idempotent.

### Définitions des indicateurs

| Indicateur | Définition |
|---|---|
| **TO** (occupation) | chambres vendues ÷ chambres disponibles. Une chambre hors service (blocage) n'est pas disponible. En points de base (6 667 = 66,67 %). |
| **ADR** | CA hébergement HT ÷ chambres vendues. |
| **RevPAR** | CA hébergement HT ÷ chambres disponibles (= TO × ADR). |
| Période | Les numérateurs et dénominateurs se somment ; on ne moyenne jamais des ratios journaliers. Arrondi à l'entier le plus proche, demi supérieur en valeur absolue. |
| Comparaisons | **N-1** = même période un an plus tôt (29 février → 28 février) ; **période précédente** = veille (jour) ou mois précédent (mois en cours, plafonné à sa longueur). L'année en cours n'a que N-1. Variation en points de base ; l'occupation se compare en points. |
| Jour estimé | Jour d'exploitation ouvert : chambres vendues = nuits `CONFIRMED` + `CHECKED_IN` ; CA = prix figés HT des nuits + écritures déjà passées des autres départements. Signalé « Estimé » dans l'interface. |

### Prévisions à 30 / 60 / 90 jours (OP-102)

Déterministes, sans aléa. **Sur réservations (OTB)** = nuits `CONFIRMED` + `CHECKED_IN` valorisées HT ; les réservations **en attente (`PENDING`) sont à part** et jamais comptées. **Projection** = OTB + **pick-up attendu selon l'avance** : l'écart entre le niveau N-1 (chambres vendues le même jour de semaine, 364 jours plus tôt, × tendance des 28 derniers jours bornée à [0,5 ; 1,5]) et l'OTB est comblé progressivement. La part comblée r(avance) est nulle à J0 (la projection égale ce qui est réservé ou en maison) et croît jusqu'à 1 pour les avances lointaines. r vient de la **vraie courbe de réservation N-1** quand `created_at` des réservations existe (méthode `pickup` : 1 − chambres déjà réservées N-1 à cette avance ÷ chambres finalement vendues N-1, par bloc de 7 jours) ; sinon d'une **courbe par défaut linéaire** r = min(1, avance ÷ N) (méthode `curve`), N = paramètre `analytics.forecast_full_pickup_days` (défaut 60 jours, réglable par établissement). Jamais en dessous de l'OTB, jamais au-dessus des chambres disponibles. CA projeté = CA OTB + chambres ajoutées × ADR du bloc. Chaque nuit porte sa base (`projection` seulement si des chambres ont réellement été ajoutées, sinon `bookings`) et sa méthode ; la mention « X % des nuits comportent une projection » reflète donc la part réellement projetée.

### Indicateurs par département et personnel (OP-101, OP-103)

Un bloc n'est calculé que si la fonctionnalité de son module est dans l'offre (restaurant, spa, activités, maintenance, housekeeping, stocks). Couverts = personnes servies ; ticket moyen = ventes réglées TTC ÷ commandes réglées ; occupation praticien / cabine = minutes réservées ÷ minutes d'ouverture ; remplissage = participants ÷ capacité des créneaux non annulés ; temps de résolution = `resolved_at − created_at` des demandes résolues sur la période ; valeur de stock = quantité × coût moyen pondéré, rupture = quantité ≤ 0. La performance individuelle (ponctualité, tâches, ventes par serveur) exige `analytics.staff`, absente du rôle Front Desk.

### Plans et droits

`analytics.read` (tableau de bord TO / ADR / RevPAR et rapports de base : tous les plans), `analytics.advanced` + fonctionnalité `analytics.advanced` (départements, prévisions : Medium et Premium), `analytics.staff` (personnel), `reports.export` (CSV / Excel / PDF ; permis en `SUSPENDED`, c'est une lecture), `reports.schedule` + fonctionnalité `reports.scheduled` (envois planifiés : Premium ; refusés en `SUSPENDED` par le garde d'abonnement). Une fonctionnalité absente du plan répond `402 FEATURE_NOT_IN_PLAN`.

### Graine de démonstration

`seeds/demo-analytics.ts` : ~25 mois de jours clos (audits de nuit + agrégats propriété et départements) pour Hôtel 2 Février et Jess Hôtel, jusqu'à la veille de la date d'exploitation. Déterministe (aucun aléa : le bruit dérive du numéro de jour) et relatif à `seedToday()` ; saisonnalité, croissance annuelle et chambres hors service. Hôtel 2 Février reçoit en plus un envoi hebdomadaire (lundi 07:00) et quatre envois passés. **Correctif FIX-7** : le même seed (`demo-analytics-model.ts`, `-book.ts`, `-activity.ts`) crée aussi un carnet futur réaliste (réservations avec `created_at` étalé selon une courbe de réservation, arrivées et départs du jour non nuls, occupation du jour cohérente avec les jours précédents, donc plus de chute de la courbe à 30 jours) et 30 jours glissants d'activité : commandes par serveur, soins par praticien, tâches de ménage et de maintenance, pointages. Déterministe et idempotent (`skipDuplicates`, commandes existantes ignorées au rejeu). La performance du personnel et les blocs départements étaient vides à cause du seed, non du calcul. Les dates ISO sont formatées par locale à l'écran (« 5 déc. 2026 », tableaux JJ/MM/AAAA) et dans le PDF ; CSV et Excel gardent l'ISO.

## Lot L22a — Comptabilité SYSCOHADA, exports et clôture mensuelle (EX-50, EX-52, EX-55)

Migration `20261207000100_l22_accounting` (additive ; RLS + FORCE RLS déjà actifs sur les quatre tables). Le moteur d'écritures est dans `@hm/database` (`accounting.*`) : le serveur et la graine produisent les mêmes écritures et les mêmes fichiers octet pour octet.

- **`ledger_accounts`** (+ `journal_code` = journal de trésorerie d'un compte de classe 5, `to_confirm`, `description`) : plan SYSCOHADA du tenant, initialisé par « Compléter le plan » (jamais de modification d'un compte existant). Code contrôlé (`CHECK` : un chiffre de classe puis 1 à 19 caractères).
- **`account_mappings`** (+ `auxiliary`, `updated_by` ; types `COMPANY`, `SUPPLIER` ajoutés) : niveau tenant (`property_id` NULL, index unique partiel `(tenant_id, kind, key)`) ou surcharge par établissement. Clés : code département → produit ; mode de paiement → trésorerie ; code taxe → compte de taxe ; société → 411 + auxiliaire ; fournisseur → 401 + auxiliaire ; `OTHER` : `GUEST_RECEIVABLE` (4111), `DEPOSITS` (419), `CASH_SHORTAGE` (658), `CASH_OVERAGE` (758), `CASH_TRANSFER` (585), `PURCHASES` (602). Un compte inactif ne résout plus sa correspondance.
- **`period_closings`** (append-only) : une ligne par révision `(property_id, period_start, revision)` unique ; `action` `CLOSE|REOPEN`, motif obligatoire (≥ 5 caractères en base, 10 dans l'API) pour `REOPEN`, `checks` (résultat des contrôles), `snapshot` (**paramètres figés** : reconnaissance du CA, journaux, code analytique, devise, correspondances résolues), totaux (débit = crédit, `CHECK`) et `entries_hash` (SHA-256 de la forme canonique des écritures). L'état d'un mois est sa dernière révision.
- **`accounting_exports`** (append-only) : période, `profile` `GENERIC|SAGE100|ODOO`, `format` `CSV|XLSX`, journaux, devise, nombres d'écritures et de lignes, totaux, `file_hash` (SHA-256 du fichier), `file_name`, `file_id` (S3, URL signée 5 min), `closing_id` (export d'un mois clôturé), auteur.
- **Immutabilité** : `REVOKE UPDATE, DELETE` à `hm_app` et trigger `hm_reject_mutation` (code `HM001` → 409) sur les deux tables ; une réouverture est une nouvelle ligne.
- **Verrou de période** : `hm_period_locked(property, day)` (dernière révision = `CLOSE`) et trigger `hm_period_lock_guard` `BEFORE INSERT` sur `folio_lines`, `folio_payments` (`business_date`) et `invoices` (`issue_date`) ; une ligne dont l'identifiant existe déjà passe (rejeu `ON CONFLICT DO NOTHING` des graines, jamais un nouveau document). Côté application, `assertPeriodOpen` répond 409 `PERIOD_CLOSED` avant toute écriture, paiement, facture ou avoir daté dans un mois clos.

### Règles d'écriture (moteur déterministe, montants entiers)

| Journal | Fait générateur | Écriture |
|---|---|---|
| **VT** ventes | Reconnaissance `AUDIT` (défaut, réglage `accounting.revenue_recognition`) : **main courante** par folio et date d'activité | D 4111 clients hébergés (folio société : 411 + auxiliaire) TTC / C produits HT par département (`H2F-ROOM`…) / C chaque taxe. Les lignes d'un avoir forment leur propre pièce, référencée par le numéro d'avoir. Les lignes de transfert vers compte débiteur ne sont jamais du CA. |
| VT | Reconnaissance `INVOICE` : facture ou avoir à sa date d'émission | Même schéma sur les lignes du document (`totals.lineIds`). |
| **CA / BQ / MX / MV…** (journal du compte de trésorerie) | Encaissement, remboursement (montant négatif) ou annulation | D trésorerie / C 4111 (ou 411 + auxiliaire). Un **acompte** (`is_deposit`) est crédité au **419**. |
| **OD** | Imputation des acomptes à la facture du folio | D 419 / C 4111 du cumul des acomptes jusqu'à la date de facture, moins ce qu'une facture précédente a déjà imputé. |
| OD | Transfert vers compte débiteur (`CITY_LEDGER`) | D 411 + auxiliaire de la société / C 4111 ; le règlement de la société passe ensuite en trésorerie contre 411. |
| OD | Paiement en points de fidélité | D 4198 (dette de points) / C 4111. |
| Caisse | Écart d'une session de caisse fermée (date locale de fermeture) | Manquant : D 658 / C 571 ; excédent : D 571 / C 758. |
| Caisse | Mouvement manuel (hors rendu de monnaie) | 571 contre 585 (virements de fonds). |
| **HA** achats | Réception de marchandises (date locale) | D 602 / C 401 + auxiliaire fournisseur, valorisée par les mouvements de stock (sinon quantité × coût). |

Numéro de pièce stable `{journal}{AA}{MM}-{n°5}` trié par journal, date, référence, type et identifiant de la source ; date = date d'activité ; libellé, référence de la source (folio, facture, reçu, bon de commande) et code analytique (établissement, ou établissement-département pour les produits). Toute écriture est équilibrée par construction ; une correspondance absente n'est jamais devinée : elle est listée et **bloque** l'export et la clôture (liste renvoyée en 409 `MISSING_MAPPINGS`).

### Exports (EX-50, fonctionnalité `accounting_export`, Medium et Premium)

CSV (`;`, UTF-8 avec BOM, en-tête `Journal;Date;N° pièce;Compte;Compte auxiliaire;Libellé;Débit;Crédit;Référence;Analytique`, fin de ligne CRLF, formules neutralisées) ou Excel (exceljs, feuilles « Écritures » et « Balance », horodatages du zip normalisés pour un fichier déterministe). Profils : **Générique** ; **Sage 100** (import paramétrable : `;`, Windows-1252, sans en-tête, dates JJMMAA, libellé ≤ 35, référence ≤ 17) **[À CONFIRMER]** ; **Odoo** (import `account.move` : `,`, UTF-8, en-tête technique, champs de pièce sur la première ligne seulement) **[À CONFIRMER]**. Un mois clôturé est exporté depuis ses paramètres figés : un ré-export donne **le même fichier (même empreinte)**, même après une modification des correspondances.

### Clôture mensuelle (EX-55, tous les plans)

Contrôles : mois terminé, chaque jour clôturé par l'audit de nuit (ou antérieur à `closed_through_date`), aucune session de caisse ouverte avant la fin du mois, mois précédent clos (dès qu'une première clôture existe), correspondances complètes, écritures équilibrées. Échec : 409 `CLOSING_CHECKS_FAILED` avec le détail. Réouverture : `accounting.reopen` (sensible, Admin et Propriétaire), motif ≥ 10 caractères, refusée si un mois postérieur est clos (`LATER_PERIOD_CLOSED`), auditée. EX-52 : `GET /accounting/tax-statement` rapproche le rapport des taxes et les soldes des comptes de taxes du mois.

### Hypothèses à faire valider par l'expert-comptable [À CONFIRMER]

- Comptes marqués « À CONFIRMER » dans le plan par défaut : 4111 clients hébergés, 4198 dette de points de fidélité, 4432 TVA facturée sur prestations, 447 taxe de séjour collectée, 5521 Mixx by Yas, 5522 Moov Money, 585 virements de fonds, 602 achats de marchandises, 603 variation de stocks, 658 / 758 écarts de caisse, 7062 restauration, 7065 minibar, 7068 autres prestations.
- Reconnaissance du CA à l'audit de nuit (main courante) par défaut plutôt qu'à la facturation ; transfert des acomptes 419 → 4111 à la facture.
- Les achats sont comptés hors TVA déductible (pas de 4452) et sans variation de stock (603) : les réceptions de marchandises ne portent pas la TVA fournisseur.
- Formats Sage 100 et Odoo : le logiciel du cabinet n'est pas encore choisi (doc 07 §11, doc 09 §10).

### Graine de démonstration

`seeds/demo-accounting.ts` (dernière section) : plan et correspondances complètes pour les trois hôtels ; pour Hôtel 2 Février et Jess Hôtel, un mois d'activité financière dans le mois précédant la date d'exploitation (séjours avec TVA et taxe de séjour, acomptes Mixx et carte, encaissements espèces, Moov, virement, transfert vers compte débiteur et règlement de la société, paiement en points, avoir et remboursement, trois sessions de caisse dont un manquant et un excédent, dépôt en banque), puis ce mois **clôturé** (instantané et empreinte calculés par le moteur du serveur) avec un export Générique CSV dans l'historique (fichier reconstruit et vérifié par son empreinte au téléchargement). Kpalimé (Standard) : plan seul ; la clôture est disponible, l'export affiche l'offre Medium. Déterministe, relatif à la date d'exploitation, idempotent (mois déjà clos = aucun ajout).

## Lot L21 — Import de données (EX-20)

Migration `20261208000100_l21_imports` (additive ; RLS + FORCE RLS sur les cinq tables). Types importables : clients, sociétés, types de chambre, chambres, tarifs, réservations futures, articles de stock. Toutes les écritures passent par les services métier existants (doublons L9, disponibilité, folio, mouvements de stock) ; l'import n'écrit jamais directement dans les tables métier.

- **`import_jobs`** (+ `property_id`, `file_name`, `file_hash` SHA-256, `source` (format, séparateur, encodage, en-têtes, échantillon), `options` (doublons, existants, taille de lot), `batch_size`, `cursor_row` (point de reprise), `row_count`, `error`) : machine à états `PENDING → VALIDATING → READY → RUNNING → COMPLETED` ; `CANCELLED` depuis `PENDING`/`READY` ou depuis un `RUNNING` arrêté sur erreur. Un job terminé (`COMPLETED`, `FAILED`, `CANCELLED`) est **gelé** par le trigger `hm_import_job_guard` (statut, totaux, mapping, options, fichier, suppression).
- **`import_rows`** (+ `mapped`, `warnings`, `result` `CREATED|UPDATED|SKIPPED`, `external_ref`) : une ligne par ligne du fichier, `payload` = cellules brutes. Statuts `PENDING|VALID|INVALID|IMPORTED|FAILED|SKIPPED`. Gelées avec le job (`hm_import_row_guard`), sauf l'effacement des valeurs par la purge de conservation (`set_config('hm.import_purge','on')`, uniquement `payload`, `mapped`, `errors`, `warnings`).
- **`import_templates`** : modèles de correspondance de colonnes sauvegardés par tenant `(tenant_id, entity, name)` unique.
- **`import_refs`** (append-only) : clé externe `(tenant_id, entity, external_ref)` unique → identifiant de l'entité créée ; un ré-import du même `external_ref` met à jour ou ignore, jamais de doublon (idempotence).
- **`import_runs`** (append-only, `REVOKE UPDATE, DELETE` + `hm_reject_mutation`) : historique immuable de chaque exécution, réelle (`LIVE`) ou simulation (`DRY_RUN`) : fichier et empreinte, mapping, options, compteurs (`totals`) et rapport (`report` : erreurs localisées par ligne et par champ, **sans valeur de cellule**).

Règles : lots avec point de reprise (`cursor_row`) ; chaque ligne est atomique (les services ouvrent leur transaction) et le job reprend sans rejouer les lignes déjà traitées ; limites de lignes et de taille de fichier par réglages `imports.max_rows`, `imports.max_file_bytes`, `imports.batch_size` ; conservation `imports.retention_days` (30 par défaut) : une tâche quotidienne efface les valeurs des cellules des imports terminés, les compteurs et le rapport localisé restent dans l'historique. Une réservation importée est `CONFIRMED`, jamais dans le passé ; son acompte est un paiement avec référence, refusé si la période comptable (L22) est clôturée. Une défaillance du moteur pendant une exécution réelle laisse le job en `RUNNING` avec `error` (reprise ou annulation possibles) car `FAILED` est terminal.

### Graine de démonstration

`seeds/demo-imports.ts` (Hôtel 2 Février uniquement) : un import de clients terminé (12 lignes : 10 créées, 1 mise à jour, 1 ignorée) et un import partiellement en échec (8 lignes : 4 créées, 1 ignorée, 2 invalides, 1 en échec) avec son rapport localisé. Clients fictifs, déterministe (identifiants dérivés de clés, dates relatives à la date de la graine), idempotent.
