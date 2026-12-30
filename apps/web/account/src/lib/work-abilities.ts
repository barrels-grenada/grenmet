/**
 * What a member of staff can do, in their own words. The permission keys are for
 * administrators ("Access" lists them all); this names the ones a new person asks
 * about on the first day. A key that is not here is left out, never shown raw.
 */
const ABILITIES: readonly (readonly [words: string, ...keys: string[]])[] = [
  ["See the roster", "roster.view"],
  ["Ask for leave", "leave.request.create.self"],
  ["Send in your hours", "timesheet.submit.self"],
  ["Ask to swap a shift", "shift_swap.request.create.self"],
  ["Answer leave requests", "leave.request.action"],
  ["Approve hours", "timesheet.approve"],
  ["Make the roster", "roster.manage"],
  ["Record weather observations", "eregister.observe"],
  ["Accept weather observations", "eregister.observations.accept"],
  ["Draft weather products", "wxproducts.products.draft"],
  ["Publish weather products", "wxproducts.products.publish"],
  ["Draft warnings", "cap.alert.create"],
  ["Approve warnings", "cap.alert.approve"],
  ["Record cleaning work", "janitorial.work"],
  ["Manage cleaning staff and shifts", "janitorial.staff.manage"],
  ["Manage staff records", "hr.employment.manage"],
];

/** Holding any of these shows somebody else's pay. */
const OTHERS_PAY = [
  "hr.payroll.approve",
  "hr.payroll.export",
  "hr.payroll.prepare",
  "hr.payroll.rates.manage",
  "hr.payroll.read.amounts",
  "hr.payroll.read.department",
];

export function abilities(keys: readonly string[]): readonly string[] {
  const held = new Set(keys);
  return ABILITIES.filter(([, ...needed]) =>
    needed.some((key) => held.has(key))
  ).map(([words]) => words);
}

export function seesOthersPay(keys: readonly string[]): boolean {
  return OTHERS_PAY.some((key) => keys.includes(key));
}
