# @marketing-os/vault

Encrypted storage for connected-account tokens (Meta, Google, LinkedIn, WhatsApp): envelope
encryption with AES-256-GCM from Node's built-in crypto. Design and rules:
[`docs/decisions/D13-secrets-vault.md`](../../docs/decisions/D13-secrets-vault.md).

```ts
import { createVault } from '@marketing-os/vault';

const vault = createVault({ keyring: config.vaultKeyring, database });

// Inside a request (Owner + requireRecentLogin) or a system job, for the context's business:
const info = await vault.put({ kind: 'meta', provider: 'meta', externalRef: accountId, value });
const token = await vault.get(info.id); // use it right away; never keep, log or return it
await vault.markStatus(info.id, { status: 'needs_reconnect' });
await vault.revoke(info.id);
```

## Master keys

| Where                                     | How                                                                                                                       |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Local                                     | `pnpm vault:keygen` writes `VAULT_MASTER_KEYS` and `VAULT_ACTIVE_KEY_VERSION` into `.env` (never printed)                 |
| CI                                        | A throwaway key is generated in each run (`.github/workflows/ci.yml`)                                                     |
| Staging, production, each client instance | Generate once and paste straight into the platform's secret variables (see below); never reuse a key between environments |

Generating a key for a hosted environment, on your own machine, without saving it anywhere:

```sh
node -e "console.log('v1:' + require('node:crypto').randomBytes(32).toString('base64'))"
```

Paste the output as `VAULT_MASTER_KEYS` (and `VAULT_ACTIVE_KEY_VERSION=v1`) in Render's secret
environment variables, then clear the terminal. Losing every version of a master key makes every
secret it protects unreadable (the Owner then reconnects the accounts), so keep a copy in the
team's password manager.

## Rotating the master key

1. Add the next version to `VAULT_MASTER_KEYS` (keep the old one) and set
   `VAULT_ACTIVE_KEY_VERSION` to it. Locally: `pnpm vault:keygen --new-version`. Restart.
2. Run `pnpm vault:rotate` (on Render: in the API service's shell). It re-wraps data keys only.
3. When it reports `Remaining on older versions: 0`, remove the old version and restart.
