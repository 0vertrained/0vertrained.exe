-- Connections started in the iPhone app finish with the athlete's own session.
--
-- The app signs in to Oura, WHOOP or Strava inside a system authentication
-- session that can't carry the athlete's session or the web binding cookie.
-- So a state the app starts is marked native (client = 'native'), and its
-- callback doesn't link. The callback keeps the provider's authorization code
-- on the state row, encrypted with TOKEN_ENCRYPTION_KEY (AES-256-GCM, like the
-- stored tokens), for ten minutes, with the SHA-256 hash of a one-time token it
-- hands to the app. The app then posts the state and the token to
-- /api/<provider>/confirm with its session, which deletes the row and links
-- only for the athlete who started the connection
-- (netlify/functions/_native-oauth.js).
--
-- The token reaches the app over the ovt-provider custom URL scheme, which any
-- other app on the same iPhone can also register. So this stops a link sent
-- to an athlete with nothing installed, but not a malicious app on the
-- athlete's own device, which can pass the token to whoever started the
-- connection. The remaining defence is that a provider account links to one
-- 0VERTRAINED account (refuseProviderAccountLink in _provider-standard.js);
-- a provider account linked nowhere yet still links to the starter. The
-- complete fix is an https callback on an Associated Domain
-- (ASWebAuthenticationSession.Callback.https, iOS 17.4+), the recommended
-- next step. See docs/provider-integration.md.
--
-- A connection naming a provider account another account here holds checks
-- the holder's link with the holder's own token refresh, and releases the
-- link when Oura or WHOOP says its grant is gone. Their refresh tokens are
-- single-use, so the provider also refuses the second of two refreshes of one
-- link at once, and that refusal mustn't release a live link. So a refresh
-- takes the link's refresh lease before it spends the refresh token:
-- connected_accounts.refresh_started_at, written only while it is null or
-- older than REFRESH_LEASE_MS (two minutes, longer than any function runs),
-- and cleared when the refresh saves or gives up (claimTokenRefresh in
-- netlify/functions/_provider-standard.js). One refresh at a time spends a
-- link's token, and a refusal under the lease proves the link dead.
--
-- Apply before deploying the functions that use it. Until then, web
-- connections work as before, connections started in the app can't start,
-- and Oura and WHOOP refreshes run without the lease, so a connection never
-- releases a link another account holds.
begin;

alter table public.provider_oauth_state
  add column if not exists client text not null default 'web',
  add column if not exists code_ciphertext text,
  add column if not exists granted_scope text,
  add column if not exists confirm_hash text;

alter table public.provider_oauth_state
  drop constraint if exists provider_oauth_state_client_check,
  add constraint provider_oauth_state_client_check
    check (client in ('web', 'native')),
  -- Only a native state holds a code, and never without its token's hash.
  drop constraint if exists provider_oauth_state_held_code_check,
  add constraint provider_oauth_state_held_code_check
    check ((code_ciphertext is null and confirm_hash is null)
        or (client = 'native' and code_ciphertext is not null and confirm_hash is not null));

alter table public.whoop_oauth_state
  add column if not exists client text not null default 'web',
  add column if not exists code_ciphertext text,
  add column if not exists granted_scope text,
  add column if not exists confirm_hash text;

alter table public.whoop_oauth_state
  drop constraint if exists whoop_oauth_state_client_check,
  add constraint whoop_oauth_state_client_check
    check (client in ('web', 'native')),
  drop constraint if exists whoop_oauth_state_held_code_check,
  add constraint whoop_oauth_state_held_code_check
    check ((code_ciphertext is null and confirm_hash is null)
        or (client = 'native' and code_ciphertext is not null and confirm_hash is not null));

-- The refresh lease of an Oura or WHOOP link: when the refresh holding it
-- started, or null when no refresh holds it.
alter table public.connected_accounts
  add column if not exists refresh_started_at timestamptz;

-- Both tables stay server-only: RLS on, no policies, service role only.
alter table public.provider_oauth_state enable row level security;
revoke all on public.provider_oauth_state from anon, authenticated;
grant all on public.provider_oauth_state to service_role;

alter table public.whoop_oauth_state enable row level security;
revoke all on public.whoop_oauth_state from anon, authenticated;
grant all on public.whoop_oauth_state to service_role;

commit;
