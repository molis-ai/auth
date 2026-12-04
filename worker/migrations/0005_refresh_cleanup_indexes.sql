-- Match the deadline used by bounded cleanup for both token states.
CREATE INDEX ix_refresh_cleanup_deadline ON auth_login_refresh_token(
  CASE WHEN used_at IS NULL THEN expires_at ELSE used_at+604800000 END
);
CREATE INDEX ix_security_sequence_created ON auth_security_sequence(created_at);
