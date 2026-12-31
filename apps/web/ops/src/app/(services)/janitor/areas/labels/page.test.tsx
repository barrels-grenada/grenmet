import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({
  getJanitorialAccess: vi.fn(),
  getJanitorialAreaQr: vi.fn(),
  getJanitorialCatalogue: vi.fn(),
}));
vi.mock("@/db/janitorial/queries", () => queries);
const { env } = vi.hoisted(() => ({
  env: { JANITOR_APP_URL: undefined as string | undefined },
}));
vi.mock("@/lib/env", () => ({ env }));

import { qrMatrix } from "@/lib/janitorial/qr";
import {
  catalogue,
  managerAccess,
  viewerAccess,
} from "@/lib/janitorial/test-fixtures";
import JanitorLabelsPage from "./page";

const APP = "https://janitor.example.com";
const signedPath = (id: number) =>
  `/a/v1.GND-A${String(id).padStart(4, "0")}.c2lnbmF0dXJl`;

async function renderPage(
  params: Record<string, string> = {},
  access = managerAccess
) {
  queries.getJanitorialAccess.mockResolvedValue(access);
  queries.getJanitorialCatalogue.mockResolvedValue(catalogue);
  queries.getJanitorialAreaQr.mockImplementation((id: number) =>
    Promise.resolve({ path: signedPath(id) })
  );
  render(await JanitorLabelsPage({ searchParams: Promise.resolve(params) }));
}

/** What the printed label for this area says to a scanner. */
function drawn(code: string) {
  const [label] = screen.getAllByRole("img", { name: `QR code for ${code}` });
  return label?.querySelector("path")?.getAttribute("d");
}

beforeEach(() => {
  vi.clearAllMocks();
  env.JANITOR_APP_URL = APP;
});

describe("JanitorLabelsPage", () => {
  it("prints the signed address of each area, which the API accepts", async () => {
    await renderPage();

    expect(drawn("GND-A0010")).toBe(qrMatrix(`${APP}${signedPath(10)}`).path);
    expect(drawn("GND-A0011")).toBe(qrMatrix(`${APP}${signedPath(11)}`).path);
    expect(drawn("GND-A0010")).not.toBe(qrMatrix(`${APP}/a/GND-A0010`).path);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("starts with the first building and leaves areas out of use away", async () => {
    await renderPage();

    expect(
      screen.getByText("2 labels on 1 Letter page.", { exact: false })
    ).toBeInTheDocument();
    expect(screen.queryByText("GND-A0012")).toBeNull();
    expect(
      within(screen.getByRole("list", { name: "Labels" })).getAllByRole(
        "listitem"
      )
    ).toHaveLength(2);
    expect(queries.getJanitorialAreaQr.mock.calls).toEqual([[10], [11]]);
  });

  it("shows the labels of the chosen building", async () => {
    await renderPage({ building: "3" });

    expect(
      screen.getByText("1 label on 1 Letter page.", { exact: false })
    ).toBeInTheDocument();
    const choice = screen.getByRole("combobox", { name: "Building" });
    expect(choice).toHaveValue("3");
    expect(within(choice).getAllByRole("option")).toHaveLength(2);
  });

  it("warns before printing when the app's address is missing", async () => {
    env.JANITOR_APP_URL = undefined;
    await renderPage();

    expect(drawn("GND-A0010")).toBe(qrMatrix(signedPath(10)).path);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Do not put these labels up yet"
    );
  });

  it("prints nothing when one label cannot be signed", async () => {
    queries.getJanitorialAccess.mockResolvedValue(managerAccess);
    queries.getJanitorialCatalogue.mockResolvedValue(catalogue);
    queries.getJanitorialAreaQr.mockImplementation((id: number) =>
      id === 11
        ? Promise.reject(new Error("unavailable"))
        : Promise.resolve({ path: signedPath(id) })
    );
    await expect(
      JanitorLabelsPage({ searchParams: Promise.resolve({}) })
    ).rejects.toThrow("unavailable");
  });

  it("explains the missing right to somebody who may only look", async () => {
    await renderPage({}, viewerAccess);

    expect(
      screen.getByRole("heading", { name: "Janitor labels access needed" })
    ).toBeInTheDocument();
    expect(queries.getJanitorialAreaQr).not.toHaveBeenCalled();
  });
});
