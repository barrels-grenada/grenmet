"use client";

// The quote chooser on the Plan & billing page: staff logins and the Premium
// toggle. It is a plain GET form to the same page, so the quote works with scripts
// off (press "Update quote"); with scripts on, a change submits it at once, so the
// quote follows the choice. The server reads the price from the API each time.

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { useRef } from "react";
import { MAX_STAFF_LOGINS } from "@/lib/billing-plan";

export interface QuoteFormProps {
  action: string;
  premium: boolean;
  staffLogins: number;
}

export function QuoteForm({ action, premium, staffLogins }: QuoteFormProps) {
  const form = useRef<HTMLFormElement>(null);

  return (
    <form
      action={action}
      className="space-y-4"
      method="get"
      onChange={() => form.current?.requestSubmit()}
      ref={form}
    >
      <div className="space-y-2">
        <Label htmlFor="plan-logins">Staff logins, including yours</Label>
        <Input
          className="min-h-11 w-28"
          defaultValue={staffLogins}
          id="plan-logins"
          inputMode="numeric"
          max={MAX_STAFF_LOGINS}
          min={1}
          name="logins"
          type="number"
        />
      </div>
      <div className="flex min-h-11 items-center gap-3">
        <input
          className="accent-primary size-5"
          defaultChecked={premium}
          id="plan-premium"
          name="premium"
          type="checkbox"
          value="1"
        />
        <Label htmlFor="plan-premium">Add Premium</Label>
      </div>
      <Button className="min-h-11" type="submit" variant="outline">
        Update quote
      </Button>
    </form>
  );
}
