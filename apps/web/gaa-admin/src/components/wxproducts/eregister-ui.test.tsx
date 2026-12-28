// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SECTION_0, SECTION_1 } from "./eregister-layout";
import { CodedReport, RegisterTable } from "./eregister-ui";

describe("CodedReport", () => {
  function shown(text: string) {
    const { container } = render(<CodedReport text={text} />);
    const whole = [...container.querySelectorAll(".whitespace-nowrap")];
    return { container, whole: whole.map((group) => group.textContent) };
  }

  it("keeps every group whole, so a minus never parts from its weather", () => {
    const { whole } = shown("9999 -SHRA SCT018 28/21 Q1013=");
    expect(whole).toEqual(["9999", "-SHRA", "SCT018", "28/21", "Q1013="]);
  });

  it("leaves the text as it is, with its spaces and its plain hyphen", () => {
    const text = " METAR TGPY  301200Z\n-SHRA  ///// = ";
    expect(shown(text).container.textContent).toBe(text);
  });

  it("lets a long text without spaces break, so it stays in its box", () => {
    const { container, whole } = shown(`RMK ${"X".repeat(60)}`);
    expect(whole).toEqual(["RMK"]);
    expect(container.textContent).toBe(`RMK ${"X".repeat(60)}`);
  });
});

describe("RegisterTable", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("lets the keyboard reach and scroll a table that is only read", () => {
    render(<RegisterTable section={SECTION_0} values={{}} />);
    const area = screen.getByRole("region", { name: SECTION_0.title });
    expect(area).toHaveAttribute("tabindex", "0");
  });

  it("adds no stop between the fields of an entry", () => {
    render(
      <RegisterTable
        renderValue={() => <input aria-label="Station" />}
        section={SECTION_0}
        values={{}}
      />
    );
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("shows more columns only while the scroll area has room to scroll right", () => {
    const resize = {
      disconnect: vi.fn(),
      notify: (): void => undefined,
      observe: vi.fn(),
    };
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resize.notify = callback;
        }
        disconnect = resize.disconnect;
        observe = resize.observe;
      }
    );
    const { container, unmount } = render(
      <RegisterTable section={SECTION_1} values={{}} />
    );
    const hint = () => container.querySelector('[data-slot="scroll-hint"]');
    const area = screen.getByRole("region", { name: SECTION_1.title });
    let scrollWidth = 1200;
    const readScrollWidth = vi.fn(() => scrollWidth);
    Object.defineProperties(area, {
      clientWidth: { value: 390 },
      scrollLeft: { value: 0, writable: true },
      scrollWidth: { get: readScrollWidth },
    });
    const removeListener = vi.spyOn(area, "removeEventListener");

    act(() => resize.notify());
    expect(hint()).toHaveTextContent("More →");
    expect(resize.observe).toHaveBeenCalledWith(area);
    expect(resize.observe).toHaveBeenCalledWith(screen.getByRole("table"));

    area.scrollLeft = 810;
    fireEvent.scroll(area);
    expect(hint()).toBeNull();

    area.scrollLeft = 0;
    fireEvent.scroll(area);
    expect(hint()).toHaveTextContent("More →");

    scrollWidth = 390;
    act(() => resize.notify());
    expect(hint()).toBeNull();

    scrollWidth = 1200;
    act(() => resize.notify());
    expect(hint()).toHaveTextContent("More →");

    unmount();
    expect(removeListener).toHaveBeenCalledWith("scroll", expect.any(Function));
    expect(resize.disconnect).toHaveBeenCalledOnce();
    readScrollWidth.mockClear();
    fireEvent.scroll(area);
    expect(readScrollWidth).not.toHaveBeenCalled();
  });
});
