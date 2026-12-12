// Writes a copy of a Trivy JSON report that keeps only vulnerabilities with a
// fixed version (the same rule as check-vulnerabilities.mjs). The copy is
// converted to SARIF for the Security tab; the full report stays the evidence.
// Usage: node scripts/ci/filter-fixable-findings.mjs <in.json> <out.json>

import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function filterFixable(report) {
  if (!(report && typeof report === "object" && !Array.isArray(report))) {
    throw new Error("Trivy report must be a JSON object");
  }
  const results = (report.Results ?? []).map((result) => {
    if (!Array.isArray(result.Vulnerabilities)) return result;
    return {
      ...result,
      Vulnerabilities: result.Vulnerabilities.filter(
        (finding) =>
          typeof finding?.FixedVersion === "string" &&
          finding.FixedVersion.trim() !== ""
      ),
    };
  });
  return { ...report, Results: results };
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [input, output] = process.argv.slice(2);
  if (!(input && output)) {
    console.error("Usage: filter-fixable-findings.mjs <in.json> <out.json>");
    process.exit(2);
  }
  writeFileSync(
    output,
    JSON.stringify(filterFixable(JSON.parse(readFileSync(input, "utf8"))))
  );
}
