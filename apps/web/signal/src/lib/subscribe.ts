import { z } from "zod";

const subscribeSchema = z.object({
  email: z.email("Please enter a valid email address."),
  whatsapp: z
    .string()
    .trim()
    .min(5, "Please enter a valid WhatsApp number.")
    .optional(),
  // Cloudflare Turnstile token; FastAPI verifies it.
  turnstileToken: z.string().max(2048).optional(),
});

export function parseSubscription(input: unknown) {
  return subscribeSchema.safeParse(input);
}
