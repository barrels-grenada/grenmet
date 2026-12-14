// Shared by the review gate and the PR queue; kept out of both so they do not
// import each other (and the review worker) in a cycle.

/** The same, from rulesets already parsed (for example read from dev on GitHub). */
export function requiredContextsFrom(rulesets) {
  try {
    // Same fallback as the review worker: until the snapshot lists `Protect dev`,
    // `Protect staging` carries the same required checks.
    const ruleset =
      rulesets.find((rule) => rule.name === "Protect dev") ??
      rulesets.find((rule) => rule.name === "Protect staging");
    const checks = ruleset?.rules.find(
      (rule) => rule.type === "required_status_checks"
    )?.parameters.required_status_checks;
    return checks ? new Set(checks.map((check) => check.context)) : null;
  } catch {
    return null;
  }
}
