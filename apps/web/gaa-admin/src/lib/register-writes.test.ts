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

/** The generated calls that change the register. */
const writes = readdirSync(CLIENTS)
  .filter((name) => name.startsWith("eregister"))
  .filter((name) => WRITE.test(readFileSync(path.join(CLIENTS, name), "utf8")))
  .map((name) => name.replace(SOURCE_FILE, ""));

/** The whole name: `…MutationKey` only holds the address of the call. */
const CALL = new RegExp(`\\b(?:${writes.join("|")})\\b`, "u");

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
  const files = readdirSync(SOURCE, { encoding: "utf8", recursive: true })
    .filter((name) => SOURCE_FILE.test(name) && !TEST_FILE.test(name))
    .map((name) => ({
      name,
      text: readFileSync(path.join(SOURCE, name), "utf8"),
    }));
  const users = files.filter(({ text }) => CALL.test(text));
  expect(users.length).toBeGreaterThan(5);
  const forgotten = users.flatMap(({ name, text }) => [
    ...(text.includes("useAccountClient()") ? [] : [name]),
    ...callsWithoutClient(text).map((write) => `${name}: ${write}`),
  ]);
  expect(forgotten).toEqual([]);
  // The hooks of the generated client take no client of their own here.
  const hooks = writes.map(
    (write) => `use${write.charAt(0).toUpperCase()}${write.slice(1)}`
  );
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
