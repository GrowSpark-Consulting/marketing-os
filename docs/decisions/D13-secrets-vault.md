# D13: Encrypted secrets vault

**Status:** Decided, 16 Dec 2026 (day 4, Developer A). Implements Week 1 plan day 4 (vault part),
CLAUDE.md rules 6, 9 and 12 and V1 plan 9.6. Since 14 Dec, clients add no AI key: the vault holds
connected-account tokens only (Meta, Google, LinkedIn, WhatsApp, from Week 2). Our OpenAI key is a
platform environment variable, read only inside packages/ai (day 5).

## Cryptography

Node's built-in `node:crypto` only, standard constructions, nothing home-made
(`packages/vault/src/envelope.ts`).

1. **A new random 32-byte data key per secret**, and a new one each time a value is replaced.
2. The value is encrypted with **AES-256-GCM** under the data key, with a fresh random **12-byte IV**
   and a **16-byte tag**. Decryption passes `authTagLength: 16`, so Node refuses short tags (DEP0182).
3. **Additional authenticated data** = label ‖ business ID ‖ secret ID ‖ kind (NUL-separated; IDs are
   lower-case UUIDs, the kind is checked). A value copied to another row, business or kind fails
   to decrypt.
4. The data key is **wrapped with AES-256-GCM under the active master key**, with its own random IV
   and AAD = label ‖ business ID ‖ secret ID ‖ kind ‖ master key version. Stored layout of
   `wrapped_key`: wrap IV (12) ‖ encrypted data key (32) ‖ tag (16) = 60 bytes.
5. Stored per secret: `ciphertext`, `iv`, `auth_tag`, `wrapped_key`, `key_version`.
6. Data keys and plaintext buffers are zeroed after use (best effort; a JS string cannot be wiped).
   Errors carry a reason (`decrypt_failed`, `unknown_key_version`, `malformed`, `invalid_input`),
   never a value, a key, or the underlying crypto error.

## Master keys

- `VAULT_MASTER_KEYS=v1:<base64>,v2:<base64>` and `VAULT_ACTIVE_KEY_VERSION=v2`, **environment only**
  (the hosting platform's secret variables). A different set per environment (local, staging,
  production) and per client instance. Never in the repository or the database.
- Validated by the Zod config at startup (`packages/core/src/vault-keys.ts`): canonical standard
  base64 of exactly 32 bytes, versions `v1`, `v2`, …, no duplicates, not all zeros, no key reused
  under two versions, active version listed. **The API refuses to start** otherwise; messages name
  the variable and version, never the value. Keys are held as `KeyObject`s, which never print.
- Locally: `pnpm vault:keygen` adds `v1` to `.env` if missing (or `--new-version` adds the next one
  and makes it active). It never prints a key and never overwrites an existing or malformed one.
- Staging, production, clients: generate 32 random bytes once, straight into the platform's secret
  variable (see `packages/vault/README.md`).

## Rotation

1. Add a new version and make it active; restart. New secrets use it; old ones still decrypt.
2. `pnpm vault:rotate`: re-wraps every non-revoked data key under the active version, in batches.
   Only `wrapped_key` and `key_version` change, never the ciphertext, IV or tag. Each update is
   conditional on the row still holding the wrapped key that was read, so a secret replaced or
   revoked meanwhile is never overwritten. Safe to stop and re-run.
3. When it reports `remaining: 0`, remove the old version from `VAULT_MASTER_KEYS`.

## Table `secrets` (business-owned)

`kind` enum (`meta`, `meta_page`, `google`, `linkedin`, `whatsapp`; a new kind is an additive
`ALTER TYPE … ADD VALUE` migration), `provider` (lower-case text, so WhatsApp providers other than Meta fit),
`external_ref` (the provider's account or Page ID), the encrypted columns, `key_version`, `last_four`
(only when the caller asks, only for long printable-ASCII values), `status` (`active`, `expiring`,
`needs_reconnect`, `revoked`), `expires_at`, `last_checked_at`, `revoked_at`.

- **One secret per business + kind + external reference**: storing it again replaces the value (new
  data key) and keeps the secret ID, so later tables can reference it.
- `ON DELETE CASCADE` from the business (D11): a token is useless without its business, and who
  connected what is kept in the activity log. `@@unique([businessId, id])` for later composite
  foreign keys (D12).
- **Revoke = crypto-shredding**: the key material is set to NULL and the row stays as a record
  (`status = revoked`, `revoked_at`). A revoked value can never be decrypted again; storing a new
  value re-activates the row.
- Database CHECKs: while not revoked, all key material is present with exact lengths (IV 12, tag 16,
  wrapped key 60) and a valid version; once revoked, all of it is NULL.

## Who can read the encrypted columns

- **Prisma global omit** on the client: the four encrypted columns are never loaded unless a query
  opts in with `omit: { column: false }` (checked to hold for `include` on relations too).
- **Sealed in the tenant client**: `ctx.db` has no `secret` delegate in its type and refuses the
  Secret model at runtime, directly or through any relation (`include`, `select`, `_count`, relation
  filters, nested writes).
- **`@marketing-os/db/vault-store`** is the only code that reads or writes them. ESLint and the import
  guard allow that subpath in `packages/vault` only. Per-business store operations run through the
  same tenant scoping; rotation is the one cross-business operation and reads wrapped keys only.

## Vault API (`@marketing-os/vault`)

`put`, `get` (decrypts in memory at the moment of use), `rotate` (replace the value of an existing
secret), `revoke`, `markStatus`, `describe`, `list`. They act on the **business of the current
request or job context**; another business's secret is `NOT_FOUND` (rule 4). Return values are
metadata only. No HTTP endpoints this week: Week 2 connect flows call these functions.

**Who may change a secret** (`put`, `rotate`, `revoke`, `markStatus`):

- a user who is the business's **Owner and passed `requireRecentLogin` in this request** (rule 12).
  Week 2 routes declare `...CONNECTED_ACCOUNT_CHANGE` in the route registry; the router refuses to
  start if a `business.owner` route lacks `recentLogin: true`;
- the **system** (jobs and webhooks: token refresh, health checks);
- **never the AI** (V1 plan 9.6, 9.7).

Reading (`get`) is allowed for any actor in the business's context, because requests and jobs need
the token to call the provider.

`onChange` reports every change (no value) for the activity log and the Owners' email alert, which
the plan requires for every add, replace and delete; both are wired on days 5–6.

## Leak protection

Besides key-name redaction (day 1), `scrubSecretValues` removes token-shaped text (Meta `EAA…`,
OpenAI `sk-…`, Clerk `sk_live_…`, Google `ya29.…` / `1//…`, LinkedIn `AQ…`, bearer tokens, token query
parameters, vault key entries) from log messages, string values, error messages and stacks, request
URLs and queries, and Sentry exception messages, breadcrumbs and URLs. Leak tests push real-looking
tokens through the vault and the API middleware and check every log line, response and Sentry
payload.

## Not chosen

- **A cloud KMS** (AWS KMS, GCP KMS) for the master key: not available on Render without another
  cloud account. The envelope format keeps `key_version`, so a KMS-wrapped version can be added later.
- **Allowing the Secret model through `ctx.db` with only the encrypted fields blocked**: more
  surface (select / omit / include on every path). The whole model is sealed instead; metadata is
  read through the vault (`describe`, `list`).
- **`aes256-wrap` (RFC 3394) for the data key**: AES-GCM is used for both layers, so one primitive,
  with AAD binding the wrap to its row and version.
