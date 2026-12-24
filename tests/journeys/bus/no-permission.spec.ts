import { expect, test } from "../../kit";
import { OFFICE, office, phone, picture } from "./bus-people";

test("somebody without a staff bus role sees no run, no driver and no rider", {
  tag: "@journey-staff-bus-refused",
}, async ({ browser }) => {
  const desk = await office(browser, "nobody");
  await desk.goto("/bus");
  await expect(
    desk.getByRole("heading", { name: "Bus portal access needed" })
  ).toBeVisible();
  await picture(desk, "22-office-refused");
  for (const path of ["runs", "drivers"]) {
    const answer = await desk.request.get(
      `${OFFICE}/api/v1/transport/admin/${path}`
    );
    expect(answer.status(), path).toBe(403);
  }

  const app = await phone(browser, "nobody");
  await expect(
    app.getByRole("heading", { name: "You are not on the staff bus list yet" })
  ).toBeVisible();
  await expect(app.getByRole("navigation", { name: "Bus" })).toBeHidden();
  await picture(app, "23-phone-refused");
});
