import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const file = new URL("./server-check.sh", import.meta.url);
const script = readFileSync(file, "utf8");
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

// Stand-ins for the server's tools. Every log line they give carries a secret.
const LEAK = 'config: failed to load password="short-secret" for jsmith';
const STUBS = {
  sudo: 'while [[ "$1" == -* ]]; do shift; done; [ $# = 0 ] || exec "$@"',
  docker: `case "$*" in
  "ps -aq") echo abc123 ;;
  ps*service=db*) echo stack-db-1 ;;
  "ps -a --format"*) echo stack-db-1 ;;
  logs*) echo 'ERROR: ${LEAK}' ;;
esac`,
  journalctl: `echo '${LEAK}'`,
  apt: "",
  "apt-config": "",
  timedatectl: "",
  systemctl: "",
  ss: "",
  ufw: "",
  iptables: "",
  sshd: "",
  vmstat: "",
};

test("the whole report counts error messages without printing them", () => {
  const bin = mkdtempSync(path.join(tmpdir(), "server-check-"));
  try {
    for (const [name, body] of Object.entries(STUBS)) {
      writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, {
        mode: 0o755,
      });
    }
    const { stdout } = spawnSync("bash", [file.pathname], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    assert.match(stdout, /== END ==/u);
    assert.match(stdout, /ERROR=1/u);
    assert.doesNotMatch(stdout, /short-secret|jsmith/u);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});
