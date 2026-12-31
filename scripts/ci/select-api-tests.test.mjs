import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { selectApiTests } from "./select-api-tests.mjs";
import { apiMatrix } from "./select-images.mjs";

const API = "apps/api/fastapi";
const SHARDED = /sharded run instead/u;

/** A small API tree: hr imports auth, billing imports hr, stores is isolated. */
function tree() {
  const root = mkdtempSync(join(tmpdir(), "select-api-tests-"));
  const files = {
    "src/auth/service.py": "x = 1\n",
    "src/hr/service.py": "from src.auth.service import x\n",
    "src/billing/service.py": "from src.hr.service import x\n",
    "src/stores/service.py": "x = 1\n",
    "src/orphan/service.py": "x = 1\n",
    "tests/conftest.py": "",
    "tests/auth/test_a.py": "from src.auth.service import x\n",
    "tests/hr/test_h.py": "from src.hr.service import x\n",
    "tests/billing/test_b.py": "from src.billing.service import x\n",
    "tests/stores/test_s.py": "from src.stores.service import x\n",
    "tests/test_stores_flat.py": "from src.stores.service import x\n",
    "tests/test_guard.py": "import os\n",
    "tests/test_api_fuzz.py": "from src.main import app\n",
  };
  for (const [path, body] of Object.entries(files)) {
    const full = join(root, API, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, body);
  }
  return root;
}

const run = (paths, options = {}, extra = {}) => {
  const root = tree();
  for (const [path, body] of Object.entries(extra))
    writeFileSync(join(root, API, path), body);
  try {
    return selectApiTests(
      paths.map((p) => `${API}/${p}`),
      { root, ...options }
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

test("an isolated domain runs its tests plus the guard tests", () => {
  const result = run(["src/stores/service.py"]);
  assert.deepEqual(result.targets, [
    "tests/stores",
    "tests/test_guard.py",
    "tests/test_stores_flat.py",
  ]);
  assert.equal(result.fuzz, false);
});

test("a change reaches the domains that import it, transitively", () => {
  const result = run(["src/hr/service.py"]);
  assert.deepEqual(result.targets, [
    "tests/billing",
    "tests/hr",
    "tests/test_guard.py",
  ]);
});

test("a domain no test reaches runs everything", () => {
  assert.equal(run(["src/orphan/service.py"]).targets, null);
});

test("shared modules, conftest, migrations and other code run everything", () => {
  for (const path of [
    "src/models.py",
    "tests/conftest.py",
    "alembic/versions/x.py",
    "pyproject.toml",
    "../../../apps/web/gms/src/a.ts",
    "../../../scripts/ci/select-images.mjs",
  ])
    assert.equal(run([path]).targets, null, path);
});

test("a changed test file runs its directory; documentation never widens", () => {
  const result = run(["tests/stores/test_s.py", "README.md"]);
  assert.ok(result.targets.includes("tests/stores"));
  assert.equal(run(["README.md"]).targets, null);
});

test("routes, schemas and migrations keep the fuzz entry", () => {
  assert.equal(run(["src/stores/router.py"]).fuzz, true);
  assert.equal(run(["src/stores/schemas.py"]).fuzz, true);
  assert.equal(run(["src/stores/service.py"]).fuzz, false);
});

test("an unsafe path never reaches the target list", () => {
  assert.equal(run(["tests/st ores/test_x.py"]).targets, null);
});

test("the full matrix is eight shards plus the fuzz entry", () => {
  for (const matrix of [apiMatrix("", true), apiMatrix("", false)]) {
    assert.deepEqual(
      matrix.map((leg) => leg.id),
      [...Array.from({ length: 8 }, (_, i) => `shard-${i + 1}`), "fuzz"]
    );
    assert.equal(matrix[7].pytest, "-m 'not fuzz' --shard 8/8");
    assert.equal(matrix[8].pytest, "-m fuzz");
  }
});

test("a narrowed matrix is shard 1 with the fuzz leg only when asked", () => {
  assert.deepEqual(
    apiMatrix("tests/hr", false).map((leg) => leg.id),
    ["shard-1"]
  );
  assert.deepEqual(
    apiMatrix("tests/hr", true).map((leg) => leg.id),
    ["shard-1", "fuzz"]
  );
});

test("a selection with too many tests in few files runs the full suite", () => {
  // Two of the fixture's six test files, holding more than one job can run.
  const result = run(
    ["src/stores/service.py"],
    {},
    {
      "tests/stores/test_s.py": `from src.stores.service import x\n${"def test_a():\n    pass\n".repeat(1500)}`,
      "tests/test_stores_flat.py": `from src.stores.service import x\n${"async def test_b():\n    pass\n".repeat(501)}`,
    }
  );
  assert.equal(result.targets, null);
  assert.equal(result.fuzz, true);
  assert.match(result.reason, SHARDED);
  assert.deepEqual(
    apiMatrix("", true)
      .filter((leg) => leg.id !== "fuzz")
      .map((leg) => leg.pytest),
    Array.from({ length: 8 }, (_, i) => `-m 'not fuzz' --shard ${i + 1}/8`)
  );
});

test("a selection within the budget stays in one job", () => {
  const result = run(
    ["src/stores/service.py"],
    {},
    {
      "tests/stores/test_s.py": `from src.stores.service import x\n${"def test_a():\n    pass\n".repeat(2000)}`,
    }
  );
  assert.notEqual(result.targets, null);
});
