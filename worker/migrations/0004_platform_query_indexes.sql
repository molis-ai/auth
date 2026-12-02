CREATE INDEX ix_user_email_user_id_email ON auth_user_email(user_id, id, canonical_email);

CREATE INDEX ix_management_audit_mgmt_time
  ON auth_management_audit(occurred_at DESC, id DESC)
  WHERE target_type NOT IN ('ACCOUNT_SECURITY','LOCAL_BOOTSTRAP');

CREATE INDEX ix_management_audit_mgmt_outcome_time
  ON auth_management_audit(outcome, occurred_at DESC, id DESC)
  WHERE target_type NOT IN ('ACCOUNT_SECURITY','LOCAL_BOOTSTRAP');

CREATE INDEX ix_management_audit_mgmt_tenant_outcome_time
  ON auth_management_audit(tenant_id, outcome, occurred_at DESC, id DESC)
  WHERE tenant_id IS NOT NULL AND target_type NOT IN ('ACCOUNT_SECURITY','LOCAL_BOOTSTRAP');

CREATE INDEX ix_management_audit_mgmt_target_type_time
  ON auth_management_audit(target_type, occurred_at DESC, id DESC)
  WHERE target_type NOT IN ('ACCOUNT_SECURITY','LOCAL_BOOTSTRAP');
