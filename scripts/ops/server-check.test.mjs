import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

const script = readFileSync(
  new URL("./server-check.sh", import.meta.url),
  "utf8",
);
const MASK = /^mask\(\) \{\n[\s\S]*?^\}$/mu.exec(script)?.[0];

const mask = (input) =>
  spawnSync("bash", ["-c", `${MASK}\nmask`], {
    input,
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
  }).stdout;

test("the report hides addresses, e-mails, URL logins and long tokens", () => {
  const token = `ghp_${"a1".repeat(20)}`;
  assert.equal(
    mask(`10.1.2.3 100.79.1.1 8.8.8.8 a@example.com ${token}\n`),
    "<private-ip> <tailnet-ip> <public-ip> <email> ghp_<long>\n",
  );
  assert.equal(
    mask("postgres://user:pw@db/x fd7a:115c:a1e0::1\n"),
    "postgres://***@db/x <ip6>\n",
  );
});

test("the report keeps what it is read for", () => {
  const kept =
    "0.0.0.0:443 127.0.0.1:8080 12:00:00 grenmet-backup@staging.timer grenmet-traefik-socket-proxy-1\n";
  assert.equal(mask(kept), kept);
});
