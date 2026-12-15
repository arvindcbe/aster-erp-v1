-- Phase 0 Bootstrap: extensions, roles, app schema helpers, custom domains
-- Reference: aster_schema_by_claude.md §2

CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE SCHEMA IF NOT EXISTS app;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aster_owner') THEN
    CREATE ROLE aster_owner NOLOGIN BYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aster_auth') THEN
    CREATE ROLE aster_auth LOGIN BYPASSRLS PASSWORD 'aster_auth_dev_change_me';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aster_app') THEN
    CREATE ROLE aster_app LOGIN NOBYPASSRLS PASSWORD 'aster_app_dev_change_me';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION app.current_tenant() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app.current_user_id() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE DOMAIN d_phone      AS text          CHECK (VALUE ~ '^\+[1-9][0-9]{7,14}$');
CREATE DOMAIN d_gstin      AS text          CHECK (VALUE ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$');
CREATE DOMAIN d_state_code AS char(2)       CHECK (VALUE ~ '^[0-9]{2}$');
CREATE DOMAIN d_currency   AS char(3)       CHECK (VALUE ~ '^[A-Z]{3}$');
CREATE DOMAIN d_weight_kg  AS numeric(12,3) CHECK (VALUE > 0);
CREATE DOMAIN d_channel    AS text          CHECK (VALUE IN ('PRIMARY','SECONDARY'));
CREATE DOMAIN d_public_code AS text         CHECK (VALUE ~ '^[0-9A-HJKMNP-TV-Z]{10,16}$');
CREATE DOMAIN d_qc_parameter AS text CHECK (VALUE IN (
  'SURFACE_HARDNESS','CORE_HARDNESS','CASE_DEPTH','EFFECTIVE_CASE_DEPTH',
  'WHITE_LAYER','COMPOUND_LAYER','MICROSTRUCTURE','DISTORTION','OTHER'));
CREATE DOMAIN d_qc_unit AS text CHECK (VALUE IN ('HV','HRC','HRB','HRA','HB','MM','UM','PERCENT','TEXT'));
CREATE DOMAIN d_billing_basis AS text CHECK (VALUE IN ('PER_KG','PER_PIECE','PER_LOT'));
