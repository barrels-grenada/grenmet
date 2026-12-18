import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const adminUrl = process.env.STORAGE_TEST_POSTGRES_URL;
const hasPsql = spawnSync("psql", ["--version"]).status === 0;
const required = process.env.RUNTIME_ROLE_TEST_REQUIRED === "true";
const script = fileURLToPath(
  new URL("../../infra/postgres/grant-wxproducts-runtime.sh", import.meta.url)
);
const scriptText = readFileSync(script, "utf8");
const shellValue = (name) =>
  new RegExp(`^${name}="([^"]+)"`, "mu").exec(scriptText)[1];
const trailTables = shellValue("WX_TRAIL_TABLES").split(" ");
const versionTable = shellValue("WX_VERSION_TABLE");
const legacyVersionTable = shellValue("WX_LEGACY_VERSION_TABLE");
const MUST_BE_OWNER = /must be owner|permission denied/u;

// Uses psql only: pg is not a dependency of this folder.
const sql = (url, statement) =>
  spawnSync(
    "psql",
    ["-X", "-q", "-v", "ON_ERROR_STOP=1", url, "-c", statement],
    {
      encoding: "utf8",
      timeout: 15_000,
    }
  );

test("weather runtime role cannot alter tables or disable the append-only triggers", {
  skip: !(required || (adminUrl && hasPsql)),
  timeout: 60_000,
}, () => {
  assert.ok(adminUrl && hasPsql, "test requires PostgreSQL admin URL and psql");
  const admin = new URL(adminUrl);
  const suffix = randomUUID().replaceAll("-", "");
  const database = `wx_test_runtime_${suffix}`;
  const owner = `wx_owner_${suffix}`;
  const role = `wx_runtime_${suffix}`;
  const ownerPassword = "wx-owner-test-pw-01";
  const password = "wx-runtime-test-pw-01";
  const as = (user, userPassword) => {
    const url = new URL(admin);
    url.username = user;
    url.password = userPassword;
    url.pathname = `/${database}`;
    return url.toString();
  };
  const ok = (result, message) =>
    assert.equal(result.status, 0, `${message}: ${result.stderr}`);
  const refused = (result, message) => {
    assert.notEqual(result.status, 0, message);
    assert.match(result.stderr, MUST_BE_OWNER, message);
  };
  const run = (overrides = {}) =>
    spawnSync("bash", [script], {
      env: {
        ...process.env,
        POSTGRES_USER: decodeURIComponent(admin.username),
        PGPASSWORD: decodeURIComponent(admin.password),
        PGHOST: admin.hostname,
        PGPORT: admin.port || "5432",
        WXPRODUCTS_DB_NAME: database,
        WXPRODUCTS_DB_USER: owner,
        FASTAPI_DB_USER: role,
        ...overrides,
      },
      encoding: "utf8",
      timeout: 15_000,
    });
  let created = false;
  try {
    ok(
      sql(adminUrl, `CREATE ROLE "${owner}" LOGIN PASSWORD '${ownerPassword}'`),
      "owner role"
    );
    ok(
      sql(adminUrl, `CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`),
      "runtime role"
    );
    ok(
      sql(adminUrl, `CREATE DATABASE "${database}" OWNER "${owner}"`),
      "database"
    );
    created = true;
    const asOwner = as(owner, ownerPassword);
    const asRuntime = as(role, password);
    ok(
      sql(
        asOwner,
        `CREATE TABLE ${versionTable}(version_num text);
         CREATE SCHEMA drizzle;
         CREATE TABLE ${legacyVersionTable}(id serial PRIMARY KEY, hash text);
         CREATE TABLE authored_product_revisions(id serial PRIMARY KEY, body text);
         CREATE FUNCTION authored_product_revisions_guard() RETURNS trigger LANGUAGE plpgsql
           AS $$ BEGIN RAISE EXCEPTION 'append-only'; END $$;
         CREATE TRIGGER authored_product_revisions_append_only_rows
           BEFORE UPDATE OR DELETE ON authored_product_revisions
           FOR EACH ROW EXECUTE FUNCTION authored_product_revisions_guard();
         CREATE TABLE authored_products(id serial PRIMARY KEY, title text);`
      ),
      "owner schema"
    );
    for (const table of trailTables.filter(
      (name) => !name.endsWith("authored_product_revisions")
    )) {
      ok(sql(asOwner, `CREATE TABLE ${table}(id serial PRIMARY KEY)`), table);
    }
    ok(run(), "grants apply");
    ok(run(), "grants are idempotent");
    ok(
      sql(asRuntime, "INSERT INTO authored_products(title) VALUES ('a')"),
      "insert"
    );
    ok(sql(asRuntime, "UPDATE authored_products SET title = 'b'"), "update");
    ok(
      sql(
        asRuntime,
        "INSERT INTO authored_product_revisions(body) VALUES ('x')"
      ),
      "append to the trail"
    );
    refused(
      sql(
        asRuntime,
        "ALTER TABLE authored_product_revisions DISABLE TRIGGER authored_product_revisions_append_only_rows"
      ),
      "runtime role must not disable the trigger"
    );
    refused(
      sql(
        asRuntime,
        "DROP TRIGGER authored_product_revisions_append_only_rows ON authored_product_revisions"
      ),
      "runtime role must not drop the trigger"
    );
    refused(sql(asRuntime, "CREATE TABLE forbidden(id int)"), "no DDL");
    refused(
      sql(asRuntime, "DELETE FROM authored_product_revisions"),
      "trail is append-only"
    );
    for (const table of [versionTable, legacyVersionTable]) {
      const column = table === versionTable ? "version_num" : "hash";
      ok(sql(asRuntime, `SELECT count(*) FROM ${table}`), `${table} readable`);
      refused(sql(asRuntime, `DELETE FROM ${table}`), `${table} not deletable`);
      refused(
        sql(asRuntime, `UPDATE ${table} SET ${column} = 'x'`),
        `${table} not updatable`
      );
      refused(
        sql(asRuntime, `INSERT INTO ${table} DEFAULT VALUES`),
        `${table} not insertable`
      );
      refused(sql(asRuntime, `TRUNCATE ${table}`), `${table} not truncatable`);
    }
    for (const table of trailTables) {
      refused(sql(asRuntime, `TRUNCATE ${table}`), `${table} not truncatable`);
      refused(sql(asRuntime, `DELETE FROM ${table}`), `${table} not deletable`);
      refused(
        sql(asRuntime, `UPDATE ${table} SET id = id`),
        `${table} not updatable`
      );
    }
    ok(
      sql(asOwner, `ALTER TABLE ${versionTable} RENAME TO hidden_version`),
      "hide version table"
    );
    const missing = run();
    assert.notEqual(missing.status, 0, "a missing version table must fail");
    assert.ok(missing.stderr.includes("wxproducts_alembic_version"));
    ok(
      sql(
        asOwner,
        "ALTER TABLE hidden_version RENAME TO wxproducts_alembic_version"
      ),
      "restore version table"
    );
    ok(
      sql(asOwner, "CREATE TABLE later_table(id serial PRIMARY KEY)"),
      "later table"
    );
    ok(
      sql(asRuntime, "INSERT INTO later_table DEFAULT VALUES"),
      "default privileges cover later tables"
    );
    assert.notEqual(
      run({ FASTAPI_DB_USER: owner }).status,
      0,
      "owner is never the runtime role"
    );
    ok(sql(adminUrl, `ALTER ROLE "${role}" CREATEDB`), "elevate");
    assert.notEqual(run().status, 0, "an elevated runtime role is rejected");
  } finally {
    if (created) sql(adminUrl, `DROP DATABASE "${database}"`);
    sql(adminUrl, `DROP ROLE IF EXISTS "${role}"`);
    sql(adminUrl, `DROP ROLE IF EXISTS "${owner}"`);
  }
});
