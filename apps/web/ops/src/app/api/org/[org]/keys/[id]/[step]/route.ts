import {
  changeKeySchema,
  custodySchema,
  handOverSchema,
  lostSchema,
  offerSchema,
  replySchema,
  retireKeySchema,
  signOutSchema,
  takeBackSchema,
} from "@/lib/fleet/key-inputs";
import {
  accept,
  changeKey,
  decline,
  found,
  handOver,
  offer,
  reportLost,
  retireKey,
  signOut,
  takeBack,
  withdraw,
} from "@/lib/fleet/keys";
import { fleetFormPage } from "@/lib/fleet/pages";
import { post, stepRoute } from "@/lib/step-route";

export const dynamic = "force-dynamic";

/** The steps on a key. FastAPI checks the permission of each. */
const STEPS = new Map([
  ["accept", post(replySchema, "key-accept", accept)],
  ["decline", post(replySchema, "key-decline", decline)],
  ["edit", post(changeKeySchema, "key-edit", changeKey)],
  ["found", post(custodySchema, "key-found", found)],
  ["hand-over", post(handOverSchema, "key-hand-over", handOver)],
  ["lost", post(lostSchema, "key-lost", reportLost)],
  ["offer", post(offerSchema, "key-offer", offer)],
  ["retire", post(retireKeySchema, "key-retire", retireKey)],
  ["sign-out", post(signOutSchema, "key-sign-out", signOut)],
  ["take-back", post(takeBackSchema, "key-take-back", takeBack)],
  ["withdraw", post(replySchema, "key-withdraw", withdraw)],
]);

export const POST = stepRoute("keys", STEPS, fleetFormPage);
