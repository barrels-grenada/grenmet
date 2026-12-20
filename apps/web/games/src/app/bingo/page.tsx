import type { Metadata } from "next";
import { BingoGame } from "./bingo-game";

export const metadata: Metadata = {
  title: "Barrels Bingo Live",
  description:
    "A fast, theatrical live bingo experience built for event-night play.",
};

const BingoPage = () => <BingoGame />;

export default BingoPage;
