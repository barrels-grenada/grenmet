/**
 * Finds a coded report by its whole text: `getByText(codedReport("AAXX ..."))`.
 * Its groups stand in elements of their own, so a plain text query finds nothing,
 * and a "not shown" check with one would always pass.
 */
export function codedReport(wanted: string | RegExp) {
  return (_content: string, element: Element | null) => {
    if (element?.tagName !== "CODE" && element?.tagName !== "TD") return false;
    const text = element.textContent ?? "";
    return typeof wanted === "string" ? text === wanted : wanted.test(text);
  };
}
