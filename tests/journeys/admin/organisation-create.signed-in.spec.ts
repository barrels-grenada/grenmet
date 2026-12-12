import { expect, test } from "../../kit";

const ADMIN_HOME = /localhost:3012\/?$/u;
const CREATED_URL = /\/organisations\/[^/?]+\?notice=created$/u;

test("a Barrels superuser creates an organisation and lands on its page", {
  tag: ["@journey-admin-organisation-create"],
}, async ({ data, page }) => {
  await page.goto("/auth/start");
  await expect(page).toHaveURL(ADMIN_HOME);

  // A unique name and slug per run, so a stale page cannot pass for a new one.
  const name = data.name("Journey org");
  const slug = data.slug("journey-org");

  await page.goto("/organisations/new");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Slug (optional)").fill(slug);
  await page.getByRole("button", { name: "Create organisation" }).click();

  await expect(page).toHaveURL(CREATED_URL);
  await expect(page.getByText("Organisation created.")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
});
