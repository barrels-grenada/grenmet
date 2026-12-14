"use client";

import { cn } from "@barrelsgd/ui/lib/utils";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef } from "react";
import {
  useIsInsideMobileNavigation,
  useMobileNavigationStore,
} from "@/components/mobile-navigation-store";
import { useSectionStore } from "@/components/SectionProvider";
import { Tag } from "@/components/Tag";
import { remToPx } from "@/lib/remToPx";

interface NavGroup {
  links: Array<{
    title: string;
    href: string;
  }>;
  title: string;
}

function useInitialValue<T>(value: T, condition = true) {
  const initialValue = useRef(value).current;
  return condition ? initialValue : value;
}

function TopLevelNavItem({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}) {
  const close = useMobileNavigationStore((state) => state.close);

  return (
    <li className="md:hidden">
      <Link
        className="flex min-h-11 items-center py-1 text-sm text-zinc-600 transition hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white"
        data-analytics-event="navigation_category_selected"
        href={href as Route}
        onClick={close}
      >
        {children}
      </Link>
    </li>
  );
}

function NavLink({
  href,
  children,
  tag,
  active = false,
  isAnchorLink = false,
}: {
  href: string;
  children: React.ReactNode;
  tag?: string;
  active?: boolean;
  isAnchorLink?: boolean;
}) {
  const close = useMobileNavigationStore((state) => state.close);

  return (
    <Link
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex min-h-11 items-center justify-between gap-2 py-1 pr-3 text-sm transition",
        isAnchorLink ? "pl-7" : "pl-4",
        active
          ? "text-zinc-900 dark:text-white"
          : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white"
      )}
      data-analytics-event="navigation_category_selected"
      href={href as Route}
      onClick={close}
    >
      <span className="truncate">{children}</span>
      {tag && (
        <Tag color="zinc" variant="small">
          {tag}
        </Tag>
      )}
    </Link>
  );
}

function VisibleSectionHighlight({
  group,
  pathname,
}: {
  group: NavGroup;
  pathname: string;
}) {
  const [sections, visibleSections] = useInitialValue(
    [
      useSectionStore((s) => s.sections),
      useSectionStore((s) => s.visibleSections),
    ],
    useIsInsideMobileNavigation()
  );

  const isPresent = useIsPresent();
  const firstVisibleSectionIndex = Math.max(
    0,
    [{ id: "_top" }, ...sections].findIndex(
      (section) => section.id === visibleSections[0]
    )
  );
  const itemHeight = remToPx(2);
  const height = isPresent
    ? Math.max(1, visibleSections.length) * itemHeight
    : itemHeight;
  const top =
    group.links.findIndex((link) => link.href === pathname) * itemHeight +
    firstVisibleSectionIndex * itemHeight;

  return (
    <motion.div
      animate={{ opacity: 1, transition: { delay: 0.2 } }}
      className="absolute inset-x-0 top-0 bg-zinc-800/2.5 will-change-transform dark:bg-white/2.5"
      exit={{ opacity: 0 }}
      initial={{ opacity: 0 }}
      layout
      style={{ borderRadius: 8, height, top }}
    />
  );
}

function ActivePageMarker({
  group,
  pathname,
}: {
  group: NavGroup;
  pathname: string;
}) {
  const itemHeight = remToPx(2);
  const offset = remToPx(0.25);
  const activePageIndex = group.links.findIndex(
    (link) => link.href === pathname
  );
  const top = offset + activePageIndex * itemHeight;

  return (
    <motion.div
      animate={{ opacity: 1, transition: { delay: 0.2 } }}
      className="bg-gm-blue absolute left-2 h-6 w-px"
      exit={{ opacity: 0 }}
      initial={{ opacity: 0 }}
      layout
      style={{ top }}
    />
  );
}

function NavigationGroup({
  group,
  className,
}: {
  group: NavGroup;
  className?: string;
}) {
  // If this is the mobile navigation then we always render the initial
  // state, so that the state does not change during the close animation.
  // The state will still update when we re-open (re-render) the navigation.
  const isInsideMobileNavigation = useIsInsideMobileNavigation();
  const [pathname, sections] = useInitialValue(
    [usePathname(), useSectionStore((s) => s.sections)],
    isInsideMobileNavigation
  );

  const isActiveGroup = group.links.some((link) => link.href === pathname);

  return (
    <li className={cn("relative mt-6", className)}>
      {/* A group label, not a heading: the sidebar comes before the page h1. */}
      <motion.p
        className="text-xs font-semibold text-zinc-900 dark:text-white"
        layout="position"
      >
        {group.title}
      </motion.p>
      <div className="relative mt-3 pl-2">
        <AnimatePresence initial={!isInsideMobileNavigation}>
          {isActiveGroup && (
            <VisibleSectionHighlight group={group} pathname={pathname} />
          )}
        </AnimatePresence>
        <motion.div
          className="absolute inset-y-0 left-2 w-px bg-zinc-900/10 dark:bg-white/5"
          layout
        />
        <AnimatePresence initial={false}>
          {isActiveGroup && (
            <ActivePageMarker group={group} pathname={pathname} />
          )}
        </AnimatePresence>
        <ul className="border-l border-transparent">
          {group.links.map((link) => (
            <motion.li className="relative" key={link.href} layout="position">
              <NavLink active={link.href === pathname} href={link.href}>
                {link.title}
              </NavLink>
              <AnimatePresence initial={false} mode="popLayout">
                {link.href === pathname && sections.length > 0 && (
                  <motion.ul
                    animate={{
                      opacity: 1,
                      transition: { delay: 0.1 },
                    }}
                    exit={{
                      opacity: 0,
                      transition: { duration: 0.15 },
                    }}
                    initial={{ opacity: 0 }}
                  >
                    {sections.map((section) => (
                      <li key={section.id}>
                        <NavLink
                          href={`${link.href}#${section.id}`}
                          isAnchorLink
                          tag={section.tag}
                        >
                          {section.title}
                        </NavLink>
                      </li>
                    ))}
                  </motion.ul>
                )}
              </AnimatePresence>
            </motion.li>
          ))}
        </ul>
      </div>
    </li>
  );
}

export const navigation: NavGroup[] = [
  {
    title: "Barrels documentation",
    links: [{ title: "Documentation home", href: "/" }],
  },
];

export function Navigation(props: React.ComponentPropsWithoutRef<"nav">) {
  return (
    <nav {...props}>
      <ul>
        <TopLevelNavItem href="/">Documentation home</TopLevelNavItem>
        {navigation.map((group, groupIndex) => (
          <NavigationGroup
            className={groupIndex === 0 ? "md:mt-0" : ""}
            group={group}
            key={group.title}
          />
        ))}
      </ul>
    </nav>
  );
}
