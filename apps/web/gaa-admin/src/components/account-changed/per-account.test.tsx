import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ANN = { email: "ann@example.test", full_name: "Ann", id: "account-ann" };
const BEN = { email: "ben@example.test", full_name: "Ben", id: "account-ben" };
const mocks = vi.hoisted(() => ({
  path: "/",
  refresh: vi.fn(),
  staffMe: vi.fn(),
  user: {} as object,
}));
vi.mock("@barrelsgd/auth", () => ({ useSessionUser: () => mocks.user }));
vi.mock("@barrelsgd/api-client", () => ({
  authGetStaffMe: mocks.staffMe,
  configureApiClient: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => mocks.path,
  useRouter: () => ({ refresh: mocks.refresh }),
}));

const PAGE_RETURN = /^ {2,4}return (\w+\(|.*)/gmu;
const READS_ON_THE_SERVER =
  /\b(?:loadPayroll|loadDashboard|loadEffectiveAccess)\b/u;
const GO_ON = "Go on as Ben";
const notes = () => screen.queryByLabelText<HTMLInputElement>("Notes");

/** A tab that was just loaded: nothing is remembered from the one before. */
async function openTab() {
  vi.resetModules();
  const { PerAccount } = await import("./per-account");
  return (label = "Notes") => (
    <PerAccount>
      <input aria-label={label} />
    </PerAccount>
  );
}

/** Who is signed in by now, whatever the layout was read for. */
function serverKnows(user: typeof ANN) {
  mocks.staffMe.mockResolvedValue({ data: user, response: { status: 200 } });
}

beforeEach(() => {
  mocks.user = ANN;
  mocks.path = "/";
  mocks.refresh.mockClear();
  mocks.staffMe.mockReset();
  serverKnows(ANN);
});

it("keeps the page and what was typed while the same person reads it again", async () => {
  const page = await openTab();
  const { rerender } = render(page());
  fireEvent.change(notes() as HTMLInputElement, { target: { value: "Haze" } });
  rerender(page());
  expect(notes()?.value).toBe("Haze");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("stops when a refresh brings another person's page", async () => {
  const page = await openTab();
  const { rerender } = render(page());
  mocks.user = BEN;
  rerender(page());
  expect(notes()).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain(
    "Ben is signed in now"
  );
  expect(screen.getByRole("button", { name: GO_ON })).toBeTruthy();

  // The first person signed in again in another tab and comes back to this one.
  fireEvent.focus(window);
  expect(mocks.refresh).toHaveBeenCalledOnce();
  mocks.user = ANN;
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  rerender(page());
  vi.unstubAllGlobals();
  // The page comes back with a full load: what was read for Ben is still in memory.
  expect(notes()).toBeNull();
  expect(reload).toHaveBeenCalledOnce();
});

it("still stops when the layout was left and opened again", async () => {
  const page = await openTab();
  render(page()).unmount();
  mocks.user = BEN;
  render(page());
  expect(notes()).toBeNull();
  expect(screen.getByRole("button", { name: GO_ON })).toBeTruthy();
});

it("asks nothing of the person who loads the page", async () => {
  mocks.user = ANN;
  render((await openTab())()).unmount();
  mocks.user = BEN;
  render((await openTab())());
  expect(notes()).toBeTruthy();
});

it("has the calls of the tab name the account that opened it, also after a refresh", async () => {
  const page = await openTab();
  const { accountHeaders } = await import("@/lib/api");
  expect(accountHeaders()).toEqual({});
  const { rerender } = render(page());
  expect(accountHeaders()).toEqual({ "x-page-account": ANN.id });
  mocks.user = BEN;
  rerender(page());
  expect(accountHeaders()).toEqual({ "x-page-account": ANN.id });
});

describe("a link inside the app, which keeps the layout", () => {
  /** Ann's tab, on another page after a link. */
  async function followLink() {
    const page = await openTab();
    const { rerender } = render(page());
    expect(mocks.staffMe).not.toHaveBeenCalled();
    mocks.path = "/hr";
    rerender(page());
    await waitFor(() => expect(mocks.staffMe).toHaveBeenCalledOnce());
    return { again: () => rerender(page()) };
  }

  it("reads the layout again when another person is signed in by then, and asks", async () => {
    serverKnows(BEN);
    const { again } = await followLink();
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
    // What the refresh brings: the layout of the person who is signed in.
    mocks.user = BEN;
    again();
    expect(notes()).toBeNull();
    expect(screen.getByRole("button", { name: GO_ON })).toBeTruthy();
    expect(mocks.staffMe).toHaveBeenCalledOnce();
  });

  it.each([401, 403])("reads the layout again after a %i", async (status) => {
    mocks.staffMe.mockResolvedValue({
      data: undefined,
      response: { status },
    });
    await followLink();
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
  });

  it("leaves the page alone for the same person", async () => {
    await followLink();
    await Promise.resolve();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(notes()).toBeTruthy();
  });

  it("leaves the page alone when the server does not answer or fails", async () => {
    mocks.staffMe.mockRejectedValueOnce(new TypeError("fetch failed"));
    const { again } = await followLink();
    mocks.staffMe.mockResolvedValue({
      data: undefined,
      response: { status: 503 },
    });
    mocks.path = "/profile";
    again();
    await waitFor(() => expect(mocks.staffMe).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(notes()).toBeTruthy();
  });

  it("asks also when the link leads to another layout", async () => {
    const page = await openTab();
    render(page()).unmount();
    mocks.path = "/docs";
    serverKnows(BEN);
    render(page());
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
  });
});

describe("what a page read on the server", () => {
  async function openPageOf(first: typeof ANN) {
    vi.resetModules();
    mocks.user = first;
    const { PageOf, PerAccount } = await import("./per-account");
    return (user: typeof ANN) => (
      <PerAccount>
        <PageOf user={user}>
          <p>Net pay</p>
        </PageOf>
      </PerAccount>
    );
  }

  it("is shown to the person who opened the tab", async () => {
    const page = await openPageOf(ANN);
    render(page(ANN));
    expect(screen.getByText("Net pay")).toBeTruthy();
  });

  it("is never drawn for another person, while the layout is still of the first", async () => {
    const page = await openPageOf(ANN);
    // The question who is signed in gets no answer: the page does not wait for it.
    mocks.staffMe.mockRejectedValue(new Error("offline"));
    const { rerender } = render(page(ANN));
    mocks.path = "/hr/payroll/my-payslips";
    rerender(page(BEN));
    expect(screen.queryByText("Net pay")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain(
      "Ben is signed in now"
    );
    expect(screen.getByRole("button", { name: GO_ON })).toBeTruthy();
  });
});

describe("pages that read a person's records on the server", () => {
  const admin = path.resolve(import.meta.dirname, "../../app/(admin)");
  const pages = readdirSync(admin, { encoding: "utf8", recursive: true })
    .filter((file) => path.basename(file) === "page.tsx")
    .map((file) => [file, readFileSync(path.join(admin, file), "utf8")])
    .filter(
      ([file, code]) =>
        file === "page.tsx" || READS_ON_THE_SERVER.test(code ?? "")
    );

  it("are found", () => {
    expect(pages.length).toBeGreaterThanOrEqual(8);
  });

  it.each(pages)("%s says whom it was read for", (_file, code) => {
    const [, page = ""] = (code ?? "").split("export default ");
    const [body = ""] = page.split("\n}\n");
    // The returns of the page itself, not of a function inside it.
    const returns = [...body.matchAll(PAGE_RETURN)].map(([, start]) => start);
    expect(returns.length).toBeGreaterThan(0);
    expect(returns.filter((start) => start !== "ownPage(")).toEqual([]);
  });
});
