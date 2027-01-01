import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

const barrels = "packages/ui/src/styles/barrels.css";
const gms = "packages/gms/src/styles/foundation.css";
const source = readFileSync(
  new URL(`../../${barrels}`, import.meta.url),
  "utf8"
);

function fixture(t, name) {
  const root = mkdtempSync(join(tmpdir(), "design-system-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = `scripts/design-system/design-system-${name}.mjs`;
  const path = (file) => {
    const target = join(root, file);
    mkdirSync(dirname(target), { recursive: true });
    return target;
  };
  const copy = (file) =>
    copyFileSync(new URL(`../../${file}`, import.meta.url), path(file));
  copy(script);
  return {
    copy,
    path,
    run: () =>
      spawnSync(process.execPath, [join(root, script), "--all"], {
        encoding: "utf8",
      }),
    write: (file, content) => writeFileSync(path(file), content),
  };
}

for (const [label, before, after, diagnostic] of [
  [
    "missing light role",
    "--barrels-color-sun: #ffd02e;",
    "",
    /light .*sun.*missing/iu,
  ],
  [
    "missing dark value",
    "--barrels-color-action: #4d94ff;",
    "",
    /dark .*action.*missing/iu,
  ],
  [
    "wrong value",
    "#5c5c5c",
    "#555555",
    /light .*muted-foreground.*expected #5c5c5c.*#555555/iu,
  ],
  [
    "low text contrast",
    "#c9c9c9",
    "#0d0d0f",
    /dark .*muted-foreground on .*background.*1\.00:1.*4\.5:1/iu,
  ],
  [
    "low focus contrast",
    "focus: #0a66ff",
    "focus: #ffffff",
    /light .*focus on .*background.*1\.00:1.*3:1/iu,
  ],
  [
    "low field contrast",
    "#767676",
    "#ffffff",
    /light .*field-border on .*background.*1\.00:1.*3:1/iu,
  ],
]) {
  test(`contrast reports ${label}`, (t) => {
    const repo = fixture(t, "contrast");
    repo.copy(gms);
    repo.write(barrels, source.replace(before, after));
    const { status, stdout, stderr } = repo.run();
    assert.equal(status, 1, stdout + stderr);
    assert.match(stdout + stderr, diagnostic);
  });
}

test("audit reports Barrels colour literals without reporting issue numbers", (t) => {
  const repo = fixture(t, "audit");
  const apps =
    "gaa-admin admin auth cap docs elections events bookings account gmsdash mbia signal gms";
  for (const app of apps.split(" ")) {
    repo.path(`apps/web/${app}/fixture.css`);
  }
  repo.path("packages/ui/fixture.css");
  repo.write(
    "apps/web/barrels/style.css",
    "/* See #2633. */\na { color: #123; background: #12345678; }\nb {color: #1234;}\n"
  );
  repo.write(
    "apps/web/barrels/index.html",
    '<a href="#2633">See #2633</a><svg fill="#123456"></svg>'
  );
  repo.write("apps/web/barrels/icon.mjs", "// #2633\nconst fill = '#abcdef';");
  const { status, stdout, stderr } = repo.run();
  assert.equal(status, 0, stderr);
  assert.ok(stdout.includes("- barrels: colors 5\n"));
  assert.ok(!stdout.includes("#2633"));
  for (const color of ["#123", "#1234", "#123456", "#12345678", "#abcdef"]) {
    assert.ok(stdout.includes(` ${color}\n`), color);
  }
});

test("contrast checks both Barrels themes and the five GMS warning levels", (t) => {
  const repo = fixture(t, "contrast");
  repo.copy(gms);
  repo.write(barrels, source);
  const { status, stdout, stderr } = repo.run();
  assert.equal(status, 0, stdout + stderr);
  assert.equal(stdout.match(/^PASS Barrels light /gmu)?.length, 27);
  assert.equal(stdout.match(/^PASS Barrels dark /gmu)?.length, 27);
  assert.equal(
    stdout.match(/^PASS (?:green|yellow|amber|red|grey):/gmu)?.length,
    5
  );
});
