-- Phase 0 Row-Level Security, Audit Chain Trigger, SECURITY DEFINER Helpers, Least-Privilege Grants
-- Reference: aster_schema_by_claude.md §13, §14, §15

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'membership','invitation','tenant_integration','license',
    'domain_event','request_idempotency','file_object'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO aster_app
         USING (tenant_id = app.current_tenant())
         WITH CHECK (tenant_id = app.current_tenant())', t);
  END LOOP;
END $$;

ALTER TABLE tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON tenant TO aster_app
  USING (id = app.current_tenant()) WITH CHECK (id = app.current_tenant());

ALTER TABLE app_user ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_user FORCE ROW LEVEL SECURITY;
CREATE POLICY app_user_same_tenant ON app_user FOR SELECT TO aster_app
  USING (id = app.current_user_id()
         OR EXISTS (SELECT 1 FROM membership m WHERE m.user_id = app_user.id));

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_read   ON audit_log FOR SELECT TO aster_app USING (tenant_id = app.current_tenant());
CREATE POLICY audit_insert ON audit_log FOR INSERT TO aster_app WITH CHECK (tenant_id = app.current_tenant());

CREATE OR REPLACE FUNCTION app.resolve_integration(p_integration_id uuid)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT tenant_id FROM tenant_integration WHERE id = p_integration_id AND status = 'ACTIVE';
$$;

CREATE OR REPLACE FUNCTION app.due_domain_events(p_limit integer DEFAULT 100)
RETURNS TABLE (tenant_id uuid, id bigint, aggregate_type text, aggregate_id uuid, event_type text, payload jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT d.tenant_id, d.id, d.aggregate_type, d.aggregate_id, d.event_type, d.payload
    FROM domain_event d
   WHERE d.published_at IS NULL
   ORDER BY d.id
   LIMIT p_limit;
$$;

REVOKE ALL ON FUNCTION app.resolve_integration(uuid), app.due_domain_events(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_integration(uuid), app.due_domain_events(integer) TO aster_app;

-- Least-privilege grants
GRANT USAGE ON SCHEMA public, app TO aster_app, aster_auth;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO aster_app, aster_auth;

GRANT SELECT, INSERT, UPDATE ON
  tenant, membership, invitation, tenant_integration, license,
  audit_log, domain_event, request_idempotency, file_object
  TO aster_app;

REVOKE ALL ON user_credential, user_mfa_totp, user_recovery_code, session, verification_code FROM aster_app;
REVOKE ALL ON app_user FROM aster_app;
GRANT SELECT (id, display_name, status, preferred_locale) ON app_user TO aster_app;
REVOKE UPDATE ON audit_log, domain_event FROM aster_app;
GRANT UPDATE (published_at) ON domain_event TO aster_app;
GRANT DELETE ON request_idempotency TO aster_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  app_user, user_credential, user_mfa_totp, user_recovery_code, session, verification_code
  TO aster_auth;
GRANT SELECT ON tenant TO aster_auth;
GRANT SELECT, INSERT, UPDATE ON membership, invitation TO aster_auth;
GRANT INSERT ON audit_log TO aster_auth;

-- Audit hash chain
CREATE OR REPLACE FUNCTION app.audit_chain() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE prev bytea;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(coalesce(NEW.tenant_id::text, 'platform'), 0));
  SELECT row_hash INTO prev FROM audit_log
   WHERE tenant_id IS NOT DISTINCT FROM NEW.tenant_id ORDER BY id DESC LIMIT 1;
  NEW.prev_hash := prev;
  NEW.row_hash := digest(
      coalesce(prev, '\x'::bytea) || convert_to(concat_ws('|',
        NEW.tenant_id, to_char(NEW.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
        NEW.actor_type, NEW.actor_user_id, NEW.action, NEW.entity_type, NEW.entity_id,
        NEW.before_data::text, NEW.after_data::text), 'UTF8'),
      'sha256');
  RETURN NEW;
END $$;

CREATE TRIGGER audit_chain BEFORE INSERT ON audit_log
  FOR EACH ROW EXECUTE FUNCTION app.audit_chain();
