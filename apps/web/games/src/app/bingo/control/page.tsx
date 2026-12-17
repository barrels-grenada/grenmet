import type { Metadata } from "next";
import { GamesHeader } from "@/components/games-header";
import { BingoControl } from "./bingo-control";

export const metadata: Metadata = {
  title: "Bingo Operator Control",
  description: "Local controls for the Barrels Bingo projector display.",
  robots: { index: false, follow: false },
};

const BingoControlPage = () => (
  <>
    <GamesHeader returnPath="/bingo/control" />
    <BingoControl />
  </>
);

export default BingoControlPage;
