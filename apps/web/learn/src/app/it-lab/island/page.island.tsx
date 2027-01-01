import type { Metadata } from "next";
import { IslandGame } from "./island-game";

export const metadata: Metadata = {
  title: "Digital Grenada",
  description:
    "Learn CSEC Information Technology by playing: a 3D computer lab, four other jobs and practice questions. A first version, not yet checked by a teacher.",
  alternates: { canonical: "/it-lab/island" },
};

export default function IslandPage() {
  return <IslandGame />;
}
