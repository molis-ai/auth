-- Published role grants. Missing rows use the defaults in the Auth contract.
CREATE TABLE auth_role_permission_policy (
  scope_id TEXT PRIMARY KEY NOT NULL CHECK (scope_id IN ('team-management', 'subscription-management', 'molis-work')),
  schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version = 1),
  policy_version INTEGER NOT NULL DEFAULT 1 CHECK (policy_version BETWEEN 1 AND 9007199254740991),
  grants_json TEXT NOT NULL CHECK (json_valid(grants_json) AND json_type(grants_json) = 'object'),
  updated_by TEXT REFERENCES auth_user(id),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
) WITHOUT ROWID;
