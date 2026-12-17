# Certificates

Public CA certificates only. Never put a private key or any secret in this folder.

| File                        | What                                                                                                            | SHA-256 fingerprint                                                                               |
| --------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `supabase-root-2021-ca.crt` | Supabase Root 2021 CA (self-signed, valid until 26 Apr 2031). Signs the TLS certificates of Supabase databases. | `80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA` |

The API and worker verify the database's certificate against it (`sslmode=verify-full&sslrootcert=…`
in `DATABASE_URL`, see `docs/staging-runbook.md`). Check that it matches the certificate from your
own project (Supabase Dashboard > Database > Settings > SSL Configuration > Download certificate):

```sh
openssl x509 -in <downloaded file> -noout -fingerprint -sha256
```

The fingerprint must equal the one above. If Supabase rotates its CA, replace the file in a pull request.
