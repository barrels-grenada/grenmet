// Display helpers for the FastAPI janitorial catalogue (`/api/v1/janitorial/catalogue`).
// Parsing and seeding live in FastAPI (`scripts/seed_catalogues.py`).

/** Human-readable cadence, e.g. "2×/day", "3×/5 days", "Every 15 minutes". */
export function formatFrequency(freq: {
  count: number;
  periodValue: number;
  periodUnit: string;
}): string {
  if (freq.count === 1 && freq.periodUnit === "minute") {
    return freq.periodValue === 1
      ? "Every minute"
      : `Every ${freq.periodValue} minutes`;
  }
  const unit = freq.periodUnit === "minute" ? "min" : "day";
  const period = freq.periodValue === 1 ? unit : `${freq.periodValue} ${unit}s`;
  return `${freq.count}×/${period}`;
}

/** Occurrences per day for display: whole numbers from 10 up, else one decimal. */
export function formatPerDay(perDay: number): string {
  if (perDay >= 10) return Math.round(perDay).toLocaleString("en-GB");
  return String(Math.round(perDay * 10) / 10);
}
