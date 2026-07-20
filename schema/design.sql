CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION prevent_security_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'security_events is append-only';
END;
$$;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username citext UNIQUE,
  display_name text,
  avatar_url text,
  status text NOT NULL DEFAULT 'active',
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_status_check
    CHECK (status IN ('pending', 'active', 'locked', 'suspended', 'deleted')),
  CONSTRAINT users_deleted_at_check
    CHECK (status <> 'deleted' OR deleted_at IS NOT NULL)
);

CREATE TRIGGER users_set_updated_at
BEFORE UPDATE ON users
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE user_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email citext NOT NULL UNIQUE,
  normalized_email text GENERATED ALWAYS AS (lower(email::text)) STORED,
  is_primary boolean NOT NULL DEFAULT false,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX user_emails_one_primary_idx
ON user_emails (user_id)
WHERE is_primary;

CREATE INDEX user_emails_user_id_idx ON user_emails (user_id);
CREATE INDEX user_emails_normalized_email_idx ON user_emails (normalized_email);

CREATE TRIGGER user_emails_set_updated_at
BEFORE UPDATE ON user_emails
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE user_profile (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  first_name text,
  last_name text,
  phone_number text,
  phone_verified_at timestamptz,
  locale text,
  timezone text,
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_profile_custom_attributes_object_check
    CHECK (jsonb_typeof(custom_attributes) = 'object')
);

CREATE INDEX user_profile_phone_number_idx ON user_profile (phone_number);

CREATE TRIGGER user_profile_set_updated_at
BEFORE UPDATE ON user_profile
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug citext NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'active',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT applications_slug_check
    CHECK (slug::text ~ '^[a-z0-9][a-z0-9_-]*$'),
  CONSTRAINT applications_status_check
    CHECK (status IN ('active', 'disabled', 'deleted')),
  CONSTRAINT applications_metadata_object_check
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE TRIGGER applications_set_updated_at
BEFORE UPDATE ON applications
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE application_clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  client_type text NOT NULL,
  client_id text NOT NULL UNIQUE,
  client_secret_hash bytea,
  redirect_uris text[] NOT NULL DEFAULT ARRAY[]::text[],
  allowed_grant_types text[] NOT NULL DEFAULT ARRAY[]::text[],
  allowed_scopes text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL DEFAULT 'active',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT application_clients_id_application_id_unique UNIQUE (id, application_id),
  CONSTRAINT application_clients_type_check
    CHECK (client_type IN ('web', 'spa', 'native', 'cli', 'service', 'device')),
  CONSTRAINT application_clients_status_check
    CHECK (status IN ('active', 'disabled', 'deleted')),
  CONSTRAINT application_clients_secret_hash_length_check
    CHECK (client_secret_hash IS NULL OR length(client_secret_hash) >= 32),
  CONSTRAINT application_clients_metadata_object_check
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX application_clients_application_id_idx
ON application_clients (application_id);

CREATE TRIGGER application_clients_set_updated_at
BEFORE UPDATE ON application_clients
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE email_delivery_providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  name text NOT NULL,
  slug citext NOT NULL,
  provider_type text NOT NULL,
  default_from_email citext,
  encrypted_config bytea,
  status text NOT NULL DEFAULT 'active',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT email_delivery_providers_id_application_id_unique UNIQUE (id, application_id),
  CONSTRAINT email_delivery_providers_application_slug_unique UNIQUE (application_id, slug),
  CONSTRAINT email_delivery_providers_slug_check
    CHECK (slug::text ~ '^[a-z0-9][a-z0-9_-]*$'),
  CONSTRAINT email_delivery_providers_type_check
    CHECK (provider_type IN ('smtp', 'ses', 'sendgrid', 'mailgun', 'postmark', 'custom')),
  CONSTRAINT email_delivery_providers_status_check
    CHECK (status IN ('active', 'disabled', 'deleted')),
  CONSTRAINT email_delivery_providers_metadata_object_check
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX email_delivery_providers_application_status_idx
ON email_delivery_providers (application_id, status);

CREATE TRIGGER email_delivery_providers_set_updated_at
BEFORE UPDATE ON email_delivery_providers
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  name text NOT NULL,
  slug citext NOT NULL,
  status text NOT NULL DEFAULT 'active',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenants_id_application_id_unique UNIQUE (id, application_id),
  CONSTRAINT tenants_application_slug_unique UNIQUE (application_id, slug),
  CONSTRAINT tenants_slug_check
    CHECK (slug::text ~ '^[a-z0-9][a-z0-9_-]*$'),
  CONSTRAINT tenants_status_check
    CHECK (status IN ('active', 'disabled', 'deleted')),
  CONSTRAINT tenants_metadata_object_check
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX tenants_application_id_idx ON tenants (application_id);

CREATE TRIGGER tenants_set_updated_at
BEFORE UPDATE ON tenants
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE tenant_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'active',
  joined_at timestamptz,
  left_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenant_memberships_tenant_application_fk
    FOREIGN KEY (tenant_id, application_id)
    REFERENCES tenants(id, application_id)
    ON DELETE CASCADE,
  CONSTRAINT tenant_memberships_user_unique UNIQUE (tenant_id, user_id),
  CONSTRAINT tenant_memberships_status_check
    CHECK (status IN ('invited', 'active', 'suspended', 'left')),
  CONSTRAINT tenant_memberships_left_at_check
    CHECK (status <> 'left' OR left_at IS NOT NULL)
);

CREATE INDEX tenant_memberships_application_user_idx
ON tenant_memberships (application_id, user_id);

CREATE TRIGGER tenant_memberships_set_updated_at
BEFORE UPDATE ON tenant_memberships
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE auth_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  tenant_id uuid,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  max_sessions_per_user integer,
  password_min_length integer NOT NULL DEFAULT 12,
  password_requires_uppercase boolean NOT NULL DEFAULT true,
  password_requires_lowercase boolean NOT NULL DEFAULT true,
  password_requires_digit boolean NOT NULL DEFAULT true,
  password_requires_symbol boolean NOT NULL DEFAULT false,
  password_history_count integer NOT NULL DEFAULT 5,
  password_expires_after interval,
  mfa_required boolean NOT NULL DEFAULT false,
  mfa_enrollment_grace_period interval,
  allowed_mfa_factor_types text[] NOT NULL DEFAULT ARRAY['totp', 'webauthn', 'sms', 'email', 'recovery_codes']::text[],
  phone_number_required boolean NOT NULL DEFAULT false,
  phone_verification_required boolean NOT NULL DEFAULT false,
  magic_link_enabled boolean NOT NULL DEFAULT true,
  email_otp_enabled boolean NOT NULL DEFAULT true,
  session_ttl interval NOT NULL DEFAULT interval '30 days',
  refresh_token_ttl interval NOT NULL DEFAULT interval '90 days',
  challenge_ttl interval NOT NULL DEFAULT interval '15 minutes',
  lockout_window interval NOT NULL DEFAULT interval '15 minutes',
  max_failed_attempts integer NOT NULL DEFAULT 10,
  rate_limit_fail_closed boolean NOT NULL DEFAULT true,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT auth_policies_tenant_application_fk
    FOREIGN KEY (tenant_id, application_id)
    REFERENCES tenants(id, application_id),
  CONSTRAINT auth_policies_max_sessions_check
    CHECK (max_sessions_per_user IS NULL OR max_sessions_per_user > 0),
  CONSTRAINT auth_policies_password_min_length_check
    CHECK (password_min_length >= 8),
  CONSTRAINT auth_policies_password_history_count_check
    CHECK (password_history_count >= 0),
  CONSTRAINT auth_policies_password_expires_after_check
    CHECK (password_expires_after IS NULL OR password_expires_after > interval '0 seconds'),
  CONSTRAINT auth_policies_mfa_grace_period_check
    CHECK (mfa_enrollment_grace_period IS NULL OR mfa_enrollment_grace_period >= interval '0 seconds'),
  CONSTRAINT auth_policies_allowed_mfa_factor_types_check
    CHECK (
      allowed_mfa_factor_types <@ ARRAY['totp', 'webauthn', 'sms', 'email', 'recovery_codes']::text[]
      AND cardinality(allowed_mfa_factor_types) > 0
    ),
  CONSTRAINT auth_policies_session_ttl_check
    CHECK (session_ttl > interval '0 seconds'),
  CONSTRAINT auth_policies_refresh_token_ttl_check
    CHECK (refresh_token_ttl > interval '0 seconds'),
  CONSTRAINT auth_policies_challenge_ttl_check
    CHECK (challenge_ttl > interval '0 seconds'),
  CONSTRAINT auth_policies_lockout_window_check
    CHECK (lockout_window > interval '0 seconds'),
  CONSTRAINT auth_policies_max_failed_attempts_check
    CHECK (max_failed_attempts > 0),
  CONSTRAINT auth_policies_metadata_object_check
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE UNIQUE INDEX auth_policies_application_default_idx
ON auth_policies (application_id)
WHERE tenant_id IS NULL AND user_id IS NULL;

CREATE UNIQUE INDEX auth_policies_tenant_default_idx
ON auth_policies (application_id, tenant_id)
WHERE tenant_id IS NOT NULL AND user_id IS NULL;

CREATE UNIQUE INDEX auth_policies_user_default_idx
ON auth_policies (application_id, user_id)
WHERE tenant_id IS NULL AND user_id IS NOT NULL;

CREATE UNIQUE INDEX auth_policies_tenant_user_idx
ON auth_policies (application_id, tenant_id, user_id)
WHERE tenant_id IS NOT NULL AND user_id IS NOT NULL;

CREATE TRIGGER auth_policies_set_updated_at
BEFORE UPDATE ON auth_policies
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE profile_field_requirements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  tenant_id uuid,
  field_name text NOT NULL,
  is_required boolean NOT NULL DEFAULT true,
  verification_required boolean NOT NULL DEFAULT false,
  collection_stage text NOT NULL DEFAULT 'signup',
  status text NOT NULL DEFAULT 'active',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT profile_field_requirements_tenant_application_fk
    FOREIGN KEY (tenant_id, application_id)
    REFERENCES tenants(id, application_id),
  CONSTRAINT profile_field_requirements_field_name_check
    CHECK (field_name ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$'),
  CONSTRAINT profile_field_requirements_collection_stage_check
    CHECK (collection_stage IN ('signup', 'before_first_login', 'before_sensitive_action', 'manual_review')),
  CONSTRAINT profile_field_requirements_status_check
    CHECK (status IN ('active', 'disabled')),
  CONSTRAINT profile_field_requirements_metadata_object_check
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE UNIQUE INDEX profile_field_requirements_application_field_idx
ON profile_field_requirements (application_id, field_name)
WHERE tenant_id IS NULL;

CREATE UNIQUE INDEX profile_field_requirements_tenant_field_idx
ON profile_field_requirements (application_id, tenant_id, field_name)
WHERE tenant_id IS NOT NULL;

CREATE TRIGGER profile_field_requirements_set_updated_at
BEFORE UPDATE ON profile_field_requirements
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE rate_limit_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  tenant_id uuid,
  name text NOT NULL,
  action text NOT NULL,
  subject_type text NOT NULL,
  limit_count integer NOT NULL,
  window interval NOT NULL,
  burst_count integer,
  block_duration interval,
  status text NOT NULL DEFAULT 'active',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rate_limit_policies_id_application_id_unique UNIQUE (id, application_id),
  CONSTRAINT rate_limit_policies_tenant_application_fk
    FOREIGN KEY (tenant_id, application_id)
    REFERENCES tenants(id, application_id),
  CONSTRAINT rate_limit_policies_action_check
    CHECK (action ~ '^[a-z][a-z0-9_.:-]*$'),
  CONSTRAINT rate_limit_policies_subject_type_check
    CHECK (subject_type IN ('global', 'tenant', 'ip', 'identifier', 'user', 'session', 'device', 'api_key')),
  CONSTRAINT rate_limit_policies_limit_count_check
    CHECK (limit_count > 0),
  CONSTRAINT rate_limit_policies_window_check
    CHECK (window > interval '0 seconds'),
  CONSTRAINT rate_limit_policies_burst_count_check
    CHECK (burst_count IS NULL OR burst_count >= limit_count),
  CONSTRAINT rate_limit_policies_block_duration_check
    CHECK (block_duration IS NULL OR block_duration > interval '0 seconds'),
  CONSTRAINT rate_limit_policies_status_check
    CHECK (status IN ('active', 'disabled')),
  CONSTRAINT rate_limit_policies_metadata_object_check
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE UNIQUE INDEX rate_limit_policies_application_action_subject_idx
ON rate_limit_policies (application_id, action, subject_type)
WHERE tenant_id IS NULL AND status = 'active';

CREATE UNIQUE INDEX rate_limit_policies_tenant_action_subject_idx
ON rate_limit_policies (application_id, tenant_id, action, subject_type)
WHERE tenant_id IS NOT NULL AND status = 'active';

CREATE TRIGGER rate_limit_policies_set_updated_at
BEFORE UPDATE ON rate_limit_policies
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE rate_limit_buckets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rate_limit_policy_id uuid NOT NULL,
  application_id uuid NOT NULL,
  tenant_id uuid,
  subject_type text NOT NULL,
  subject_hash bytea NOT NULL,
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  request_count integer NOT NULL DEFAULT 0,
  blocked_until timestamptz,
  last_request_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rate_limit_buckets_policy_application_fk
    FOREIGN KEY (rate_limit_policy_id, application_id)
    REFERENCES rate_limit_policies(id, application_id)
    ON DELETE CASCADE,
  CONSTRAINT rate_limit_buckets_tenant_application_fk
    FOREIGN KEY (tenant_id, application_id)
    REFERENCES tenants(id, application_id),
  CONSTRAINT rate_limit_buckets_subject_type_check
    CHECK (subject_type IN ('global', 'tenant', 'ip', 'identifier', 'user', 'session', 'device', 'api_key')),
  CONSTRAINT rate_limit_buckets_subject_hash_length_check
    CHECK (length(subject_hash) >= 32),
  CONSTRAINT rate_limit_buckets_window_check
    CHECK (window_end > window_start),
  CONSTRAINT rate_limit_buckets_request_count_check
    CHECK (request_count >= 0)
);

CREATE UNIQUE INDEX rate_limit_buckets_policy_subject_window_idx
ON rate_limit_buckets (rate_limit_policy_id, subject_hash, window_start);

CREATE INDEX rate_limit_buckets_blocked_until_idx
ON rate_limit_buckets (application_id, blocked_until)
WHERE blocked_until IS NOT NULL;

CREATE TRIGGER rate_limit_buckets_set_updated_at
BEFORE UPDATE ON rate_limit_buckets
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE user_passwords (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  password_hash text NOT NULL,
  hash_algorithm text NOT NULL,
  hash_parameters jsonb NOT NULL DEFAULT '{}'::jsonb,
  requires_reset boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_passwords_hash_parameters_object_check
    CHECK (jsonb_typeof(hash_parameters) = 'object')
);

CREATE TRIGGER user_passwords_set_updated_at
BEFORE UPDATE ON user_passwords
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE user_password_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  password_hash text NOT NULL,
  hash_algorithm text NOT NULL,
  hash_parameters jsonb NOT NULL DEFAULT '{}'::jsonb,
  changed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_password_history_hash_parameters_object_check
    CHECK (jsonb_typeof(hash_parameters) = 'object')
);

CREATE INDEX user_password_history_user_changed_at_idx
ON user_password_history (user_id, changed_at DESC);

CREATE TABLE identity_providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  provider_type text NOT NULL,
  name text NOT NULL,
  slug citext NOT NULL,
  issuer text,
  authorization_endpoint text,
  token_endpoint text,
  jwks_uri text,
  provider_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  encrypted_client_secret bytea,
  encrypted_private_key bytea,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT identity_providers_application_slug_unique UNIQUE (application_id, slug),
  CONSTRAINT identity_providers_id_application_id_unique UNIQUE (id, application_id),
  CONSTRAINT identity_providers_type_check
    CHECK (provider_type IN ('oauth2', 'oidc', 'saml', 'ldap')),
  CONSTRAINT identity_providers_status_check
    CHECK (status IN ('active', 'disabled', 'deleted')),
  CONSTRAINT identity_providers_config_object_check
    CHECK (jsonb_typeof(provider_config) = 'object')
);

CREATE INDEX identity_providers_application_id_idx
ON identity_providers (application_id);

CREATE TRIGGER identity_providers_set_updated_at
BEFORE UPDATE ON identity_providers
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE user_external_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  application_id uuid NOT NULL,
  identity_provider_id uuid NOT NULL,
  external_subject text NOT NULL,
  email citext,
  profile jsonb NOT NULL DEFAULT '{}'::jsonb,
  access_token_hash bytea,
  encrypted_refresh_token bytea,
  token_expires_at timestamptz,
  linked_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_external_identities_provider_application_fk
    FOREIGN KEY (identity_provider_id, application_id)
    REFERENCES identity_providers(id, application_id)
    ON DELETE CASCADE,
  CONSTRAINT user_external_identities_provider_subject_unique
    UNIQUE (identity_provider_id, external_subject),
  CONSTRAINT user_external_identities_user_provider_unique
    UNIQUE (user_id, identity_provider_id),
  CONSTRAINT user_external_identities_access_token_hash_check
    CHECK (access_token_hash IS NULL OR length(access_token_hash) >= 32),
  CONSTRAINT user_external_identities_profile_object_check
    CHECK (jsonb_typeof(profile) = 'object')
);

CREATE INDEX user_external_identities_user_id_idx
ON user_external_identities (user_id);

CREATE TRIGGER user_external_identities_set_updated_at
BEFORE UPDATE ON user_external_identities
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE auth_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  tenant_id uuid,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  purpose text NOT NULL,
  identifier text,
  normalized_identifier text GENERATED ALWAYS AS (lower(identifier)) STORED,
  token_hash bytea NOT NULL UNIQUE,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT auth_challenges_id_application_id_unique UNIQUE (id, application_id),
  CONSTRAINT auth_challenges_tenant_application_fk
    FOREIGN KEY (tenant_id, application_id)
    REFERENCES tenants(id, application_id),
  CONSTRAINT auth_challenges_purpose_check
    CHECK (
      purpose IN (
        'email_verification',
        'email_otp',
        'magic_link',
        'password_reset',
        'mfa_challenge',
        'invite_acceptance',
        'device_verification'
      )
    ),
  CONSTRAINT auth_challenges_token_hash_length_check
    CHECK (length(token_hash) >= 32),
  CONSTRAINT auth_challenges_expires_at_check
    CHECK (expires_at > created_at),
  CONSTRAINT auth_challenges_used_at_check
    CHECK (used_at IS NULL OR used_at >= created_at),
  CONSTRAINT auth_challenges_metadata_object_check
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX auth_challenges_active_lookup_idx
ON auth_challenges (application_id, purpose, normalized_identifier, expires_at)
WHERE used_at IS NULL;

CREATE INDEX auth_challenges_user_id_idx ON auth_challenges (user_id);

CREATE TRIGGER auth_challenges_set_updated_at
BEFORE UPDATE ON auth_challenges
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE email_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  tenant_id uuid,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  auth_challenge_id uuid,
  email_delivery_provider_id uuid,
  purpose text NOT NULL,
  recipient_email citext NOT NULL,
  normalized_recipient_email text GENERATED ALWAYS AS (lower(recipient_email::text)) STORED,
  template_key text,
  provider_message_id text,
  idempotency_key text,
  status text NOT NULL DEFAULT 'queued',
  queued_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  delivered_at timestamptz,
  failed_at timestamptz,
  error_code text,
  error_message text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT email_deliveries_tenant_application_fk
    FOREIGN KEY (tenant_id, application_id)
    REFERENCES tenants(id, application_id),
  CONSTRAINT email_deliveries_challenge_application_fk
    FOREIGN KEY (auth_challenge_id, application_id)
    REFERENCES auth_challenges(id, application_id)
    ON DELETE SET NULL (auth_challenge_id),
  CONSTRAINT email_deliveries_provider_application_fk
    FOREIGN KEY (email_delivery_provider_id, application_id)
    REFERENCES email_delivery_providers(id, application_id)
    ON DELETE SET NULL (email_delivery_provider_id),
  CONSTRAINT email_deliveries_purpose_check
    CHECK (
      purpose IN (
        'magic_link',
        'email_otp',
        'email_verification',
        'password_reset',
        'invite_acceptance',
        'security_notification'
      )
    ),
  CONSTRAINT email_deliveries_template_key_check
    CHECK (template_key IS NULL OR template_key ~ '^[a-z][a-z0-9_.:-]*$'),
  CONSTRAINT email_deliveries_status_check
    CHECK (status IN ('queued', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'suppressed')),
  CONSTRAINT email_deliveries_sent_at_check
    CHECK (sent_at IS NULL OR sent_at >= queued_at),
  CONSTRAINT email_deliveries_delivered_at_check
    CHECK (delivered_at IS NULL OR sent_at IS NOT NULL),
  CONSTRAINT email_deliveries_failed_at_check
    CHECK (failed_at IS NULL OR failed_at >= queued_at),
  CONSTRAINT email_deliveries_metadata_object_check
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE UNIQUE INDEX email_deliveries_idempotency_key_idx
ON email_deliveries (application_id, idempotency_key)
WHERE idempotency_key IS NOT NULL;

CREATE INDEX email_deliveries_challenge_idx
ON email_deliveries (auth_challenge_id, created_at DESC);

CREATE INDEX email_deliveries_recipient_time_idx
ON email_deliveries (application_id, normalized_recipient_email, created_at DESC);

CREATE INDEX email_deliveries_status_time_idx
ON email_deliveries (application_id, status, created_at DESC);

CREATE INDEX email_deliveries_provider_message_idx
ON email_deliveries (email_delivery_provider_id, provider_message_id)
WHERE provider_message_id IS NOT NULL;

CREATE TRIGGER email_deliveries_set_updated_at
BEFORE UPDATE ON email_deliveries
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE user_authentication_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  application_id uuid REFERENCES applications(id) ON DELETE CASCADE,
  key_type text NOT NULL,
  public_key text NOT NULL,
  fingerprint text NOT NULL UNIQUE,
  purposes text[] NOT NULL DEFAULT ARRAY[]::text[],
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_authentication_keys_type_check
    CHECK (key_type IN ('ssh', 'pgp', 'x509')),
  CONSTRAINT user_authentication_keys_revoked_after_created_check
    CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);

CREATE INDEX user_authentication_keys_user_id_idx
ON user_authentication_keys (user_id);

CREATE INDEX user_authentication_keys_active_idx
ON user_authentication_keys (user_id, application_id, fingerprint)
WHERE revoked_at IS NULL;

CREATE TRIGGER user_authentication_keys_set_updated_at
BEFORE UPDATE ON user_authentication_keys
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  tenant_id uuid,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  public_prefix text NOT NULL,
  secret_hash bytea NOT NULL UNIQUE,
  scopes text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL DEFAULT 'active',
  expires_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT api_keys_id_application_id_unique UNIQUE (id, application_id),
  CONSTRAINT api_keys_tenant_application_fk
    FOREIGN KEY (tenant_id, application_id)
    REFERENCES tenants(id, application_id),
  CONSTRAINT api_keys_application_prefix_unique UNIQUE (application_id, public_prefix),
  CONSTRAINT api_keys_secret_hash_length_check
    CHECK (length(secret_hash) >= 32),
  CONSTRAINT api_keys_status_check
    CHECK (status IN ('active', 'revoked', 'expired')),
  CONSTRAINT api_keys_revoked_at_check
    CHECK (status <> 'revoked' OR revoked_at IS NOT NULL)
);

CREATE INDEX api_keys_active_lookup_idx
ON api_keys (application_id, public_prefix)
WHERE status = 'active' AND revoked_at IS NULL;

CREATE INDEX api_keys_user_id_idx ON api_keys (user_id);

CREATE TRIGGER api_keys_set_updated_at
BEFORE UPDATE ON api_keys
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE user_mfa_factors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  factor_type text NOT NULL,
  label text,
  status text NOT NULL DEFAULT 'pending',
  phone_number text,
  email citext,
  encrypted_secret bytea,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  added_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz,
  last_used_at timestamptz,
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_mfa_factors_id_application_id_unique UNIQUE (id, application_id),
  CONSTRAINT user_mfa_factors_type_check
    CHECK (factor_type IN ('totp', 'webauthn', 'sms', 'email', 'recovery_codes')),
  CONSTRAINT user_mfa_factors_status_check
    CHECK (status IN ('pending', 'active', 'disabled')),
  CONSTRAINT user_mfa_factors_disabled_at_check
    CHECK (status <> 'disabled' OR disabled_at IS NOT NULL),
  CONSTRAINT user_mfa_factors_metadata_object_check
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX user_mfa_factors_user_application_idx
ON user_mfa_factors (user_id, application_id);

CREATE UNIQUE INDEX user_mfa_factors_recovery_codes_unique_idx
ON user_mfa_factors (user_id, application_id)
WHERE factor_type = 'recovery_codes' AND status <> 'disabled';

CREATE TRIGGER user_mfa_factors_set_updated_at
BEFORE UPDATE ON user_mfa_factors
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE webauthn_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_mfa_factor_id uuid NOT NULL,
  application_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id bytea NOT NULL UNIQUE,
  public_key bytea NOT NULL,
  sign_count bigint NOT NULL DEFAULT 0,
  transports text[] NOT NULL DEFAULT ARRAY[]::text[],
  attestation_type text,
  aaguid uuid,
  attestation_object_hash bytea,
  backup_eligible boolean NOT NULL DEFAULT false,
  backup_state boolean NOT NULL DEFAULT false,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT webauthn_credentials_factor_application_fk
    FOREIGN KEY (user_mfa_factor_id, application_id)
    REFERENCES user_mfa_factors(id, application_id)
    ON DELETE CASCADE,
  CONSTRAINT webauthn_credentials_sign_count_check
    CHECK (sign_count >= 0),
  CONSTRAINT webauthn_credentials_credential_id_length_check
    CHECK (length(credential_id) > 0),
  CONSTRAINT webauthn_credentials_public_key_length_check
    CHECK (length(public_key) > 0),
  CONSTRAINT webauthn_credentials_attestation_hash_length_check
    CHECK (attestation_object_hash IS NULL OR length(attestation_object_hash) >= 32)
);

CREATE INDEX webauthn_credentials_user_application_idx
ON webauthn_credentials (user_id, application_id);

CREATE TRIGGER webauthn_credentials_set_updated_at
BEFORE UPDATE ON webauthn_credentials
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_mfa_factor_id uuid NOT NULL,
  application_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash bytea NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT recovery_codes_factor_application_fk
    FOREIGN KEY (user_mfa_factor_id, application_id)
    REFERENCES user_mfa_factors(id, application_id)
    ON DELETE CASCADE,
  CONSTRAINT recovery_codes_code_hash_length_check
    CHECK (length(code_hash) >= 32),
  CONSTRAINT recovery_codes_factor_hash_unique UNIQUE (user_mfa_factor_id, code_hash)
);

CREATE INDEX recovery_codes_active_idx
ON recovery_codes (user_mfa_factor_id)
WHERE used_at IS NULL;

CREATE TABLE devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  application_client_id uuid,
  device_identifier_hash bytea NOT NULL,
  device_name text,
  device_type text NOT NULL DEFAULT 'unknown',
  operating_system text,
  browser text,
  trusted boolean NOT NULL DEFAULT false,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT devices_id_application_id_unique UNIQUE (id, application_id),
  CONSTRAINT devices_client_application_fk
    FOREIGN KEY (application_client_id, application_id)
    REFERENCES application_clients(id, application_id),
  CONSTRAINT devices_identifier_hash_length_check
    CHECK (length(device_identifier_hash) >= 32),
  CONSTRAINT devices_user_application_identifier_unique
    UNIQUE (user_id, application_id, device_identifier_hash),
  CONSTRAINT devices_type_check
    CHECK (device_type IN ('desktop', 'mobile', 'tablet', 'server', 'unknown'))
);

CREATE INDEX devices_user_application_last_seen_idx
ON devices (user_id, application_id, last_seen_at DESC);

CREATE TRIGGER devices_set_updated_at
BEFORE UPDATE ON devices
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE user_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  tenant_id uuid,
  application_client_id uuid,
  device_id uuid,
  status text NOT NULL DEFAULT 'active',
  auth_method text NOT NULL DEFAULT 'password',
  authentication_level text NOT NULL DEFAULT 'single_factor',
  ip_address inet,
  user_agent text,
  auth_context jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  authenticated_at timestamptz NOT NULL DEFAULT now(),
  mfa_completed_at timestamptz,
  reauthenticated_at timestamptz,
  last_active_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_reason text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_sessions_id_application_id_unique UNIQUE (id, application_id),
  CONSTRAINT user_sessions_tenant_application_fk
    FOREIGN KEY (tenant_id, application_id)
    REFERENCES tenants(id, application_id),
  CONSTRAINT user_sessions_client_application_fk
    FOREIGN KEY (application_client_id, application_id)
    REFERENCES application_clients(id, application_id),
  CONSTRAINT user_sessions_device_application_fk
    FOREIGN KEY (device_id, application_id)
    REFERENCES devices(id, application_id),
  CONSTRAINT user_sessions_status_check
    CHECK (status IN ('active', 'revoked', 'expired', 'replaced')),
  CONSTRAINT user_sessions_auth_method_check
    CHECK (auth_method IN ('password', 'magic_link', 'email_otp', 'oauth', 'saml', 'webauthn', 'api_key')),
  CONSTRAINT user_sessions_authentication_level_check
    CHECK (authentication_level IN ('single_factor', 'multi_factor', 'step_up')),
  CONSTRAINT user_sessions_expires_at_check
    CHECK (expires_at > created_at),
  CONSTRAINT user_sessions_authenticated_at_check
    CHECK (authenticated_at >= created_at),
  CONSTRAINT user_sessions_mfa_completed_at_check
    CHECK (mfa_completed_at IS NULL OR mfa_completed_at >= authenticated_at),
  CONSTRAINT user_sessions_multi_factor_check
    CHECK (authentication_level <> 'multi_factor' OR mfa_completed_at IS NOT NULL),
  CONSTRAINT user_sessions_reauthenticated_at_check
    CHECK (reauthenticated_at IS NULL OR reauthenticated_at >= authenticated_at),
  CONSTRAINT user_sessions_revoked_at_check
    CHECK (status NOT IN ('revoked', 'replaced') OR revoked_at IS NOT NULL),
  CONSTRAINT user_sessions_auth_context_object_check
    CHECK (jsonb_typeof(auth_context) = 'object')
);

CREATE INDEX user_sessions_active_user_application_idx
ON user_sessions (user_id, application_id, last_active_at DESC)
WHERE status = 'active';

CREATE INDEX user_sessions_application_tenant_idx
ON user_sessions (application_id, tenant_id, created_at DESC);

CREATE INDEX user_sessions_device_id_idx ON user_sessions (device_id);

CREATE TRIGGER user_sessions_set_updated_at
BEFORE UPDATE ON user_sessions
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE session_auth_factors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL,
  application_id uuid NOT NULL,
  user_mfa_factor_id uuid,
  auth_challenge_id uuid,
  factor_type text NOT NULL,
  verification_method text NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT now(),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT session_auth_factors_session_application_fk
    FOREIGN KEY (session_id, application_id)
    REFERENCES user_sessions(id, application_id)
    ON DELETE CASCADE,
  CONSTRAINT session_auth_factors_mfa_factor_application_fk
    FOREIGN KEY (user_mfa_factor_id, application_id)
    REFERENCES user_mfa_factors(id, application_id)
    ON DELETE SET NULL (user_mfa_factor_id),
  CONSTRAINT session_auth_factors_challenge_application_fk
    FOREIGN KEY (auth_challenge_id, application_id)
    REFERENCES auth_challenges(id, application_id)
    ON DELETE SET NULL (auth_challenge_id),
  CONSTRAINT session_auth_factors_type_check
    CHECK (factor_type IN ('totp', 'webauthn', 'sms', 'email', 'recovery_codes')),
  CONSTRAINT session_auth_factors_method_check
    CHECK (verification_method IN ('totp_code', 'passkey_assertion', 'sms_otp', 'email_otp', 'recovery_code')),
  CONSTRAINT session_auth_factors_metadata_object_check
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX session_auth_factors_session_id_idx
ON session_auth_factors (session_id);

CREATE INDEX session_auth_factors_mfa_factor_idx
ON session_auth_factors (user_mfa_factor_id, verified_at DESC);

CREATE TABLE refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES user_sessions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  token_family uuid NOT NULL,
  token_hash bytea NOT NULL UNIQUE,
  previous_token_id uuid REFERENCES refresh_tokens(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'active',
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  rotated_at timestamptz,
  revoked_at timestamptz,
  reuse_detected_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT refresh_tokens_hash_length_check
    CHECK (length(token_hash) >= 32),
  CONSTRAINT refresh_tokens_status_check
    CHECK (status IN ('active', 'rotated', 'revoked', 'reused', 'expired')),
  CONSTRAINT refresh_tokens_expires_at_check
    CHECK (expires_at > issued_at),
  CONSTRAINT refresh_tokens_rotated_at_check
    CHECK (status <> 'rotated' OR rotated_at IS NOT NULL),
  CONSTRAINT refresh_tokens_revoked_at_check
    CHECK (status <> 'revoked' OR revoked_at IS NOT NULL),
  CONSTRAINT refresh_tokens_reuse_detected_at_check
    CHECK (status <> 'reused' OR reuse_detected_at IS NOT NULL)
);

CREATE INDEX refresh_tokens_active_session_idx
ON refresh_tokens (session_id, expires_at)
WHERE status = 'active';

CREATE INDEX refresh_tokens_family_idx
ON refresh_tokens (token_family, issued_at);

CREATE TRIGGER refresh_tokens_set_updated_at
BEFORE UPDATE ON refresh_tokens
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE persisted_access_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid REFERENCES user_sessions(id) ON DELETE CASCADE,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE,
  scopes text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL DEFAULT 'active',
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT persisted_access_tokens_hash_length_check
    CHECK (length(token_hash) >= 32),
  CONSTRAINT persisted_access_tokens_status_check
    CHECK (status IN ('active', 'revoked', 'expired')),
  CONSTRAINT persisted_access_tokens_expires_at_check
    CHECK (expires_at > created_at),
  CONSTRAINT persisted_access_tokens_revoked_at_check
    CHECK (status <> 'revoked' OR revoked_at IS NOT NULL)
);

CREATE INDEX persisted_access_tokens_active_lookup_idx
ON persisted_access_tokens (application_id, expires_at)
WHERE status = 'active';

CREATE TRIGGER persisted_access_tokens_set_updated_at
BEFORE UPDATE ON persisted_access_tokens
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE rate_limit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  tenant_id uuid,
  rate_limit_policy_id uuid,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  session_id uuid,
  device_id uuid,
  api_key_id uuid,
  action text NOT NULL,
  subject_type text NOT NULL,
  subject_hash bytea NOT NULL,
  ip_address inet,
  outcome text NOT NULL,
  request_count integer,
  remaining_count integer,
  reset_at timestamptz,
  blocked_until timestamptz,
  request_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rate_limit_events_tenant_application_fk
    FOREIGN KEY (tenant_id, application_id)
    REFERENCES tenants(id, application_id),
  CONSTRAINT rate_limit_events_policy_application_fk
    FOREIGN KEY (rate_limit_policy_id, application_id)
    REFERENCES rate_limit_policies(id, application_id)
    ON DELETE SET NULL (rate_limit_policy_id),
  CONSTRAINT rate_limit_events_session_application_fk
    FOREIGN KEY (session_id, application_id)
    REFERENCES user_sessions(id, application_id)
    ON DELETE SET NULL (session_id),
  CONSTRAINT rate_limit_events_device_application_fk
    FOREIGN KEY (device_id, application_id)
    REFERENCES devices(id, application_id)
    ON DELETE SET NULL (device_id),
  CONSTRAINT rate_limit_events_api_key_application_fk
    FOREIGN KEY (api_key_id, application_id)
    REFERENCES api_keys(id, application_id)
    ON DELETE SET NULL (api_key_id),
  CONSTRAINT rate_limit_events_action_check
    CHECK (action ~ '^[a-z][a-z0-9_.:-]*$'),
  CONSTRAINT rate_limit_events_subject_type_check
    CHECK (subject_type IN ('global', 'tenant', 'ip', 'identifier', 'user', 'session', 'device', 'api_key')),
  CONSTRAINT rate_limit_events_subject_hash_length_check
    CHECK (length(subject_hash) >= 32),
  CONSTRAINT rate_limit_events_outcome_check
    CHECK (outcome IN ('allowed', 'limited', 'blocked')),
  CONSTRAINT rate_limit_events_request_count_check
    CHECK (request_count IS NULL OR request_count >= 0),
  CONSTRAINT rate_limit_events_remaining_count_check
    CHECK (remaining_count IS NULL OR remaining_count >= 0),
  CONSTRAINT rate_limit_events_metadata_object_check
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX rate_limit_events_action_time_idx
ON rate_limit_events (application_id, action, created_at DESC);

CREATE INDEX rate_limit_events_subject_time_idx
ON rate_limit_events (application_id, subject_type, subject_hash, created_at DESC);

CREATE INDEX rate_limit_events_outcome_time_idx
ON rate_limit_events (application_id, outcome, created_at DESC);

CREATE INDEX rate_limit_events_user_time_idx
ON rate_limit_events (user_id, created_at DESC);

CREATE TABLE permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT permissions_id_application_id_unique UNIQUE (id, application_id),
  CONSTRAINT permissions_application_name_unique UNIQUE (application_id, name),
  CONSTRAINT permissions_name_check
    CHECK (name ~ '^[a-z][a-z0-9_.:-]*$')
);

CREATE INDEX permissions_application_id_idx ON permissions (application_id);

CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  tenant_id uuid,
  name text NOT NULL,
  slug citext NOT NULL,
  description text,
  is_system boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT roles_id_application_id_unique UNIQUE (id, application_id),
  CONSTRAINT roles_tenant_application_fk
    FOREIGN KEY (tenant_id, application_id)
    REFERENCES tenants(id, application_id),
  CONSTRAINT roles_slug_check
    CHECK (slug::text ~ '^[a-z0-9][a-z0-9_-]*$'),
  CONSTRAINT roles_status_check
    CHECK (status IN ('active', 'disabled', 'deleted'))
);

CREATE UNIQUE INDEX roles_application_slug_idx
ON roles (application_id, slug)
WHERE tenant_id IS NULL;

CREATE UNIQUE INDEX roles_tenant_slug_idx
ON roles (application_id, tenant_id, slug)
WHERE tenant_id IS NOT NULL;

CREATE INDEX roles_application_tenant_idx
ON roles (application_id, tenant_id);

CREATE TRIGGER roles_set_updated_at
BEFORE UPDATE ON roles
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE role_permissions (
  role_id uuid NOT NULL,
  application_id uuid NOT NULL,
  permission_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (role_id, permission_id),
  CONSTRAINT role_permissions_role_application_fk
    FOREIGN KEY (role_id, application_id)
    REFERENCES roles(id, application_id)
    ON DELETE CASCADE,
  CONSTRAINT role_permissions_permission_application_fk
    FOREIGN KEY (permission_id, application_id)
    REFERENCES permissions(id, application_id)
    ON DELETE CASCADE
);

CREATE INDEX role_permissions_permission_id_idx
ON role_permissions (permission_id);

CREATE TABLE user_role_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id uuid NOT NULL,
  application_id uuid NOT NULL,
  tenant_id uuid,
  granted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT user_role_assignments_role_application_fk
    FOREIGN KEY (role_id, application_id)
    REFERENCES roles(id, application_id)
    ON DELETE CASCADE,
  CONSTRAINT user_role_assignments_tenant_application_fk
    FOREIGN KEY (tenant_id, application_id)
    REFERENCES tenants(id, application_id),
  CONSTRAINT user_role_assignments_revoked_at_check
    CHECK (revoked_at IS NULL OR revoked_at >= granted_at),
  CONSTRAINT user_role_assignments_metadata_object_check
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE UNIQUE INDEX user_role_assignments_active_application_idx
ON user_role_assignments (application_id, user_id, role_id)
WHERE tenant_id IS NULL AND revoked_at IS NULL;

CREATE UNIQUE INDEX user_role_assignments_active_tenant_idx
ON user_role_assignments (application_id, tenant_id, user_id, role_id)
WHERE tenant_id IS NOT NULL AND revoked_at IS NULL;

CREATE INDEX user_role_assignments_user_application_idx
ON user_role_assignments (user_id, application_id);

CREATE TABLE security_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  tenant_id uuid,
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  target_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  session_id uuid REFERENCES user_sessions(id) ON DELETE SET NULL,
  device_id uuid REFERENCES devices(id) ON DELETE SET NULL,
  event_type text NOT NULL,
  outcome text NOT NULL,
  attempted_identifier citext,
  ip_address inet,
  user_agent text,
  request_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT security_events_tenant_application_fk
    FOREIGN KEY (tenant_id, application_id)
    REFERENCES tenants(id, application_id),
  CONSTRAINT security_events_outcome_check
    CHECK (outcome IN ('success', 'failure', 'denied', 'error')),
  CONSTRAINT security_events_event_type_check
    CHECK (event_type ~ '^[a-z][a-z0-9_.:-]*$'),
  CONSTRAINT security_events_metadata_object_check
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX security_events_actor_user_time_idx
ON security_events (actor_user_id, created_at DESC);

CREATE INDEX security_events_target_user_time_idx
ON security_events (target_user_id, created_at DESC);

CREATE INDEX security_events_identifier_time_idx
ON security_events (attempted_identifier, created_at DESC);

CREATE INDEX security_events_type_time_idx
ON security_events (event_type, created_at DESC);

CREATE INDEX security_events_application_time_idx
ON security_events (application_id, created_at DESC);

CREATE INDEX security_events_request_id_idx
ON security_events (request_id);

CREATE TRIGGER security_events_no_update
BEFORE UPDATE ON security_events
FOR EACH ROW EXECUTE FUNCTION prevent_security_event_mutation();

CREATE TRIGGER security_events_no_delete
BEFORE DELETE ON security_events
FOR EACH ROW EXECUTE FUNCTION prevent_security_event_mutation();

CREATE TABLE app_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid REFERENCES applications(id) ON DELETE CASCADE,
  key text NOT NULL,
  value jsonb NOT NULL,
  encrypted_value bytea,
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_settings_key_check
    CHECK (key ~ '^[a-z][a-z0-9_.:-]*$')
);

CREATE UNIQUE INDEX app_settings_global_key_idx
ON app_settings (key)
WHERE application_id IS NULL;

CREATE UNIQUE INDEX app_settings_application_key_idx
ON app_settings (application_id, key)
WHERE application_id IS NOT NULL;

CREATE TRIGGER app_settings_set_updated_at
BEFORE UPDATE ON app_settings
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Behavioral rules that must be enforced by application code in transactions:
--
-- 1. Password reuse:
--    Fetch the last auth_policies.password_history_count hashes for the user and
--    verify the candidate password against each stored hash with the password
--    library. Do not compare a newly generated hash to historical hashes.
--
-- 2. Max sessions:
--    Enforce per user/application inside one transaction. Lock the effective
--    auth_policies row and the active user_sessions rows with SELECT ... FOR
--    UPDATE, then revoke or reject before inserting a new active session.
--
-- 3. One-time challenge consumption:
--    Consume challenges atomically:
--    UPDATE auth_challenges
--       SET used_at = now()
--     WHERE id = $1
--       AND token_hash = $2
--       AND used_at IS NULL
--       AND expires_at > now()
--     RETURNING *;
--
-- 4. Refresh-token rotation:
--    Rotate refresh tokens in one transaction. Mark the old token rotated, insert
--    the new token with the same token_family, and if a rotated/revoked token is
--    presented later, mark the family reused and revoke all active family tokens.
--
-- 5. Password changes:
--    Lock user_passwords for the user before updating the current password,
--    append the old hash to user_password_history, revoke existing sessions as
--    policy requires, and write a security_events row.
--
-- 6. Audit:
--    Insert security_events for successful and failed security-sensitive actions,
--    including attempts where no user exists. Use attempted_identifier for those
--    failures and avoid embedding raw secrets or tokens in metadata.
--
-- 7. Email delivery:
--    For magic links and email OTP, create auth_challenges with hashed tokens,
--    then create email_deliveries rows for each send attempt. Store provider
--    message ids and delivery status, but never store the raw link or OTP.
--
-- 8. Profile requirements:
--    Use auth_policies.phone_number_required for the common phone-number gate
--    and profile_field_requirements for app/tenant-specific required fields.
--    Enforce required fields before the configured collection_stage completes.
--
-- 9. Rate limiting:
--    Evaluate rate_limit_policies by application, tenant, action, and subject.
--    Update rate_limit_buckets atomically with SELECT ... FOR UPDATE or an
--    equivalent upsert, and write rate_limit_events for allowed and blocked
--    attempts using hashed subject keys.
