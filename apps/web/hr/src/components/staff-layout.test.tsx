import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { AdminShellFrame } from "@barrelsgd/admin-kit/components/admin-shell-frame";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Browser } from "../../../../../tests/kit/chromium";
import { chromium } from "../../../../../tests/kit/chromium";
import { processEnv } from "../../../../../tests/kit/env";
import { StaffList } from "./staff-list";
import { getStaffStatus, StaffStatusNotice } from "./staff-status";

vi.mock("next/navigation", () => ({
  usePathname: () => "/gaa/staff",
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("@barrelsgd/theme/components/preferences-provider", () => ({
  usePreferencesStore: (select: (state: { isSynced: boolean }) => unknown) =>
    select({ isSynced: false }),
}));

const TODAY = "2026-12-28";
const LAST_STAFF_LINK = /^Staff 30\b/u;
const STAFF = {
  user_id: "ada",
  name: "Ada Example",
  email: "ada@example.com",
  number: "S-001",
  department_id: "",
  grade_id: "",
  mailbox_ready: false,
  email_verified: true,
  employment_ready: true,
  status: "ready",
};

function shell(children: ReactNode) {
  return renderToStaticMarkup(
    <AdminShellFrame
      brand={{ name: "HR", href: "/gaa" }}
      collapsible="offcanvas"
      defaultOpen={false}
      layoutControls={false}
      navigation={[
        {
          id: "hr",
          items: [
            { id: "staff", title: "Staff", url: "/gaa/staff", tab: true },
          ],
        },
      ]}
      search={false}
      themeSwitcher={false}
      user={{
        user: { email: STAFF.email, name: STAFF.name },
        signOut: { action: "/auth/logout" },
      }}
      variant="inset"
    >
      {children}
    </AdminShellFrame>
  );
}

// Use a locally installed Chromium and the real HR stylesheet.
const executablePath = processEnv.HR_TEST_CHROMIUM;

describe.skipIf(!executablePath)("staff at 390 px", () => {
  let browser: Browser;
  let css: string;

  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const tailwindPath = require.resolve("@tailwindcss/postcss");
    const postcss = createRequire(tailwindPath)("postcss");
    const from = resolve("src/app/globals.css");
    const result = await postcss([
      require(tailwindPath)({ optimize: false }),
    ]).process(await readFile(from, "utf8"), { from });
    css = result.css;
    browser = await chromium.launch({ executablePath });
  });

  afterAll(async () => {
    await browser?.close();
  });

  async function phone(children: ReactNode) {
    const page = await browser.newPage({
      viewport: { width: 390, height: 700 },
      hasTouch: true,
      offline: true,
    });
    await page.setContent(shell(children));
    await page.addStyleTag({ content: css });
    return page;
  }

  it("keeps the last staff link clear of the bottom tabs", async () => {
    const staff = Array.from({ length: 30 }, (_, index) => ({
      ...STAFF,
      name: `Staff ${index + 1}`,
      user_id: String(index + 1),
    }));
    const page = await phone(
      <StaffList
        account="reader"
        departments={[]}
        grades={[]}
        orgSlug="gaa"
        staff={staff}
        today={TODAY}
      />
    );
    try {
      const link = page.getByRole("link", { name: LAST_STAFF_LINK });
      const tabs = page.getByRole("navigation", { name: "Main" });
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      const row = await link.boundingBox();
      const bar = await tabs.boundingBox();
      expect(row && bar && row.y + row.height <= bar.y).toBe(true);
      await link.evaluate((element) => {
        element.addEventListener("click", (event) => {
          event.preventDefault();
          element.setAttribute("data-tapped", "");
        });
      });
      await link.tap();
      expect(await link.getAttribute("data-tapped")).toBe("");
    } finally {
      await page.close();
    }
  });

  it("wraps a long first name inside the email warning", async () => {
    const name = "Alexandria".repeat(12);
    const page = await phone(
      <StaffStatusNotice
        status={getStaffStatus(
          { ...STAFF, name, email_verified: false },
          TODAY
        )}
      />
    );
    try {
      const warning = page.getByText(
        `${name} still has to confirm this address.`
      );
      const fits = await warning.evaluate((text) => {
        const card = text.parentElement?.parentElement;
        const right = card?.getBoundingClientRect().right ?? 0;
        const range = document.createRange();
        range.selectNodeContents(text);
        return Array.from(range.getClientRects()).every(
          (rect) => rect.right <= right
        );
      });
      expect(fits).toBe(true);
    } finally {
      await page.close();
    }
  });
});
