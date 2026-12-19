# CAP signing key: generate, store, rotate

**Status:** Active runbook; signing is off until the keys below are set
**Last updated:** 2026-12-19
**Owner:** Barrels Grenada engineering for the code; GMS owns the certificate and publishes its fingerprint.
**Decision:** [ADR-0089](../adr/0089-cap-xml-signing.md), #914. Owner decision of 17 Dec 2026: sign CAP with a
self-signed GMS key now and publish its fingerprint; move to a CA document-signing certificate later.

Signing is off until both settings below are set. With either missing, alerts publish unsigned and the API logs
`CAP signing is not configured; publishing unsigned` (warnings are never blocked by a missing key).

## Settings (owner provisions; never commit, never in `.env` files in the repo)

| Setting               | Holds                                                                 | Secret |
| --------------------- | --------------------------------------------------------------------- | ------ |
| `CAP_SIGNING_KEY`     | Private key, PKCS8 PEM text (preferred) or a path to the file         | yes    |
| `CAP_SIGNING_CERT`    | Certificate PEM text or a path to the file                            | no     |
| `CAP_SIGNING_KEY_REF` | Label recorded on each signed snapshot, for example `gms-cap-2026-12` | no     |

They go in the GitHub Environment for staging or production (rendered by `scripts/production/render-env.py`).
Use a separate key and certificate for staging; receivers must never trust the staging certificate. Changing a
PEM-text value needs the api and worker containers recreated.

## Generate the production key (owner, on a trusted machine, outside the repository)

```bash
umask 077
mkdir -p ~/cap-signing && cd ~/cap-signing
openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 365 \
  -keyout cap-signing.key -out cap-signing.crt \
  -subj "/O=Grenada Meteorological Service/CN=GMS CAP signing" \
  -addext "keyUsage=critical,digitalSignature,nonRepudiation"
openssl x509 -in cap-signing.crt -noout -fingerprint -sha256 -enddate
```

1. Store the contents of `cap-signing.key` as the `CAP_SIGNING_KEY` secret and `cap-signing.crt` as
   `CAP_SIGNING_CERT`, then delete the local key file.
2. Publish the certificate and the SHA-256 fingerprint on a stable GMS page, so receivers can pin them.
3. Put a reminder 30 days before the `enddate` printed above to rotate.

For local development only, `apps/api/fastapi/scripts/generate_cap_signing_key.py --out <dir outside repo>`
makes a throwaway pair (refuses to write inside the repository or overwrite files).

## What is signed

Enveloped XML-DSig (CAP 1.2 section 3.3.2.1), through `signxml`: exclusive canonicalisation (C14N), RSA with
SHA-256, certificate embedded. The signature is verified right after signing. Receivers verify against the
pinned certificate, not the embedded one alone.

## Rotation and compromise

See ADR-0089 (Key custody and rotation). Issue the new pair, publish the new certificate beside the old, switch
the secrets, change `CAP_SIGNING_KEY_REF`, recreate api and worker. On compromise, switch at once and tell the
verifying parties directly.
