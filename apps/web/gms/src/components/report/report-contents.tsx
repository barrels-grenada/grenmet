"use client";

import { useEffect, useState } from "react";

export interface ReportPart {
  heading: string;
  id: string;
}

/**
 * The parts of a report as a row of links in the report bar,
 * with the part being read marked. Plain links to places on the page, so it
 * works without scripts and in a printed or saved copy.
 */
export function ReportContents({ parts }: { parts: readonly ReportPart[] }) {
  const [reading, setReading] = useState(parts[0]?.id);

  useEffect(() => {
    const seen = new IntersectionObserver(
      (entries) => {
        const entry = entries.find((item) => item.isIntersecting);
        if (entry) setReading(entry.target.id);
      },
      // A band just under the bar: the part crossing it is the one being read.
      { rootMargin: "-25% 0px -65% 0px" }
    );
    for (const { id } of parts) {
      const part = document.getElementById(id);
      if (part) seen.observe(part);
    }
    return () => seen.disconnect();
  }, [parts]);

  return (
    <nav
      aria-label="In this report"
      className="bg-background border-gm-border -mx-4 [scrollbar-width:none] overflow-x-auto border-b px-4 sm:mx-0 sm:px-0"
    >
      <ul className="flex gap-5">
        {parts.map(({ heading, id }) => (
          <li className="shrink-0" key={id}>
            <a
              aria-current={reading === id ? "location" : undefined}
              className="text-body leading-body text-gm-text-secondary aria-[current]:border-gm-blue aria-[current]:text-gm-heading focus-visible:shadow-gm-focus flex min-h-11 items-center border-b-2 border-transparent font-semibold outline-none"
              href={`#${id}`}
            >
              {heading}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
