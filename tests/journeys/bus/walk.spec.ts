import { setTimeout as wait } from "node:timers/promises";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../../kit";
import { office, phone, picture } from "./bus-people";

// The staff bus as the people use it, on the real API: the office makes a
// timetable and gives runs, a driver drives one (a stretch of it without signal),
// a rider sees the bus and checks in, and the office cancels a run. It takes one
// clean database per walk (walk.sh makes it).

const MINUTES = 60_000;
const DAY_MINUTES = 24 * 60;
/** Minutes from the start of the walk until its last bus is home, with some spare. */
const LAST_BUS_HOME = 85;
/** The rider's page asks again every 30 seconds. */
const NEXT_ANSWER = { timeout: 90_000 };
const REASON = "The bus has a fault";
const ROUTE = /Route 90/u;
const LATER_RUNS = /^Show all \d+ later runs$/u;
const DRAFT_PAGE = /\/bus\/timetable\/\d+$/u;
const CHECKED_IN = /^Checked in at/u;
const RUN_ENDED = /^Run ended at/u;
const WAITING = /waiting to send/u;
const CHANGES = /Set a driver|Change driver|Cancel this run|handling this/u;

const TO_WORK = [
  "Fern Valley",
  "Old Mill Junction",
  "Palm Row",
  "Coral Bay",
  "Airport, staff gate",
];
const HOME = TO_WORK.toReversed();

/** The big button of the driver names the stop it marks. */
const atStop = (stop: string) => new RegExp(`^At this stop\\s*${stop}$`, "u");

/** Minutes after midnight in Grenada (UTC-4, no summer time). */
function grenadaMinutes(at: number): number {
  return Math.floor(at / MINUTES - 4 * 60) % DAY_MINUTES;
}

/** "09:05", as the office types it. */
function typed(minutes: number): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

/** "9:05 am", as every screen shows it. */
function shown(minutes: number): string {
  const hour = Math.floor(minutes / 60) % 24;
  return `${hour % 12 || 12}:${String(minutes % 60).padStart(2, "0")} ${hour >= 12 ? "pm" : "am"}`;
}

/** The same time in the rider's large clock, where am or pm stands apart. */
const clockOf = (minutes: number) =>
  new RegExp(shown(minutes).replace(" ", "\\s*"), "u");

interface Trip {
  readonly direction: "To MBIA" | "From MBIA";
  readonly leaves: number;
  /** Minutes from one stop to the next. */
  readonly step: number;
  readonly stops: readonly string[];
}

async function addTrip(page: Page, trip: Trip): Promise<void> {
  await page
    .getByRole("region", { name: ROUTE })
    .getByRole("button", { name: "Add trip" })
    .click();
  const form = page.getByRole("dialog", { name: "Add trip" });
  await form.getByLabel("Direction").selectOption({ label: trip.direction });
  await form.getByLabel("Departs").fill(typed(trip.leaves));
  for (const [index, stop] of trip.stops.entries()) {
    await form.getByRole("button", { name: "Add stop" }).click();
    await form
      .getByLabel(`Stop ${index + 1}`, { exact: true })
      .selectOption({ label: stop });
    await form
      .getByLabel(`Time at stop ${index + 1}`)
      .fill(typed(trip.leaves + index * trip.step));
  }
  await form.getByRole("button", { name: "Save trip" }).click();
  await expect(form).toBeHidden();
}

/** Opens one run from the board of today. */
async function openRun(page: Page, leaves: number): Promise<void> {
  await page.goto("/bus");
  const all = page.getByRole("button", { name: LATER_RUNS });
  if (await all.isVisible()) {
    await all.click();
  }
  await page.getByRole("link", { name: `${shown(leaves)}, Route 90` }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: `${shown(leaves)}, Route 90` })
  ).toBeVisible();
}

async function giveToDriver(page: Page, leaves: number): Promise<void> {
  await openRun(page, leaves);
  await page.getByRole("button", { name: "Set a driver" }).click();
  const form = page.getByRole("dialog", { name: "Driver and bus" });
  // The office tells two people of one name apart by the department.
  await form
    .getByLabel("Driver", { exact: true })
    .selectOption({ label: "Dario Penn, Ground transport" });
  await form.getByLabel("Bus (optional)").fill("Bus 4");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  await expect(
    page.getByText("Dario Penn, Bus 4", { exact: true })
  ).toBeVisible();
}

/** Waits until the app is kept on the phone, so it opens without a signal. */
async function keptOnPhone(page: Page): Promise<void> {
  await page.waitForFunction(
    async () =>
      navigator.serviceWorker.controller !== null &&
      (await caches.match("/")) !== undefined
  );
}

/** Presses until the button is gone: a press within 1.5 s of the last is ignored. */
async function press(button: Locator): Promise<void> {
  await expect(button).toBeVisible();
  await expect(async () => {
    if (await button.isVisible()) {
      await button.click({ timeout: 2000 });
    }
    await expect(button).toBeHidden({ timeout: 1000 });
  }).toPass({ timeout: 30_000 });
}

async function markStop(page: Page, stop: string): Promise<void> {
  await press(page.getByRole("button", { name: atStop(stop) }));
}

test("the office, a driver and a rider share one day of the staff bus", {
  tag: "@journey-staff-bus",
}, async ({ browser }) => {
  // The forgotten bus has to be ten minutes late and the last bus has to come home
  // on the same day, so close to midnight the walk waits until that can be.
  const now = grenadaMinutes(Date.now());
  const lateEvening = now + LAST_BUS_HOME > DAY_MINUTES;
  const pause = 12 - now + (lateEvening ? DAY_MINUTES : 0);
  if (pause > 0) {
    test.setTimeout(test.info().timeout + pause * MINUTES);
    await wait(pause * MINUTES);
  }
  // The first bus leaves in some minutes: time to make the timetable by hand.
  const start = grenadaMinutes(Date.now()) + 6;
  const forgotten = Math.max(0, start - 26);
  const cancelled = start + 25;
  const later = start + 60;

  await test.step("the office makes and publishes a timetable", async () => {
    const page = await office(browser, "officer");
    await page.goto("/bus/timetable");
    await page.getByRole("button", { name: "Start a draft" }).click();
    const form = page.getByRole("dialog", { name: "Start a timetable draft" });
    await form.getByLabel("Draft name").fill("Made-up day");
    await form.getByRole("button", { name: "Start draft" }).click();
    await page.waitForURL(DRAFT_PAGE);
    await addTrip(page, {
      direction: "To MBIA",
      leaves: start,
      step: 3,
      stops: TO_WORK,
    });
    await addTrip(page, {
      direction: "From MBIA",
      leaves: cancelled,
      step: 3,
      stops: HOME,
    });
    await addTrip(page, {
      direction: "From MBIA",
      leaves: later,
      step: 3,
      stops: HOME,
    });
    // Nobody drives this one, and it does not call at the rider's stop.
    await addTrip(page, {
      direction: "To MBIA",
      leaves: forgotten,
      step: 45,
      stops: ["Fern Valley", "Airport, staff gate"],
    });
    await picture(page, "01-office-draft");
    await page.getByRole("button", { name: "Publish…" }).click();
    const publish = page.getByRole("dialog", { name: "Publish timetable" });
    await publish.getByRole("button", { name: "Publish" }).click();
    await expect(publish).toBeHidden();

    await giveToDriver(page, start);
    await giveToDriver(page, cancelled);
    await picture(page, "02-office-driver-set");
    await page.goto("/bus");
    await expect(
      page.getByRole("region", { name: "Not started on time" })
    ).toContainText("No driver set");
    await picture(page, "03-office-board");
    await page.context().close();
  });

  await test.step("two in the office take the same late run: the second is told", async () => {
    const duty = await office(browser, "duty");
    const officer = await office(browser, "officer");
    const take = `I am handling this, ${shown(forgotten)} run, Route 90`;
    await duty.goto("/bus");
    await officer.goto("/bus");
    await expect(officer.getByRole("button", { name: take })).toBeVisible();
    // The officer's board stays as it was opened, as when both press together.
    await officer.route("**/transport/admin/runs*", (route) => route.abort());
    await duty.getByRole("button", { name: take }).click();
    await expect(duty.getByText("You are handling this").first()).toBeVisible();
    await officer.getByRole("button", { name: take }).click();
    await expect(officer.getByText("Owen Marsh").first()).toBeVisible();
    await picture(officer, "04-office-second-is-told");
    await officer.unroute("**/transport/admin/runs*");
    await officer.reload();
    await expect(
      officer.getByText("Owen Marsh is handling this").first()
    ).toBeVisible();
    await duty.context().close();
    await officer.context().close();
  });

  const driver = await phone(browser, "driver");
  const rider = await phone(browser, "rider");

  await test.step("the rider chooses a stop and sees the planned time", async () => {
    await rider.getByRole("radio", { name: "Palm Row" }).check();
    await rider.getByRole("button", { name: "Use Palm Row" }).click();
    await rider.getByRole("button", { name: "To work" }).click();
    await expect(
      rider.getByRole("heading", { level: 1, name: "Palm Row" })
    ).toBeVisible();
    await expect(rider.getByText(clockOf(start + 6)).first()).toBeVisible();
    await picture(rider, "05-rider-planned");
  });

  await test.step("the driver starts and marks the first stop", async () => {
    await expect(
      driver.getByRole("heading", { name: shown(start) })
    ).toBeVisible();
    await picture(driver, "06-driver-today");
    await driver.getByRole("button", { name: "Open this run" }).click();
    await picture(driver, "07-driver-before-start");
    await driver.getByRole("button", { name: "Start this run" }).click();
    await markStop(driver, "Fern Valley");
    await expect(
      driver.getByRole("button", { name: "Undo Fern Valley" })
    ).toBeVisible();
    await picture(driver, "08-driver-first-stop");
    await expect(rider.getByText("Passed Fern Valley").first()).toBeVisible(
      NEXT_ANSWER
    );
    await expect(
      rider.getByText("1 more stop before yours").first()
    ).toBeVisible();
    await picture(rider, "09-rider-sees-the-bus");
  });

  await test.step("without network a stop waits on the phone, then goes out", async () => {
    await keptOnPhone(driver);
    await driver.context().setOffline(true);
    await markStop(driver, "Old Mill Junction");
    await expect(driver.getByText(WAITING).first()).toBeVisible();
    await picture(driver, "10-driver-without-network");
    // The phone app opens without network and still knows the run and the mark.
    await driver.reload();
    await driver.getByRole("button", { name: "Go on with this run" }).click();
    await expect(
      driver.getByRole("button", { name: atStop("Palm Row") })
    ).toBeVisible();
    await expect(driver.getByText(WAITING).first()).toBeVisible();
    await picture(driver, "11-driver-opened-without-network");
    await driver.context().setOffline(false);
    await expect(driver.getByText(WAITING)).toHaveCount(0, NEXT_ANSWER);
    await expect(
      rider.getByText("Passed Old Mill Junction").first()
    ).toBeVisible(NEXT_ANSWER);
    await expect(rider.getByText("Your stop is next.").first()).toBeVisible();
    await picture(rider, "12-rider-stop-is-next");
  });

  await test.step("the rider checks in and takes it back", async () => {
    await rider.getByRole("button", { name: "I am on the bus" }).click();
    await expect(rider.getByText(CHECKED_IN).first()).toBeVisible();
    await picture(rider, "13-rider-checked-in");
    const page = await office(browser, "officer");
    await openRun(page, start);
    await expect(page.getByText("1 person checked in.").first()).toBeVisible();
    await picture(page, "14-office-under-way");
    await rider.getByRole("button", { name: "I am not on this bus" }).click();
    await expect(
      rider.getByRole("button", { name: "I am on the bus" })
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByText("Nobody has checked in.").first()
    ).toBeVisible();
    await page.context().close();
  });

  await test.step("the driver undoes a stop, marks it again and ends the run", async () => {
    await markStop(driver, "Palm Row");
    await press(driver.getByRole("button", { name: "Undo Palm Row" }));
    await picture(driver, "15-driver-undone");
    await markStop(driver, "Palm Row");
    await markStop(driver, "Coral Bay");
    await markStop(driver, "Airport, staff gate");
    await press(driver.getByRole("button", { name: "End run" }));
    await expect(
      driver.getByRole("heading", { name: RUN_ENDED })
    ).toBeVisible();
    await picture(driver, "16-driver-ended");
  });

  await test.step("the office cancels a run: rider and driver see it", async () => {
    await rider.getByRole("button", { exact: true, name: "Home" }).click();
    await expect(rider.getByText(clockOf(cancelled)).first()).toBeVisible();
    const page = await office(browser, "officer");
    await openRun(page, cancelled);
    await page.getByRole("button", { name: "Cancel this run" }).click();
    const form = page.getByRole("dialog", { name: "Cancel this run?" });
    await form.getByLabel("Reason").fill(REASON);
    await picture(page, "17-office-cancel");
    await form.getByRole("button", { name: "Cancel the run" }).click();
    await expect(form).toBeHidden();
    await expect(page.getByText(REASON).first()).toBeVisible();
    await picture(page, "18-office-cancelled");
    await page.context().close();

    await expect(
      rider.getByText(`The ${shown(cancelled)} bus is cancelled`).first()
    ).toBeVisible(NEXT_ANSWER);
    await expect(rider.getByText(REASON).first()).toBeVisible();
    await expect(rider.getByText(clockOf(later)).first()).toBeVisible();
    await picture(rider, "19-rider-sees-cancelled");

    await driver.getByRole("button", { name: "Show today's runs" }).click();
    await expect(
      driver.getByText("Cancelled, do not drive").first()
    ).toBeVisible(NEXT_ANSWER);
    await picture(driver, "20-driver-sees-cancelled");
  });

  await test.step("the rider opens the app again without network: still cancelled", async () => {
    await keptOnPhone(rider);
    await rider.context().setOffline(true);
    await rider.reload();
    await rider.getByRole("button", { exact: true, name: "Home" }).click();
    await expect(
      rider.getByText(`The ${shown(cancelled)} bus is cancelled`).first()
    ).toBeVisible();
    await picture(rider, "21-rider-cancelled-without-network");
    await rider.context().setOffline(false);
  });

  await test.step("the rider opens Me and stays signed in", async () => {
    await rider.getByRole("button", { exact: true, name: "Me" }).click();
    await expect(rider.getByText("None in force.")).toBeVisible();
    await picture(rider, "22-rider-me");
    await rider.reload();
    await expect(
      rider.getByRole("heading", { level: 1, name: "Palm Row" })
    ).toBeVisible();
  });

  await test.step("who may only look has no button that changes something", async () => {
    const page = await office(browser, "viewer");
    await openRun(page, later);
    await expect(page.getByText("No driver set").first()).toBeVisible();
    await expect(page.getByRole("button", { name: CHANGES })).toHaveCount(0);
    await picture(page, "23-viewer");
    await page.context().close();
  });
});
