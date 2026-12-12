import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const PRODUCTION = fileURLToPath(new URL("../production/", import.meta.url));

// The production servers run Python 3.12 and run scripts/production/*.py (and
// backup-gate.py imports restore-drill.py), while the repo develops on 3.14. A
// 3.14-only construct, such as `except A, B:` that a 3.14 formatter produces,
// would break them (#3426). `ast.parse` with feature_version rejects it without
// needing a 3.12 interpreter.
const CHECK = `
import ast, glob, sys
bad = []
for path in sorted(glob.glob(sys.argv[1] + "/*.py")):
    try:
        ast.parse(open(path, encoding="utf-8").read(), path, feature_version=(3, 12))
    except SyntaxError as error:
        bad.append(f"{path}:{error.lineno}: {error.msg}")
print("\\n".join(bad))
sys.exit(1 if bad else 0)
`;

test("scripts/production/*.py parse as Python 3.12", () => {
  const files = readdirSync(PRODUCTION).filter((name) => name.endsWith(".py"));
  assert.ok(files.length > 0, "no scripts/production/*.py files found");
  const run = spawnSync("python3", ["-I", "-c", CHECK, PRODUCTION], {
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test("the check rejects Python 3.14-only syntax", () => {
  const run = spawnSync(
    "python3",
    [
      "-I",
      "-c",
      "import ast,sys\nast.parse('try:\\n  pass\\nexcept A, B:\\n  pass\\n', feature_version=(3, 12))",
    ],
    { encoding: "utf8" }
  );
  assert.notEqual(run.status, 0);
});
