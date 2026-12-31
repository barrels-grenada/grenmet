import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { cn } from "@barrelsgd/ui/lib/utils";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { Route } from "next";
import Form from "next/form";
import Link from "next/link";
import type { ReactNode } from "react";
import { addDays, dayLabel } from "@/lib/transport/runs";
import { ACTION_SIZE } from "./run-parts";

/** The day is in the address, so a board can be shared and survives a reload. */
export function DayPicker({ day, isToday }: { day: string; isToday: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {isToday ? null : (
        <Button
          className={ACTION_SIZE}
          nativeButton={false}
          render={<Link href="/bus" />}
          variant="outline"
        >
          Today
        </Button>
      )}
      <Step day={addDays(day, -1)} label="Day before">
        <ChevronLeft aria-hidden="true" />
      </Step>
      <Form action="/bus" className="flex items-center gap-2">
        <Label className="sr-only" htmlFor="bus-day">
          Another day
        </Label>
        <Input
          className={cn("w-36", ACTION_SIZE)}
          defaultValue={day}
          id="bus-day"
          key={day}
          name="day"
          required
          type="date"
        />
        <Button className={ACTION_SIZE} type="submit" variant="outline">
          Show
        </Button>
      </Form>
      <Step day={addDays(day, 1)} label="Day after">
        <ChevronRight aria-hidden="true" />
      </Step>
    </div>
  );
}

function Step({
  children,
  day,
  label,
}: {
  children: ReactNode;
  day: string;
  label: string;
}) {
  return (
    <Button
      aria-label={`${label}, ${dayLabel(day)}`}
      className={cn("w-11 @2xl:w-9", ACTION_SIZE)}
      nativeButton={false}
      render={<Link href={`/bus?day=${day}` as Route} />}
      size="icon"
      variant="outline"
    >
      {children}
    </Button>
  );
}
