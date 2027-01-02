"use client";

import { useState } from "react";

/**
 * The airport of one log and the box that confirms it. Another choice clears
 * the box, so a tick always stands for the airport that is shown.
 */
export function AirportChoice({
  choices,
  className,
  current,
  log,
}: Readonly<{
  /** The look of the list. */
  className: string;
  choices: { code: string; name: string }[];
  current: string;
  log: string;
}>) {
  const [confirmed, setConfirmed] = useState(false);
  return (
    <>
      <label className="block">
        Airport<span className="sr-only"> of {log}</span>
        <select
          className={className}
          defaultValue={current}
          name="airport"
          onChange={() => setConfirmed(false)}
        >
          {choices.map(({ code, name }) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex min-h-12 items-center gap-3">
        <input
          checked={confirmed}
          className="size-5 shrink-0"
          data-no-draft=""
          name="confirmed"
          onChange={(event) => setConfirmed(event.target.checked)}
          required
          type="checkbox"
          value="yes"
        />
        <span>
          This is the right airport<span className="sr-only"> for {log}</span>.
          It can’t be changed once a daily report of it is sent.
        </span>
      </label>
    </>
  );
}
