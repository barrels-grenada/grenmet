import { expect, test } from "../../kit";

const ADMIN_HOME = /localhost:3012\/?$/u;
const SEARCHED_URL = /[?&]q=/u;

test("a Barrels superuser creates an organisation then finds it by searching the list", {
  tag: ["@journey-admin-organisation-search"],
}, async ({ data, page }) => {
  await page.goto("/auth/start");
  await expect(page).toHaveURL(ADMIN_HOME);

  const name = data.name("Journey find");

  await page.goto("/organisations/new");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByRole("button", { name: "Create organisation" }).click();
  await expect(page.getByText("Organisation created.")).toBeVisible();

  await page.goto("/organisations");
  await expect(
    page.getByRole("heading", { level: 1, name: "Organisations" })
  ).toBeVisible();
  const filter = page.getByRole("form", { name: "Filter organisations" });
  await filter.getByLabel("Search").fill(name);
  await filter.getByRole("button", { name: "Filter" }).click();

  await expect(page).toHaveURL(SEARCHED_URL);
  await expect(page.getByRole("link", { name })).toBeVisible();
});
