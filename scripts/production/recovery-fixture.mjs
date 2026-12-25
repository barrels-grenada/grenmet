// Test values for point-in-time recovery (#2195), shared by the deploy tests.

import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));

export const RECOVERY_IMAGE = `ghcr.io/barrels-grenada/postgres-walg@sha256:${"c".repeat(64)}`;

/** The six settings for one environment. */
export const recoverySettings = (environment) => ({
  PITR_WALG_GENERATION: "g3",
  PITR_WALG_S3_PREFIX: `s3://test-bucket/${environment}/pitr`,
  PITR_R2_ENDPOINT: `https://${"0".repeat(32)}.r2.cloudflarestorage.com`,
  PITR_R2_ACCESS_KEY_ID: "test-only-pitr-key-id",
  PITR_R2_SECRET_ACCESS_KEY: "test-only-pitr$secret-key",
  PITR_WALG_PGP_PUBLIC_KEY:
    "-----BEGIN PGP PUBLIC KEY BLOCK-----\\n\\nmDMEtest+/=\\n=AbCd\\n-----END PGP PUBLIC KEY BLOCK-----\\n",
});

/**
 * A copy of render-env.py beside a recovery-image.txt with this text. The approved image
 * comes only from that file, so a test gets no other way to set it either.
 */
export function renderScriptApproving(directory, approved) {
  const root = join(directory, "approved");
  const scripts = join(root, "scripts/production");
  mkdirSync(scripts, { recursive: true });
  for (const name of readdirSync(here))
    if (name.endsWith(".py"))
      copyFileSync(join(here, name), join(scripts, name));
  for (const shared of ["infra", "packages"])
    symlinkSync(join(here, "../..", shared), join(root, shared));
  writeFileSync(join(scripts, "recovery-image.txt"), approved);
  return join(scripts, "render-env.py");
}
