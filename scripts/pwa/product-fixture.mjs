// What the tests of scripts/product share: a small repository with the files the
// commands read or edit.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  globSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readOptions } from "../product/new-product.mjs";

export const API = "apps/api/fastapi";
export const repo = fileURLToPath(new URL("../../", import.meta.url));

const ARGS = ["trial", "--port", "3099", "--title", "Trial Product"];
const SHARED = [
  ".gitignore",
  "infra/docker/docker-compose.deploy.yml",
  "infra/docker/production.env",
  "infra/docker/staging.env",
  "package.json",
  "AGENTS.md",
  "README.md",
  "docs/ports.md",
  "docs/env.md",
  "docs/portfolio/repository-delivery-map.md",
  ".devcontainer/devcontainer.json",
  ".devcontainer/dependency-volumes.txt",
  "scripts/monitoring/contract-checks.json",
  "apps/web/auth/src/components/front-door-apps.tsx",
  `${API}/module-tiers.json`,
  `${API}/tests/auth/test_public_client_email_code_switch.py`,
  ...globSync(
    [
      "apps/web/*/Dockerfile",
      `${API}/src/{domains,main,model_registry,module_layers}.py`,
      `${API}/src/{auth,organisations,utils}/*.py`,
      `${API}/src/**/register.py`,
      `${API}/alembic/versions/*.py`,
    ],
    { cwd: repo }
  ),
];

/** The files the commands read or edit, as a repository of their own. */
export function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "new-product-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  for (const path of new Set(SHARED)) {
    cpSync(join(repo, path), join(root, path));
  }
  for (const folder of ["src", "public/_headers", "public/sw.js"]) {
    const path = join("apps/pwa/carpark", folder);
    cpSync(join(repo, path), join(root, path), { recursive: true });
  }
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  // Its own origin, so that the removal can fetch dev.
  git(root, "remote", "add", "origin", root);
  git(root, "update-ref", "refs/heads/dev", "HEAD");
  return root;
}

/** Every file with its contents, to compare before and after. */
export function contents(root) {
  return new Map(
    // `**` leaves out folders whose name starts with a dot.
    globSync(["**/*", ".devcontainer/*"], { cwd: root, exclude: [".git"] })
      .filter((path) => statSync(join(root, path)).isFile())
      .sort()
      .map((path) => [path, readFileSync(join(root, path)).toString("base64")])
  );
}

export const plan = (root, extra = []) =>
  readOptions([...ARGS, "--root", root, ...extra]);

export function git(root, ...args) {
  const result = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd: root, encoding: "utf8" }
  );
  assert.equal(result.status, 0, result.stderr);
}
