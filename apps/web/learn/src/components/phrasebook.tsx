"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { useState } from "react";
import type { PhraseCategory } from "@/content/myrote";
import { phraseCategories, searchPhrases } from "@/content/myrote";

const groups = [
  { id: "all", label: "All words" },
  ...phraseCategories,
] as const;

export function Phrasebook() {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<PhraseCategory | "all">("all");
  const found = searchPhrases(query, group);
  return (
    <section aria-labelledby="phrasebook-heading" className="mt-14">
      <h2
        className="text-2xl font-extrabold tracking-tight"
        id="phrasebook-heading"
      >
        Phrasebook
      </h2>
      <div className="mt-5 max-w-sm">
        <Label htmlFor="phrase-search">Search in Creole or English</Label>
        <Input
          className="bg-card mt-2 h-12 text-base"
          id="phrase-search"
          onChange={(event) => setQuery(event.target.value)}
          type="search"
          value={query}
        />
      </div>
      <fieldset className="mt-4 flex flex-wrap gap-2">
        <legend className="sr-only">Show one group of words</legend>
        {groups.map((item) => (
          <Button
            aria-pressed={group === item.id}
            className="h-11 rounded-full px-4"
            key={item.id}
            onClick={() => setGroup(item.id)}
            variant={group === item.id ? "default" : "outline"}
          >
            {item.label}
          </Button>
        ))}
      </fieldset>
      <p aria-live="polite" className="text-muted-foreground mt-4 text-sm">
        {found.length === 0
          ? "No words match. Try a shorter search or another group."
          : `${found.length} ${found.length === 1 ? "phrase" : "phrases"}`}
      </p>
      <dl className="border-border mt-2 grid gap-x-10 border-t sm:grid-cols-2">
        {found.map((phrase) => (
          <div
            className="border-border flex items-baseline justify-between gap-4 border-b py-3"
            key={phrase.creole}
          >
            <dt className="font-bold" lang="gcf">
              {phrase.creole}
            </dt>
            <dd className="text-muted-foreground text-right">
              {phrase.english}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
