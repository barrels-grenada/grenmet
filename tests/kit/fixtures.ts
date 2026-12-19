import { test as base } from "@playwright/test";
import type { E2eAccount } from "./accounts";
import { accountForWorker, accountPool } from "./accounts";
import type { DataFactory } from "./data";
import { createDataFactory, newRunId } from "./data";
import { processEnv } from "./env";
import type { Mailbox } from "./mailbox";
import { createMailbox, mailboxUrl } from "./mailbox";
import { storageStatePath } from "./session";

interface WorkerFixtures {
  /** This worker's account (the same one the setup project signed in). */
  account: E2eAccount;
  /** Unique names, emails and slugs; the counter lives as long as the worker. */
  data: DataFactory;
  /** The CI and local mail catcher; reads the codes the API emails. */
  mailbox: Mailbox;
}

/**
 * Playwright's `test` with the kit's fixtures. A test started from it is
 * already signed in as its worker's account (the setup project's storage
 * state), so it opens the page it wants. A test that signs in through the page
 * keeps using `@playwright/test` directly.
 *
 * Playwright needs each fixture function to destructure its first argument, so
 * the worker fixtures name `playwright`, a built-in worker fixture, without
 * using it.
 */
export const test = base.extend<object, WorkerFixtures>({
  account: [
    async ({ playwright: _playwright }, use, workerInfo) => {
      await use(
        accountForWorker(accountPool(processEnv), workerInfo.parallelIndex)
      );
    },
    { scope: "worker" },
  ],
  data: [
    async ({ playwright: _playwright }, use) => {
      await use(createDataFactory(newRunId(processEnv)));
    },
    { scope: "worker" },
  ],
  mailbox: [
    async ({ playwright: _playwright }, use) => {
      await use(createMailbox(mailboxUrl(processEnv)));
    },
    { scope: "worker" },
  ],
  // Depends on `account` so a worker without an account fails with the clear
  // pool message before the browser opens.
  storageState: async ({ account: _account }, use, testInfo) => {
    await use(storageStatePath(testInfo.parallelIndex));
  },
});

export { expect } from "@playwright/test";
