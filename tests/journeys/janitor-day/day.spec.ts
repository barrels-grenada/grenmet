import type { Page } from "@playwright/test";
import { expect, test } from "../../kit";
import { emailOf, office, phone, picture } from "./day-people";

// A cleaning day on the real API: the manager describes the building and sets
// the shift, a cleaner works it (part of it without signal), a supervisor sees
// and sorts what was reported, and the cleaner reads that it is sorted. The
// second test is what must not work. One clean database per walk (walk.sh makes it).

const BUILDING = "North hall";
const FIRST = "Arrivals restroom";
const SECOND = "Departures lounge";
const CLEANER = "Casey Rowe";
const NOTE = "New soap fitted, thank you";
const GRENADA_DAY = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Grenada",
  weekday: "short",
});
const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const ASSIGN = /^Assign to Ground floor on /u;
const QR_TITLE = /^QR code for /u;
const AREA_PAGE = /\/janitor\/areas\/\d+/u;
const START_CAMERA = /^(?:Start the camera|Try the camera again)$/u;
const BAD_LABEL = "/a/v1.GND-A0001.bm90LWEtc2lnbmF0dXJl";
const NOT_ON_SHIFT = /not on your shift now/u;
const UNKNOWN_LABEL = /was not recognised/u;
const HANDLED_BY_SECOND = /^Vera Stone is handling this/u;
const SORTED_ALREADY = /problem is already resolved|^Sorted .*by Owen Marsh$/u;
const SENT_LATE = /sent late/iu;
const SORTED_BY = /^Sorted .*by Owen Marsh$/u;

/** The printed labels, by area name, as pictures a camera can look at. */
const labels = new Map<string, string>();

const field = (page: Page, dialog: string) =>
  page.getByRole("dialog", { name: dialog });

async function save(page: Page, dialog: string, button: string) {
  await field(page, dialog).getByRole("button", { name: button }).click();
  await expect(field(page, dialog)).toBeHidden();
}

async function addArea(page: Page, name: string) {
  await page.getByRole("button", { name: "Add area" }).click();
  await field(page, "Add area").getByLabel("Name").fill(name);
  await save(page, "Add area", "Add area");
}

/** Puts one printed label in front of the camera and waits for the visit. */
async function scan(page: Page, area: string) {
  await page.getByRole("button", { name: "Scan the label" }).click();
  const start = page.getByRole("button", { name: START_CAMERA });
  const hint = page.getByRole("heading", {
    name: "Point at the label by the door",
  });
  await expect(hint).toBeVisible();
  if (await start.isVisible()) {
    await start.click();
  }
  await page.evaluate((source) => {
    (window as unknown as { showLabel: (s: string) => void }).showLabel(source);
  }, labels.get(area) ?? "");
}

async function takeAway(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { hideLabel: () => void }).hideLabel();
  });
}

async function addPhoto(page: Page) {
  const photo = await page.screenshot({
    clip: { height: 240, width: 320, x: 0, y: 0 },
  });
  const chooser = page.waitForEvent("filechooser");
  await page.getByText("Take a photo").click();
  await (await chooser).setFiles({
    buffer: photo,
    mimeType: "image/png",
    name: "photo.png",
  });
}

async function report(
  page: Page,
  kind: string,
  words: string,
  options: { photo?: boolean; name?: string } = {}
) {
  await page.getByRole("button", { name: "Something is wrong here" }).click();
  await page.getByRole("radio", { name: kind }).check();
  if (options.photo) {
    await addPhoto(page);
    await expect(page.getByText("1 photo goes with this report")).toBeVisible();
  }
  await page.getByLabel("In your words").fill(words);
  if (options.name) {
    await picture(page, options.name);
  }
  await page.getByRole("button", { exact: true, name: "Send" }).click();
  await expect(page.getByRole("button", { name: "Done here" })).toBeVisible();
}

test.describe
  .serial("a cleaning day", () => {
    test("from the printed label to the supervisor's answer", {
      tag: "@journey-janitor-day",
    }, async ({ browser }) => {
      const manager = await office(browser, "manager");

      await test.step("the manager describes the building", async () => {
        await manager.goto("/janitor/setup?site=GND");
        await manager.getByRole("button", { name: "Add building" }).click();
        await field(manager, "Add building").getByLabel("Name").fill(BUILDING);
        await save(manager, "Add building", "Save building");
        await addArea(manager, FIRST);
        await addArea(manager, SECOND);
        await picture(manager, "01-office-setup");

        await manager.goto("/janitor/areas?site=GND");
        await manager.getByRole("link", { name: FIRST }).first().click();
        await manager.waitForURL(AREA_PAGE);
        await manager.getByRole("button", { name: "Add task" }).click();
        const task = field(manager, "Add task");
        await task.getByLabel("Activity").fill("Clean mirrors");
        await task.getByLabel("Period length").fill("30");
        await task.getByLabel("Period unit").selectOption("minute");
        await save(manager, "Add task", "Save task");
        await expect(
          manager.getByText("Every 30 minutes").first()
        ).toBeVisible();
      });

      await test.step("zone, shift for today and building access", async () => {
        await manager.goto("/janitor/shifts?site=GND");
        await manager.getByRole("button", { name: "Add zone" }).click();
        const zone = field(manager, "Add zone");
        await zone.getByLabel("Name").fill("Ground floor");
        await zone.getByRole("checkbox", { name: FIRST }).check();
        await zone.getByRole("checkbox", { name: SECOND }).check();
        await save(manager, "Add zone", "Save zone");
        await manager.getByRole("button", { name: "Add shift" }).click();
        const shift = field(manager, "Add shift");
        await shift.getByLabel("Name").fill("All day");
        await shift.getByLabel("Starts").fill("00:00");
        await shift.getByLabel("Ends").fill("23:59");
        await save(manager, "Add shift", "Save shift");
        const today = WEEK.indexOf(GRENADA_DAY.format(new Date()));
        await manager.getByRole("button", { name: ASSIGN }).nth(today).click();
        await field(manager, "Assign staff")
          .getByLabel("Staff member")
          .selectOption({ label: CLEANER });
        await save(manager, "Assign staff", "Assign");
        await picture(manager, "02-office-shifts");

        await manager.goto("/janitor/staff");
        for (const who of ["supervisor", "second"] as const) {
          await manager
            .getByRole("button", { name: "Grant buildings" })
            .click();
          const grant = field(manager, "Grant buildings");
          await grant.getByLabel("Barrels Login email").fill(emailOf(who));
          await grant.getByRole("checkbox", { name: BUILDING }).check();
          await save(manager, "Grant buildings", "Grant access");
        }
        await picture(manager, "03-office-staff");
      });

      await test.step("the supervisor prints the labels", async () => {
        const page = await office(browser, "supervisor");
        await page.goto("/janitor/areas/labels?site=GND");
        const sheet = page.getByRole("list", { name: "Labels" });
        await expect(sheet.getByRole("img", { name: QR_TITLE })).toHaveCount(2);
        for (const area of [FIRST, SECOND]) {
          const source = await sheet
            .getByRole("listitem")
            .filter({ hasText: area })
            .getByRole("img", { name: QR_TITLE })
            .evaluate((svg) => {
              const copy = svg.cloneNode(true) as SVGElement;
              copy.setAttribute("width", "400");
              copy.setAttribute("height", "400");
              const text = new XMLSerializer().serializeToString(copy);
              return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
            });
          labels.set(area, source);
        }
        await picture(page, "04-office-labels");
        await page.context().close();
      });

      const cleaner = await phone(browser, "cleaner");

      await test.step("the cleaner clocks in, scans, photographs and reports", async () => {
        await expect(cleaner.getByText(FIRST).first()).toBeVisible();
        await picture(cleaner, "05-phone-today");
        await cleaner.getByRole("button", { name: "Clock in" }).click();
        await expect(cleaner.getByText("You are clocked in.")).toBeVisible();
        await scan(cleaner, FIRST);
        await expect(
          cleaner.getByRole("heading", { name: FIRST })
        ).toBeVisible();
        await takeAway(cleaner);
        await addPhoto(cleaner);
        await expect(cleaner.getByText("1 photo sent")).toBeVisible();
        await picture(cleaner, "06-phone-area");
        await report(cleaner, "Supplies empty", "No soap at the second basin", {
          photo: true,
          name: "07-phone-report",
        });
        await cleaner.getByRole("button", { name: "Done here" }).click();
        await expect(cleaner.getByText("1 of 2")).toBeVisible();
        await picture(cleaner, "08-phone-one-done");
      });

      await test.step("without signal, then sent on reconnect", async () => {
        // Twenty minutes ago by the phone's clock, so "sent late" can be seen.
        await cleaner.clock.setSystemTime(Date.now() - 20 * 60_000);
        await cleaner.context().setOffline(true);
        await scan(cleaner, SECOND);
        await expect(
          cleaner.getByRole("heading", { name: SECOND })
        ).toBeVisible();
        await takeAway(cleaner);
        await picture(cleaner, "09-phone-no-signal");
        await report(cleaner, "Something broken", "Door handle is loose");
        await picture(cleaner, "10-phone-report-waiting");
        await cleaner.getByRole("button", { name: "Done here" }).click();
        await expect(
          cleaner.getByRole("region", { name: "Waiting to send" })
        ).toBeVisible();
        await picture(cleaner, "11-phone-waiting");
        await cleaner.clock.setSystemTime(Date.now());
        await cleaner.context().setOffline(false);
        await expect(
          cleaner.getByRole("region", { name: "Waiting to send" })
        ).toHaveCount(0, { timeout: 120_000 });
        await expect(cleaner.getByText("2 of 2")).toBeVisible();
        await picture(cleaner, "12-phone-all-done");
      });

      await test.step("Me opens and the cleaner stays signed in", async () => {
        await cleaner.getByRole("button", { exact: true, name: "Me" }).click();
        await expect(
          cleaner.getByText(emailOf("cleaner"), { exact: true })
        ).toBeVisible();
        // Wait for every section to be answered: a refused one ended the session.
        const work = cleaner.getByRole("region", { name: "My roster" });
        await expect(work.getByText("Ground floor").first()).toBeVisible();
        await expect(cleaner.getByText("Loading", { exact: true })).toHaveCount(
          0
        );
        await expect(
          cleaner.getByRole("button", { name: "Try again" })
        ).toHaveCount(0);
        await picture(cleaner, "12b-phone-me");
        await cleaner.reload();
        await expect(cleaner.getByText("2 of 2")).toBeVisible();
      });

      const supervisor = await office(browser, "supervisor");

      await test.step("the supervisor sees the visits and the reports", async () => {
        await supervisor.goto("/janitor");
        await expect(supervisor.getByText(BUILDING).first()).toBeVisible();
        await picture(supervisor, "13-office-today");
        await supervisor.goto("/janitor/areas?site=GND");
        await supervisor.getByRole("link", { name: FIRST }).first().click();
        await supervisor.waitForURL(AREA_PAGE);
        await expect(
          supervisor.getByRole("heading", { name: "On this shift" })
        ).toBeVisible();
        await expect(supervisor.getByText(CLEANER).first()).toBeVisible();
        await expect(supervisor.getByText("1 photo").first()).toBeVisible();
        await picture(supervisor, "14-office-area");
        await supervisor.goto("/janitor/problems");
        await expect(supervisor.getByText(SENT_LATE).first()).toBeVisible();
        await picture(supervisor, "15-office-problems");
        await supervisor
          .getByRole("link", { name: "Something broken" })
          .click();
        await expect(
          supervisor.getByText("Door handle is loose")
        ).toBeVisible();
        await picture(supervisor, "16-office-late-report");
        await supervisor.goto("/janitor/problems");
        await supervisor.getByRole("link", { name: "Supplies empty" }).click();
        await expect(
          supervisor.getByRole("img", { name: "Photo 1 of 1" })
        ).toBeVisible();
        await picture(supervisor, "17-office-photo");
        await supervisor
          .getByRole("button", { name: "I am handling this" })
          .click();
        await expect(
          supervisor.getByText("Owen Marsh is handling this").first()
        ).toBeVisible();
        await supervisor.getByLabel("Note (optional)").fill(NOTE);
        await picture(supervisor, "18-office-handling");
        await supervisor
          .getByRole("button", { name: "Mark as sorted" })
          .click();
        await expect(supervisor.getByText(SORTED_BY).first()).toBeVisible();
        await picture(supervisor, "19-office-sorted");
      });

      await test.step("the cleaner reads who sorted it, and not the note", async () => {
        await cleaner.getByRole("button", { name: "Reports" }).click();
        await expect(cleaner.getByText(SORTED_BY)).toBeVisible();
        await expect(cleaner.getByText(NOTE)).toHaveCount(0);
        await picture(cleaner, "20-phone-answer");
      });
    });

    test("what must not work says so", {
      tag: "@journey-janitor-day-refusals",
    }, async ({ browser }) => {
      // One sign-in for two steps: a second code for an address waits a while.
      const spare = await phone(browser, "spare");

      await test.step("a cleaner with no shift today", async () => {
        await expect(spare.getByText("No shift today")).toBeVisible();
        await picture(spare, "21-phone-no-shift");
      });

      await test.step("a cleaner of another company at the same door", async () => {
        const outsider = await phone(browser, "outsider");
        await expect(outsider.getByText("No shift today")).toBeVisible();
        await scan(outsider, FIRST);
        // By its words: the framework keeps an empty alert on the page too.
        await expect(outsider.getByText(NOT_ON_SHIFT)).toBeVisible();
        await expect(
          outsider.getByRole("heading", { name: FIRST })
        ).toHaveCount(0);
        await picture(outsider, "22-phone-other-company");
        await outsider.context().close();
      });

      await test.step("a label that was not signed", async () => {
        await spare.goto(BAD_LABEL);
        await expect(spare.getByText(UNKNOWN_LABEL)).toBeVisible();
        await picture(spare, "23-phone-wrong-label");
        await spare.context().close();
      });

      await test.step("two supervisors on one problem", async () => {
        const first = await office(browser, "supervisor");
        const second = await office(browser, "second");
        for (const page of [first, second]) {
          await page.goto("/janitor/problems");
          await page.getByRole("link", { name: "Something broken" }).click();
          await expect(
            page.getByRole("button", { name: "I am handling this" })
          ).toBeVisible();
        }
        await first.getByRole("button", { name: "I am handling this" }).click();
        await expect(
          first.getByText("Owen Marsh is handling this").first()
        ).toBeVisible();
        await second
          .getByRole("button", { name: "I am handling this" })
          .click();
        await expect(second.getByText(HANDLED_BY_SECOND).first()).toBeVisible();
        await picture(second, "24-office-second-takes");
        await first.getByRole("button", { name: "Mark as sorted" }).click();
        await expect(first.getByText(SORTED_BY).first()).toBeVisible();
        const late = second.getByRole("button", { name: "Mark as sorted" });
        if (await late.isVisible()) {
          await late.click();
        }
        // Refused in words, or the page had already learned that it is sorted.
        await expect(second.getByText(SORTED_ALREADY).first()).toBeVisible();
        await picture(second, "25-office-second-sorts");
        await first.context().close();
        await second.context().close();
      });
    });
  });
