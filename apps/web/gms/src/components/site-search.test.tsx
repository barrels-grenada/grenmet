import { readFileSync } from "node:fs";
import path from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { SiteSearch } from "@/components/site-search";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const reportError = vi.fn();
vi.mock("@/lib/report-error", () => ({
  reportError: (...args: unknown[]) => reportError(...args),
}));

// The dialog is fetched on first use. Warm its file once so the tests of the
// search itself do not wait on a cold import under a loaded parallel run. The
// not-yet-loaded paths have their own tests below, with a loader they control.
beforeAll(async () => {
  await import("@/components/site-search-dialog");
});

const SATELLITE = /^Satellite/u;
const SARGASSUM = /Sargassum season/u;

beforeEach(() => {
  // cmdk measures and scrolls its list; jsdom has neither API.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
  );
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        articles: [
          {
            title: "Sargassum season",
            summary: "What to expect",
            href: "/explore/news/sargassum-season",
            section: "Stories",
          },
        ],
      })
    )
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  push.mockReset();
  reportError.mockReset();
});

describe("SiteSearch", () => {
  it("opens with the / key and goes to the chosen page", async () => {
    const user = userEvent.setup();
    render(<SiteSearch />);

    await user.keyboard("/");
    const input = await screen.findByRole("combobox", {
      name: "Search the GMS website",
    });
    await user.type(input, "satellite");

    await user.click(await screen.findByRole("option", { name: SATELLITE }));
    expect(push).toHaveBeenCalledWith("/weather/satellite");
  });

  it("searches published articles too", async () => {
    const user = userEvent.setup();
    render(<SiteSearch />);
    await user.click(screen.getByRole("button", { name: "Search the site" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/search"));

    await user.type(
      await screen.findByRole("combobox", { name: "Search the GMS website" }),
      "sargassum season"
    );
    expect(
      await screen.findByRole("option", { name: SARGASSUM })
    ).toBeInTheDocument();
  });

  it("still searches pages when the article feed fails", async () => {
    // Replaces only fetch; ResizeObserver from beforeEach stays stubbed.
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("offline")))
    );
    const user = userEvent.setup();
    render(<SiteSearch />);
    await user.click(screen.getByRole("button", { name: "Search the site" }));
    await user.type(
      await screen.findByRole("combobox", { name: "Search the GMS website" }),
      "satellite"
    );
    expect(
      await screen.findByRole("option", { name: SATELLITE })
    ).toBeInTheDocument();
  });

  it("renders only the button until search is opened", () => {
    render(<SiteSearch />);
    expect(
      screen.getByRole("button", { name: "Search the site" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not open from the / key while the visitor is typing", async () => {
    const user = userEvent.setup();
    render(
      <>
        <SiteSearch />
        <input aria-label="Another field" />
      </>
    );
    await user.type(screen.getByLabelText("Another field"), "a/b");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("Another field")).toHaveValue("a/b");
  });

  it("closes on Escape and opens again", async () => {
    const user = userEvent.setup();
    render(<SiteSearch />);
    await user.click(screen.getByRole("button", { name: "Search the site" }));
    await screen.findByRole("combobox", { name: "Search the GMS website" });

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());

    await user.keyboard("/");
    expect(
      await screen.findByRole("combobox", { name: "Search the GMS website" })
    ).toBeInTheDocument();
  });

  it("keeps the dialog code out of the file every page loads", () => {
    const source = readFileSync(
      path.resolve(import.meta.dirname, "site-search.tsx"),
      "utf8"
    );
    expect(source).toContain('import("@/components/site-search-dialog")');
    expect(source).not.toContain("components/ui/command");
    expect(source).not.toContain("@/lib/search");
    // A lazy component caches a failed download and throws it into the page.
    expect(source).not.toContain("next/dynamic");
    expect(source).not.toContain("lazy(");
  });
});

describe("SiteSearch before the dialog has loaded", () => {
  type Dialog = (props: {
    onOpenChange: (open: boolean) => void;
    open: boolean;
  }) => React.ReactNode;

  function FakeDialog({ open }: { open: boolean }) {
    return open ? <div aria-label="Fake search" role="dialog" /> : null;
  }

  /** A download the test finishes or fails by hand. */
  function deferred() {
    let resolve: (dialog: Dialog) => void = () => undefined;
    let reject: (error: Error) => void = () => undefined;
    const promise = new Promise<Dialog>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    return { promise, reject, resolve };
  }

  it("says it is loading on a slow download, then opens", async () => {
    const user = userEvent.setup();
    const download = deferred();
    const load = vi.fn(() => download.promise);
    render(<SiteSearch load={load} />);
    const button = screen.getByRole("button", { name: "Search the site" });
    expect(button).toHaveAttribute("aria-busy", "false");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();

    await user.click(button);
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Loading search…");
    expect(screen.queryByRole("dialog")).toBeNull();

    // Asking again while it loads does not start a second download.
    await user.keyboard("/");
    expect(load).toHaveBeenCalledTimes(1);

    download.resolve(FakeDialog);
    expect(
      await screen.findByRole("dialog", { name: "Fake search" })
    ).toBeInTheDocument();
    expect(button).toHaveAttribute("aria-busy", "false");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(push).not.toHaveBeenCalled();
  });

  it("goes to the search page when the download fails, without throwing", async () => {
    const user = userEvent.setup();
    const failure = new Error("Failed to load chunk");
    const load = vi.fn(() => Promise.reject(failure));
    render(<SiteSearch load={load} />);
    const button = screen.getByRole("button", { name: "Search the site" });

    await user.click(button);

    await waitFor(() => expect(push).toHaveBeenCalledWith("/search"));
    expect(reportError).toHaveBeenCalledWith(failure, "site-search");
    // The page is still there: the button is back to rest, nothing opened.
    expect(button).toHaveAttribute("aria-busy", "false");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks for the dialog again on the next open after a failure", async () => {
    const load = vi
      .fn<() => Promise<Dialog>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(FakeDialog);
    render(<SiteSearch load={load} />);
    const button = screen.getByRole("button", { name: "Search the site" });

    // A bare click: no hover or focus first, so warming does not use up the
    // failed download before the open does.
    fireEvent.click(button);
    await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    expect(load).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(button).toHaveAttribute("aria-busy", "false"));

    fireEvent.click(button);
    expect(
      await screen.findByRole("dialog", { name: "Fake search" })
    ).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("does not pull back a visitor who left before the download failed", async () => {
    const download = deferred();
    const failure = new Error("Failed to load chunk");
    const { unmount } = render(<SiteSearch load={() => download.promise} />);
    fireEvent.click(screen.getByRole("button", { name: "Search the site" }));

    unmount();
    download.reject(failure);

    await waitFor(() =>
      expect(reportError).toHaveBeenCalledWith(failure, "site-search")
    );
    expect(push).not.toHaveBeenCalled();
  });

  it("does not leave an unhandled rejection when reporting itself fails", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    reportError.mockImplementation(() => {
      throw new Error("reporting is down");
    });
    render(<SiteSearch load={() => Promise.reject(new Error("offline"))} />);
    const button = screen.getByRole("button", { name: "Search the site" });

    fireEvent.click(button);

    // The visitor still reaches the search page.
    await waitFor(() => expect(push).toHaveBeenCalledWith("/search"));
    await waitFor(() => expect(button).toHaveAttribute("aria-busy", "false"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("stays quiet when warming fails, and a later open tries again", async () => {
    const user = userEvent.setup();
    const load = vi
      .fn<() => Promise<Dialog>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(FakeDialog);
    render(<SiteSearch load={load} />);
    const button = screen.getByRole("button", { name: "Search the site" });

    await user.hover(button);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    expect(push).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();

    await user.click(button);
    expect(
      await screen.findByRole("dialog", { name: "Fake search" })
    ).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });
});
