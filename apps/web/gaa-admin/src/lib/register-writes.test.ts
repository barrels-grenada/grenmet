import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

const SOURCE = path.resolve(import.meta.dirname, "..");
const CLIENTS = path.resolve(
  SOURCE,
  "../../../../packages/api-client/src/gen/clients"
);
const WRITE = /method: "(?:POST|PUT|PATCH|DELETE)"/u;
const TEST_FILE = /\.test\.tsx?$/u;
const SOURCE_FILE = /\.tsx?$/u;

const NAMED_HOOK = "{client:{client:useAccountClient()}";
const SPACE = /\s/gu;

/** The generated calls of one module that change something. */
const writesOf = (module: string) =>
  readdirSync(CLIENTS)
    .filter((name) => name.startsWith(module))
    .filter((name) =>
      WRITE.test(readFileSync(path.join(CLIENTS, name), "utf8"))
    )
    .map((name) => name.replace(SOURCE_FILE, ""));
const writes = writesOf("eregister");
const hookOf = (write: string) =>
  `use${write.charAt(0).toUpperCase()}${write.slice(1)}`;

const files = readdirSync(SOURCE, { encoding: "utf8", recursive: true })
  .filter((name) => SOURCE_FILE.test(name) && !TEST_FILE.test(name))
  .map((name) => ({
    name,
    text: readFileSync(path.join(SOURCE, name), "utf8"),
  }));

/** The whole name: `…MutationKey` only holds the address of the call. */
const CALL = new RegExp(`\\b(?:${writes.join("|")})\\b`, "u");

/** The checked client, or the options of `actions.ts` that hold it. */
const NAMES_SIGNER = /\bclient: signer\.client,|\.\.\.request,/u;

/** Calls whose options, written there or as `const options`, have no `client`. */
function callsWithoutClient(text: string): string[] {
  const shared = text.split("const options = {")[1]?.split("};")[0] ?? "";
  return writes.filter((write) =>
    text
      .split(`${write}(`)
      .slice(1)
      .some((rest) => {
        const inline = rest.split("throwOnError")[0] ?? "";
        return !(rest.startsWith("options)") ? shared : inline).includes(
          "client,"
        );
      })
  );
}

// The proxy refuses a register write that does not name the account of its page, so a
// screen that forgets the client has a button that never works.
it("sends every register write through the client that names the account", () => {
  expect(writes).toContain("eregisterCreateRegisterObservation");
  const users = files.filter(({ text }) => CALL.test(text));
  expect(users.length).toBeGreaterThan(5);
  const forgotten = users.flatMap(({ name, text }) => [
    ...(text.includes("useAccountClient()") ? [] : [name]),
    ...callsWithoutClient(text).map((write) => `${name}: ${write}`),
  ]);
  expect(forgotten).toEqual([]);
  // The hooks of the generated client take no client of their own here.
  const hooks = writes.map(hookOf);
  expect(
    files.filter(({ text }) => hooks.some((hook) => text.includes(hook)))
  ).toEqual([]);
});

it("names the account on a warning raised from an alert", () => {
  const desk = readFileSync(
    path.join(SOURCE, "components/wxproducts/product-desk.tsx"),
    "utf8"
  );
  const calls = desk.split("capCreateEscalation(").slice(1);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.split("body:")[0]).toContain("client,");
});

it("takes the CSRF token of a write in one place, which compares the account", () => {
  const users = readdirSync(SOURCE, { encoding: "utf8", recursive: true })
    .filter((name) => SOURCE_FILE.test(name) && !TEST_FILE.test(name))
    .filter((name) =>
      readFileSync(path.join(SOURCE, name), "utf8").includes("csrfToken")
    );
  expect(users).toEqual([path.join("lib", "page-account-client.ts")]);
});

// TAFs, aerodrome warnings and the shift's records carry names too.
it("sends every aviation met write under the account of its page", () => {
  const met = writesOf("aviationmet");
  expect(met).toContain("aviationmetIssueTaf");
  const hooked = files.flatMap(({ name, text }) =>
    met.flatMap((write) =>
      text
        .split(`${hookOf(write)}(`)
        .slice(1)
        .map((rest) => ({
          name,
          ok: rest.replace(SPACE, "").startsWith(NAMED_HOOK),
          write,
        }))
    )
  );
  expect(hooked.length).toBeGreaterThan(10);
  expect(hooked.filter(({ ok }) => !ok)).toEqual([]);

  // Called without its hook only in a server action, which checks by itself.
  const called = files.filter(({ text }) =>
    met.some((write) => text.includes(`${write}(`))
  );
  expect(called.length).toBeGreaterThan(2);
  expect(
    called.filter(
      ({ text }) =>
        !(
          text.startsWith('"use server"') &&
          text.includes("clientForAccount(") &&
          !text.includes("signedInClient") &&
          text.includes("client: signer.client") &&
          met.every((write) =>
            text
              .split(`${write}(`)
              .slice(1)
              .every((rest) => NAMES_SIGNER.test(rest.split("});")[0] ?? ""))
          )
        )
    )
  ).toEqual([]);
});
