import { Button } from "@barrelsgd/ui/components/ui/button";
import Link from "next/link";
import { SectionHero } from "@/components/section-hero";

export default function NotFound() {
  return (
    <SectionHero
      dek="The page doesn’t exist or has moved. The menu has every page of this website."
      title="This page seems to have departed"
    >
      <Button
        asChild
        className="bg-gaa-yellow text-gaa-ink hover:bg-gaa-yellow-soft mt-8 min-h-13 rounded-lg px-6 pt-0.5 text-[17px] font-extrabold"
      >
        <Link href="/">Go to the first page</Link>
      </Button>
    </SectionHero>
  );
}
