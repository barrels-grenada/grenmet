import { cn } from "@barrelsgd/ui/lib/utils";
import { motion, useScroll, useTransform } from "motion/react";
import type { Route } from "next";
import Link from "next/link";
import { Logo } from "@/components/Logo";
import { MobileNavigation } from "@/components/MobileNavigation";
import {
  useIsInsideMobileNavigation,
  useMobileNavigationStore,
} from "@/components/mobile-navigation-store";
import { MobileSearch, Search } from "@/components/Search";

function TopLevelNavItem({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}) {
  return (
    <li>
      <Link
        className="text-sm/5 text-zinc-600 transition hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white"
        href={href as Route}
      >
        {children}
      </Link>
    </li>
  );
}

export function Header({
  className,
  catalogue = false,
  ref,
  ...props
}: React.ComponentPropsWithRef<typeof motion.div> & {
  catalogue?: boolean;
}) {
  const { isOpen: mobileNavIsOpen, close: closeMobileNav } =
    useMobileNavigationStore();
  const isInsideMobileNavigation = useIsInsideMobileNavigation();

  const { scrollY } = useScroll();
  const bgOpacityLight = useTransform(scrollY, [0, 72], ["50%", "90%"]);

  return (
    <motion.div
      {...props}
      className={cn(
        className,
        "fixed inset-x-0 top-0 z-50 flex h-14 items-center justify-between gap-6 px-4 transition sm:px-6 lg:z-30 lg:px-8",
        !catalogue && "lg:left-72 xl:left-80",
        !isInsideMobileNavigation && "backdrop-blur-xs",
        isInsideMobileNavigation
          ? "bg-background"
          : "bg-background/(--bg-opacity-light)"
      )}
      ref={ref}
      style={
        {
          "--bg-opacity-light": bgOpacityLight,
        } as React.CSSProperties
      }
    >
      <div
        className={cn(
          "absolute inset-x-0 top-full h-px transition",
          (isInsideMobileNavigation || !mobileNavIsOpen) &&
            "bg-zinc-900/7.5 dark:bg-white/7.5"
        )}
      />
      <Search />
      <div className={cn("flex items-center gap-5", !catalogue && "lg:hidden")}>
        <MobileNavigation
          header={
            <Header className="duration-300 ease-out group-data-ending-style:opacity-0 group-data-ending-style:duration-200 group-data-ending-style:ease-in group-data-starting-style:opacity-0" />
          }
        />
        <Link aria-label="Home" href={"/" as Route} onClick={closeMobileNav}>
          <Logo className="h-7 w-auto" variant="monogram" />
        </Link>
      </div>
      <div className="flex items-center gap-5">
        <nav className="hidden md:block">
          <ul className="flex items-center gap-8">
            <TopLevelNavItem href="/">Documentation</TopLevelNavItem>
          </ul>
        </nav>
        <div className="hidden md:block md:h-5 md:w-px md:bg-zinc-900/10 md:dark:bg-white/15" />
        <MobileSearch />
      </div>
    </motion.div>
  );
}
