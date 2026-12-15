-- Phase 0 Schema: Platform, Identity, Tenancy, Plumbing & File Objects
-- Reference: aster_schema_by_claude.md §3, §4, §6 (file_object)

CREATE TABLE tenant (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  slug             text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  legal_name       text NOT NULL,
  trade_name       text,
  country_code     char(2) NOT NULL DEFAULT 'IN',
  gstin            d_gstin,
  pan              text,
  state_code       d_state_code,
  address          jsonb NOT NULL DEFAULT '{}'::jsonb,
  base_currency    d_currency NOT NULL DEFAULT 'INR',
  timezone         text NOT NULL DEFAULT 'Asia/Kolkata',
  locale           text NOT NULL DEFAULT 'en-IN',
  fy_start_month   smallint NOT NULL DEFAULT 4 CHECK (fy_start_month BETWEEN 1 AND 12),
  deployment_mode  text NOT NULL DEFAULT 'SAAS' CHECK (deployment_mode IN ('SAAS','ONPREM')),
  status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('TRIAL','ACTIVE','SUSPENDED','CLOSED')),
  settings         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  version          integer NOT NULL DEFAULT 1
);

CREATE TABLE app_user (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  display_name       text NOT NULL,
  email              citext UNIQUE,
  phone              d_phone UNIQUE,
  email_verified_at  timestamptz,
  phone_verified_at  timestamptz,
  status             text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  preferred_locale   text NOT NULL DEFAULT 'en-IN',
  created_at         timestamptz NOT NULL DEFAULT now(),
  last_login_at      timestamptz,
  CHECK (email IS NOT NULL OR phone IS NOT NULL)
);

CREATE TABLE user_credential (
  user_id              uuid PRIMARY KEY REFERENCES app_user(id) ON DELETE CASCADE,
  password_hash        text NOT NULL,
  password_changed_at  timestamptz NOT NULL DEFAULT now(),
  failed_attempts      smallint NOT NULL DEFAULT 0,
  locked_until         timestamptz
);

CREATE TABLE user_mfa_totp (
  user_id         uuid PRIMARY KEY REFERENCES app_user(id) ON DELETE CASCADE,
  secret_enc      bytea NOT NULL,
  secret_key_id   text NOT NULL,
  confirmed_at    timestamptz,
  last_used_step  bigint
);

CREATE TABLE user_recovery_code (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id    uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  code_hash  text NOT NULL,
  used_at    timestamptz
);

CREATE TABLE membership (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  user_id        uuid NOT NULL REFERENCES app_user(id),
  roles          text[] NOT NULL CHECK (
                   cardinality(roles) > 0 AND
                   roles <@ ARRAY['OWNER','ADMIN','ACCOUNTS','SUPERVISOR','INWARD_CLERK',
                                  'COUNTER_CASHIER','OPERATOR','QC_INSPECTOR','DISPATCH','VIEWER']::text[]),
  employee_code  text,
  status         text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('INVITED','ACTIVE','SUSPENDED')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid REFERENCES app_user(id),
  version        integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id),
  UNIQUE (tenant_id, employee_code)
);

CREATE TABLE invitation (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  email        citext,
  phone        d_phone,
  roles        text[] NOT NULL,
  token_hash   bytea NOT NULL UNIQUE,
  invited_by   uuid NOT NULL REFERENCES app_user(id),
  expires_at   timestamptz NOT NULL,
  accepted_at  timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (email IS NOT NULL OR phone IS NOT NULL)
);

CREATE TABLE session (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  token_hash           bytea NOT NULL UNIQUE,
  actor_type           text NOT NULL CHECK (actor_type IN ('STAFF','CUSTOMER')),
  user_id              uuid REFERENCES app_user(id),
  customer_contact_id  uuid,
  tenant_id            uuid REFERENCES tenant(id),
  auth_method          text NOT NULL CHECK (auth_method IN ('PASSWORD','PASSWORD_TOTP','PHONE_OTP','EMAIL_OTP')),
  strong_auth_at       timestamptz,
  ip                   inet,
  user_agent           text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  last_seen_at         timestamptz NOT NULL DEFAULT now(),
  idle_expires_at      timestamptz NOT NULL,
  absolute_expires_at  timestamptz NOT NULL,
  revoked_at           timestamptz,
  revoke_reason        text,
  CHECK ((actor_type = 'CUSTOMER') = (customer_contact_id IS NOT NULL)),
  CHECK (actor_type = 'CUSTOMER' OR user_id IS NOT NULL)
);
CREATE INDEX session_user_live ON session (user_id) WHERE revoked_at IS NULL;

CREATE TABLE verification_code (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    uuid REFERENCES tenant(id),
  purpose      text NOT NULL CHECK (purpose IN
                 ('PORTAL_LOGIN','PHONE_VERIFY','EMAIL_VERIFY','PASSWORD_RESET','PICKUP','STEP_UP')),
  destination  text NOT NULL,
  code_hash    text NOT NULL,
  attempts     smallint NOT NULL DEFAULT 0 CHECK (attempts <= 5),
  related_id   uuid,
  expires_at   timestamptz NOT NULL,
  consumed_at  timestamptz,
  ip           inet,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX verification_open ON verification_code (destination, purpose) WHERE consumed_at IS NULL;

CREATE TABLE tenant_integration (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  kind             text NOT NULL CHECK (kind IN ('PAYMENT','MESSAGING','STORAGE','ACCOUNTING')),
  provider         text NOT NULL,
  display_name     text NOT NULL,
  config           jsonb NOT NULL DEFAULT '{}'::jsonb,
  secret_enc       bytea,
  secret_key_id    text,
  is_default       boolean NOT NULL DEFAULT false,
  status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED','ERROR')),
  last_health_at   timestamptz,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES app_user(id),
  version          integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, kind, display_name),
  CHECK ((secret_enc IS NULL) = (secret_key_id IS NULL))
);
CREATE UNIQUE INDEX tenant_integration_one_default
  ON tenant_integration (tenant_id, kind) WHERE is_default AND status = 'ACTIVE';

CREATE TABLE license (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  payload       jsonb NOT NULL,
  signature     bytea NOT NULL,
  valid_from    date NOT NULL,
  valid_to      date NOT NULL,
  installed_at  timestamptz NOT NULL DEFAULT now(),
  installed_by  uuid REFERENCES app_user(id),
  UNIQUE (tenant_id, id)
);

CREATE TABLE audit_log (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id      uuid REFERENCES tenant(id),
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  actor_type     text NOT NULL CHECK (actor_type IN ('STAFF','CUSTOMER','SYSTEM','WEBHOOK')),
  actor_user_id  uuid,
  session_id     uuid,
  action         text NOT NULL,
  entity_type    text NOT NULL,
  entity_id      uuid,
  before_data    jsonb,
  after_data     jsonb,
  ip             inet,
  request_id     text,
  prev_hash      bytea,
  row_hash       bytea NOT NULL
);
CREATE INDEX audit_entity ON audit_log (tenant_id, entity_type, entity_id);
CREATE INDEX audit_time ON audit_log (tenant_id, occurred_at);

CREATE TABLE domain_event (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  aggregate_type  text NOT NULL,
  aggregate_id    uuid NOT NULL,
  event_type      text NOT NULL,
  payload         jsonb NOT NULL,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz
);
CREATE INDEX domain_event_pending ON domain_event (id) WHERE published_at IS NULL;

CREATE TABLE request_idempotency (
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  key           text NOT NULL,
  user_id       uuid,
  method        text NOT NULL,
  path          text NOT NULL,
  request_hash  bytea NOT NULL,
  status_code   smallint,
  response      jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key)
);

CREATE TABLE file_object (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  storage_backend  text NOT NULL CHECK (storage_backend IN ('FS','S3')),
  storage_key      text NOT NULL UNIQUE,
  content_type     text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp','application/pdf')),
  byte_size        bigint NOT NULL CHECK (byte_size BETWEEN 1 AND 15728640),
  sha256           bytea NOT NULL,
  entity_type      text NOT NULL CHECK (entity_type IN ('PRE_INWARD','INWARD','JOB','BATCH','INSPECTION',
                     'DISPATCH','INVOICE','CERTIFICATE','PAYMENT')),
  entity_id        uuid NOT NULL,
  purpose          text NOT NULL CHECK (purpose IN ('PHOTO','DC_SCAN','DOCUMENT_PDF','LABEL_PDF','PAYMENT_PROOF','CUSTOMER_ACK','OTHER')),
  uploaded_by      uuid REFERENCES app_user(id),
  uploaded_at      timestamptz NOT NULL DEFAULT now(),
  retention_until  date,
  deleted_at       timestamptz,
  UNIQUE (tenant_id, id)
);
CREATE INDEX file_entity ON file_object (tenant_id, entity_type, entity_id);
