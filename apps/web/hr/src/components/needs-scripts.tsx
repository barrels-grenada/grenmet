/** Forms wait for scripts to show and to answer, so say what is missing. */
export function NeedsScripts() {
  return (
    <noscript>
      <p className="border-b p-4 text-sm">
        Forms on this site need JavaScript. Turn it on in your browser, then
        load this page again.
      </p>
    </noscript>
  );
}
