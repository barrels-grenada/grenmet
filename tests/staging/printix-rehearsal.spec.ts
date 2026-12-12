import { readFile, rm } from "node:fs/promises";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Download,
  devices,
  type Page,
  webkit,
} from "@playwright/test";
import { fillSecret } from "./secret-fill";
import { expect, freshTotp, host, test } from "./staging";

/**
 * Staging rehearsal of the Printix printed-ticket flow (#2802, part of #2538).
 * Skipped unless PRINTIX_REHEARSAL=1. It cannot run unattended: sign-in needs
 * the code Barrels emails, which a coordinator writes to the file named by
 * PRINTIX_EMAIL_CODE_FILE once the test logs "WAITING FOR EMAIL CODE".
 *
 *   PRINTIX_REHEARSAL=1
 *   PRINTIX_EMAIL_CODE_FILE=<path the coordinator writes the 6 digits to>
 *   PRINTIX_TOTP_FILE=<path to the file holding the base32 authenticator secret>
 *   STAGING_BASIC_AUTH=<user:password>
 *   STAGING_E2E_EMAIL=<organiser email> STAGING_E2E_PASSWORD=<password>
 *
 * The organiser's session token lives in sessionStorage, so the organiser keeps
 * one page in one context for the whole run. The gates are two more contexts: a
 * Chromium phone and a WebKit iPhone.
 *
 * The scanner has no scan input: it reads the camera. Each gate context gets a
 * stand-in camera and barcode reader (init script below), and a "scan" sets the
 * value that reader returns. Everything else is the real scanner. The test never
 * prints the codes, the authenticator secret, the session or the gate secrets.
 */

const ORGANISATION = "Rehearsal";
const TICKET_COUNT = 50;
const EMAIL_CODE_TIMEOUT_MS = 10 * 60_000;
const EMAIL_CODE_POLL_MS = 2000;
const SAME_TICKET_WAIT_MS = 7000;
const SIX_DIGITS = /\d{6}/u;
const CODE_FIELD = /^Code from the email$/u;
const TOTP_FIELD = /^Code from your authenticator app$/u;
const READING_WITH = /Reading with/u;
const LIST_FROM = /Ticket list from/u;
const OFFLINE_OFF = /Offline checking will be off/u;
const WAITING = /waiting to send|sending \d/u;
const LINE_BREAK = /\r?\n/u;
const CSV_HEADER = "time,gate,printed_number,outcome,entry,offline";

// No traces or screenshots: a failure could capture a gate pairing secret or a code.
test.use({ trace: "off", screenshot: "off" });

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Polls the file for 6 digits, deletes it after reading, and returns the digits. */
async function waitForEmailCode(file: string): Promise<string> {
  process.stdout.write("WAITING FOR EMAIL CODE\n");
  const deadline = Date.now() + EMAIL_CODE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const text = await readFile(file, "utf8").catch(() => "");
    const found = SIX_DIGITS.exec(text);
    if (found) {
      await rm(file, { force: true });
      return found[0];
    }
    await sleep(EMAIL_CODE_POLL_MS);
  }
  throw new Error("No emailed code arrived within 10 minutes.");
}

/** The stand-in camera and barcode reader. A scan sets window.__rehearsalBarcode. */
const FAKE_CAMERA = `
(() => {
  window.__rehearsalBarcode = "";
  const formats = ["code_128","code_39","code_93","codabar","ean_13","ean_8","itf","upc_a","upc_e","qr_code"];
  class RehearsalDetector {
    static async getSupportedFormats() { return formats; }
    async detect() {
      const value = window.__rehearsalBarcode;
      return value ? [{ format: "code_128", rawValue: value }] : [];
    }
  }
  Object.defineProperty(window, "BarcodeDetector", { value: RehearsalDetector, configurable: true });
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 200;
  const paint = canvas.getContext("2d");
  let tick = 0;
  setInterval(() => {
    if (!paint) return;
    tick += 1;
    paint.fillStyle = tick % 2 ? "#222" : "#333";
    paint.fillRect(0, 0, canvas.width, canvas.height);
  }, 100);
  const stream = canvas.captureStream(10);
  navigator.mediaDevices.getUserMedia = async () => stream;
})();
`;

function setBarcode(page: Page, value: string): Promise<void> {
  return page.evaluate((barcode) => {
    (window as unknown as { __rehearsalBarcode: string }).__rehearsalBarcode =
      barcode;
  }, value);
}

/**
 * One scan at a gate: the stand-in reader returns the barcode until the result
 * shows, then goes blank. Refusals wait for "Scan next"; "Admitted" clears itself.
 */
async function scan(page: Page, barcode: string, title: string): Promise<void> {
  await setBarcode(page, barcode);
  const heading = page.getByRole("heading", { name: title, exact: true });
  await expect(heading).toBeVisible({ timeout: 20_000 });
  await setBarcode(page, "");
  if (title === "Admitted") {
    await expect(heading).toBeHidden();
    return;
  }
  await page.getByRole("button", { name: "Scan next", exact: true }).click();
  await expect(heading).toBeHidden();
}

/** Trailing slashes on a host URL, so paths can be appended once. */
const TRAILING_SLASHES = /\/+$/u;

async function phoneContext(
  browser: Browser,
  device: (typeof devices)[string],
  httpCredentials: { username: string; password: string } | undefined
): Promise<BrowserContext> {
  const { defaultBrowserType: _ignored, ...options } = device;
  const context = await browser.newContext({
    ...options,
    httpCredentials,
  });
  await context.addInitScript(FAKE_CAMERA);
  context.setDefaultTimeout(30_000);
  return context;
}

/** Pairs a phone with a gate code and starts its camera. */
async function pair(
  page: Page,
  scanUrl: string,
  secret: string,
  eventName: string
): Promise<void> {
  await page.goto(`${scanUrl}/#pair=${secret}`);
  await expect(page.getByText("Paired", { exact: true }).first()).toBeVisible();
  await expect(
    page.getByRole("heading", { name: eventName, exact: true })
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Start scanning", exact: true })
    .click();
  await expect(page.getByText(READING_WITH).first()).toBeVisible();
  await expect(page.getByText(LIST_FROM).first()).toBeVisible({
    timeout: 60_000,
  });
}

function makeCsv(stamp: string): {
  csv: string;
  numbers: string[];
  barcodes: string[];
} {
  const numbers: string[] = [];
  const barcodes: string[] = [];
  const lines = ["number,barcode"];
  for (let row = 1; row <= TICKET_COUNT; row += 1) {
    const number = String(1000 + row);
    const barcode = `RH${stamp}${String(row).padStart(3, "0")}`;
    numbers.push(number);
    barcodes.push(barcode);
    lines.push(`${number},${barcode}`);
  }
  return { csv: `${lines.join("\n")}\n`, numbers, barcodes };
}

async function downloadText(download: Download): Promise<string> {
  const path = await download.path();
  return readFile(path, "utf8");
}

function parseCsv(text: string): Record<string, string>[] {
  const [header, ...rows] = text.trim().split(LINE_BREAK);
  expect(header).toBe(CSV_HEADER);
  const names = (header ?? "").split(",");
  return rows.map((row) => {
    const cells = row.split(",");
    return Object.fromEntries(names.map((name, i) => [name, cells[i] ?? ""]));
  });
}

test.describe.configure({ mode: "serial" });

test("Printix printed-ticket flow on staging", async ({
  page,
  browser,
  account,
  stagingDomain,
  basicAuth,
  printixRehearsal,
}) => {
  test.skip(
    !printixRehearsal,
    "PRINTIX_REHEARSAL is not 1, or a file is unset"
  );
  if (!printixRehearsal) {
    return;
  }
  if (!account) {
    throw new Error("Set STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD.");
  }
  test.setTimeout(45 * 60_000);
  // The whole run may wait minutes for the emailed code, but no single click or
  // fill should: fail fast instead of hanging on a missing control.
  page.setDefaultTimeout(30_000);
  const { emailCodeFile, totpFile, secondGateBrowser } = printixRehearsal;

  // host() ends with "/" (it is `https://scan.<domain>/`); paths below add their own.
  const scanUrl = host(stagingDomain, "scan").replace(TRAILING_SLASHES, "");
  const stamp = Date.now().toString(36).toUpperCase();
  const eventName = `Rehearsal ${new Date().toISOString()}`;
  const tickets = makeCsv(stamp);
  const secrets: Record<string, string> = {};
  const firstBarcode = tickets.barcodes[0] ?? "";
  const voidBarcode = tickets.barcodes[4] ?? "";
  const voidNumber = tickets.numbers[4] ?? "";
  const offlineBarcodes = [
    tickets.barcodes[9] ?? "",
    tickets.barcodes[10] ?? "",
  ];
  const offlineNumbers = [tickets.numbers[9] ?? "", tickets.numbers[10] ?? ""];

  await test.step("sign in as the organiser", async () => {
    await page.goto(`${scanUrl}/organiser`);
    await fillSecret(
      page.getByLabel("Email address"),
      account.email,
      "the email field"
    );
    // A code left from an earlier, interrupted run must not be read as this one.
    await rm(emailCodeFile, { force: true });
    await page
      .getByRole("button", { name: "Send the code", exact: true })
      .click();
    await expect(page.getByLabel(CODE_FIELD)).toBeVisible();
    const emailed = await waitForEmailCode(emailCodeFile);
    const authenticator = await freshTotp(
      (await readFile(totpFile, "utf8")).trim()
    );
    await fillSecret(
      page.getByLabel(CODE_FIELD),
      emailed,
      "the emailed code field"
    );
    await fillSecret(
      page.getByLabel(TOTP_FIELD),
      authenticator,
      "the authenticator code field"
    );
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByText("Printix organiser").first()).toBeVisible();
    await expect(
      page.getByText(`Signed in as ${account.email}`).first()
    ).toBeVisible();
  });

  await test.step("choose Rehearsal and create the event", async () => {
    const choose = page.getByRole("heading", {
      name: "Choose an organisation",
    });
    const newEvent = page.getByRole("button", {
      name: "New event",
      exact: true,
    });
    await expect(choose.or(newEvent)).toBeVisible({ timeout: 30_000 });
    if (await choose.isVisible()) {
      await page.getByRole("button", { name: ORGANISATION }).first().click();
    }
    await newEvent.click();
    // Never create the rehearsal event in another organisation (a sole membership
    // is chosen automatically, without the picker).
    await expect(
      page.getByText(`The event belongs to ${ORGANISATION}.`).first()
    ).toBeVisible();
    const today = new Date().toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86_400_000)
      .toISOString()
      .slice(0, 10);
    await page.getByLabel("Event name").fill(eventName);
    await page.getByLabel("Event date").fill(today);
    await page.getByLabel("Closes (Grenada time)").fill(`${tomorrow}T12:00`);
    await page
      .getByRole("button", { name: "Create event", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: eventName, exact: true })
    ).toBeVisible();
    for (const section of ["Gate codes", "Tickets", "Import tickets"]) {
      await expect(
        page.getByRole("heading", { name: section, exact: true })
      ).toBeVisible();
    }
  });

  await test.step("check the 50-row CSV, then import it", async () => {
    await page.getByLabel("Ticket list (CSV, up to 2 MB)").setInputFiles({
      name: "printix-rehearsal.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(tickets.csv),
    });
    await page
      .getByRole("button", { name: "Check the file first", exact: true })
      .click();
    await expect(
      page
        .getByText(`${TICKET_COUNT} rows to add from ${TICKET_COUNT} read.`)
        .first()
    ).toBeVisible();
    await expect(page.getByText("Problems to fix first").first()).toHaveCount(
      0
    );
    await expect(page.getByText(OFFLINE_OFF).first()).toHaveCount(0);
    await page
      .getByRole("button", {
        name: `Import ${TICKET_COUNT} tickets`,
        exact: true,
      })
      .click();
    await expect(
      page.getByText(`Imported ${TICKET_COUNT} tickets.`).first()
    ).toBeVisible();
    await expect(
      page.getByText(`${TICKET_COUNT} tickets, page 1 of`).first()
    ).toBeVisible();
  });

  await test.step("make two gate codes", async () => {
    for (const gate of ["Rehearsal gate A", "Rehearsal gate B"]) {
      await page
        .getByRole("button", { name: "New gate code", exact: true })
        .click();
      await page.getByLabel("Gate name").fill(gate);
      const created = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url().includes("/printix/org/events/") &&
          response.url().endsWith("/pairings")
      );
      await page
        .getByRole("button", { name: "Make gate code", exact: true })
        .click();
      const body = (await (await created).json()) as { secret?: string };
      expect(body.secret).toBeTruthy();
      secrets[gate] = body.secret ?? "";
      await expect(
        page.getByRole("heading", {
          name: `Gate code for ${gate}`,
          exact: true,
        })
      ).toBeVisible();
      await page.getByRole("button", { name: "Done", exact: true }).click();
    }
  });

  const contexts: BrowserContext[] = [];
  const iphone = await (secondGateBrowser === "chromium"
    ? chromium
    : webkit
  ).launch();
  try {
    const gateA = await phoneContext(browser, devices["Pixel 7"], basicAuth);
    const gateB = await phoneContext(
      iphone,
      devices[secondGateBrowser === "chromium" ? "iPhone 13" : "iPhone 15"],
      basicAuth
    );
    contexts.push(gateA, gateB);
    const phoneA = await gateA.newPage();
    const phoneB = await gateB.newPage();

    await test.step("pair a Chromium phone and a WebKit iPhone", async () => {
      await pair(phoneA, scanUrl, secrets["Rehearsal gate A"] ?? "", eventName);
      await pair(phoneB, scanUrl, secrets["Rehearsal gate B"] ?? "", eventName);
    });

    await test.step("a first scan admits and a repeat is refused", async () => {
      await scan(phoneA, firstBarcode, "Admitted");
      await sleep(SAME_TICKET_WAIT_MS);
      await scan(phoneA, firstBarcode, "Already admitted");
      await scan(phoneB, firstBarcode, "Already admitted");
    });

    await test.step("a voided, not-yet-admitted ticket is refused at the gate", async () => {
      const row = page.getByRole("listitem").filter({ hasText: voidNumber });
      await row
        .getByRole("button", { name: "Void ticket", exact: true })
        .click();
      await page
        .getByRole("button", { name: "Yes, void it", exact: true })
        .click();
      await expect(
        row.getByText("Void", { exact: true }).first()
      ).toBeVisible();
      await scan(phoneB, voidBarcode, "Void ticket");
    });

    await test.step("two offline admissions each sync exactly once", async () => {
      await expect(phoneA.getByText(LIST_FROM).first()).toBeVisible();
      await gateA.setOffline(true);
      await expect(
        phoneA.getByText("Offline", { exact: true }).first()
      ).toBeVisible();
      for (const barcode of offlineBarcodes) {
        await scan(phoneA, barcode, "Admitted");
      }
      await expect(
        phoneA.getByText("2 admissions waiting to send").first()
      ).toBeVisible();
      await gateA.setOffline(false);
      await expect(
        phoneA.getByText("Online", { exact: true }).first()
      ).toBeVisible();
      await expect(phoneA.getByText(WAITING)).toHaveCount(0, {
        timeout: 90_000,
      });
      // The server recorded them: the other gate now sees both as already in.
      for (const barcode of offlineBarcodes) {
        await scan(phoneB, barcode, "Already admitted");
      }
    });

    await test.step("close the event and save the scan list", async () => {
      await page
        .getByRole("button", { name: "Close event", exact: true })
        .click();
      await page
        .getByRole("button", { name: "Yes, close the event", exact: true })
        .click();
      const save = page.getByRole("button", {
        name: "Save the scan list",
        exact: true,
      });
      await expect(save).toBeVisible({ timeout: 60_000 });
      const [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 120_000 }),
        save.click(),
      ]);
      const rows = parseCsv(await downloadText(download));
      const outcomes = (outcome: string, printed: string) =>
        rows.filter(
          (row) => row.outcome === outcome && row.printed_number === printed
        );
      const first = tickets.numbers[0] ?? "";
      expect(outcomes("admitted", first)).toHaveLength(1);
      expect(outcomes("already_admitted", first)).toHaveLength(2);
      expect(outcomes("void", voidNumber)).toHaveLength(1);
      expect(outcomes("admitted", voidNumber)).toHaveLength(0);
      for (const number of offlineNumbers) {
        const admitted = outcomes("admitted", number);
        expect(admitted).toHaveLength(1);
        expect(admitted[0]?.offline).toBe("yes");
        expect(outcomes("already_admitted", number)).toHaveLength(1);
      }
      expect(rows.filter((row) => row.outcome === "admitted")).toHaveLength(3);
    });
  } finally {
    for (const context of contexts) {
      await context.close().catch(() => undefined);
    }
    await iphone.close().catch(() => undefined);
  }
});
