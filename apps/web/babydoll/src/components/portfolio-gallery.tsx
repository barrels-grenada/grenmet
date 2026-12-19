"use client";

import Image from "next/image";
import { useState } from "react";
import type { PortfolioCategory } from "@/data/site";
import { PORTFOLIO } from "@/data/site";

const FILTERS: { id: PortfolioCategory | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "lashes", label: "Lashes" },
  { id: "brows", label: "Brows" },
  { id: "skin", label: "Skin" },
];

export function PortfolioGallery() {
  const [filter, setFilter] = useState<PortfolioCategory | "all">("all");
  const shots = PORTFOLIO.filter(
    (shot) => filter === "all" || shot.category === filter
  );

  return (
    <>
      <fieldset aria-label="Filter portfolio" className="type-filter">
        {FILTERS.map((item) => (
          <button
            aria-pressed={filter === item.id}
            key={item.id}
            onClick={() => setFilter(item.id)}
            type="button"
          >
            {item.label}
          </button>
        ))}
      </fieldset>
      {shots.length > 0 ? (
        <ul className="gallery">
          {shots.map((shot) => (
            <li className={`shot ${shot.size ?? ""}`} key={shot.image}>
              <Image
                alt={shot.alt}
                fill
                sizes="(max-width: 860px) 50vw, 33vw"
                src={shot.image}
              />
              <span className="caption">{shot.label}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="gallery-empty">
          No photos here yet. Skin photos are coming soon.
        </p>
      )}
    </>
  );
}
