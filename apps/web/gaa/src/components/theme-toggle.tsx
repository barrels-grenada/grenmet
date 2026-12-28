"use client";

import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";

/**
 * The label and icon follow the `dark` class, not React state, so the server
 * and the first browser render always match.
 */
export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  return (
    <button
      className="inline-flex size-12 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-white/15"
      onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
      type="button"
    >
      <Moon aria-hidden="true" className="size-5 dark:hidden" />
      <Sun aria-hidden="true" className="hidden size-5 dark:block" />
      <span className="sr-only dark:hidden">Use dark theme</span>
      <span className="sr-only hidden dark:inline">Use light theme</span>
    </button>
  );
}
