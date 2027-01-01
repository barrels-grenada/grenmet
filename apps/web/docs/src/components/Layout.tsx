"use client";

import { MAIN_CONTENT_ID } from "@barrelsgd/ui/components/ui/skip-link";
import { motion } from "motion/react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { Logo } from "@/components/Logo";
import { Navigation } from "@/components/Navigation";
import type { Section } from "@/components/SectionProvider";
import { SectionProvider } from "@/components/SectionProvider";

export function Layout({
  children,
  allSections,
  year,
}: {
  children: React.ReactNode;
  allSections: Record<string, Section[]>;
  year: number;
}) {
  const pathname = usePathname();
  const catalogue = pathname === "/";

  return (
    <SectionProvider sections={allSections[pathname] ?? []}>
      <div
        className={
          catalogue ? "mx-auto h-full max-w-6xl" : "h-full lg:ml-72 xl:ml-80"
        }
      >
        <motion.header
          className={
            catalogue
              ? "contents"
              : "contents lg:pointer-events-none lg:fixed lg:inset-0 lg:z-40 lg:flex"
          }
          layoutScroll
        >
          <div
            className={
              catalogue
                ? "contents"
                : "contents lg:pointer-events-auto lg:block lg:w-72 lg:overflow-y-auto lg:border-r lg:border-zinc-900/10 lg:px-6 lg:pt-4 lg:pb-8 xl:w-80 lg:dark:border-white/10"
            }
          >
            <div className={catalogue ? "hidden" : "hidden lg:flex"}>
              <Link aria-label="Home" href="/">
                <Logo className="h-7 w-auto" variant="monogram" />
              </Link>
            </div>
            <Header catalogue={catalogue} />
            {!catalogue && <Navigation className="hidden lg:mt-10 lg:block" />}
          </div>
        </motion.header>
        <div className="relative flex h-full flex-col px-4 pt-14 sm:px-6 lg:px-8">
          <main
            className="flex-auto outline-none"
            id={MAIN_CONTENT_ID}
            tabIndex={-1}
          >
            {children}
          </main>
          <Footer year={year} />
        </div>
      </div>
    </SectionProvider>
  );
}
