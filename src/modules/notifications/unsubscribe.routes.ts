/**
 * unsubscribe.routes.ts
 *
 * GET/POST /api/v1/notifications/unsubscribe?creator=<id>&token=<hmac> —
 * one-click, unauthenticated email opt-out (#374) linked from the
 * List-Unsubscribe header and body of tip notification and digest emails.
 *
 * Registered as its own plugin rather than a carve-out inside
 * notifications.routes.ts, for the same reason public.routes.ts is: that
 * plugin's onRequest hook requires a signed-in session, and a mail client
 * following this link never has one.
 */
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { updateNotificationPreferences } from "./preferences.service.js";
import { verifyUnsubscribeToken } from "./unsubscribe-token.js";

export const UnsubscribeQuery = z.object({
  creator: z.string().min(1),
  token: z.string().min(1),
});

async function handleUnsubscribe(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const parsed = UnsubscribeQuery.safeParse(request.query);
  if (!parsed.success) {
    reply.status(400).send({ error: parsed.error.flatten() });
    return;
  }

  const { creator, token } = parsed.data;
  if (!verifyUnsubscribeToken(creator, token)) {
    reply.status(403).send({ error: "Invalid or expired unsubscribe link." });
    return;
  }

  try {
    await updateNotificationPreferences(creator, { emailEnabled: false });
  } catch (err) {
    const statusCode =
      typeof err === "object" && err !== null && "statusCode" in err
        ? (err as { statusCode: number }).statusCode
        : 500;
    reply
      .status(statusCode)
      .send({ error: "Could not process the unsubscribe request." });
    return;
  }

  reply
    .status(200)
    .type("text/html")
    .send(
      "<p>You have been unsubscribed from Novatip tip notification emails.</p>",
    );
}

export const unsubscribeRoutes: FastifyPluginAsync = async (app) => {
  // No authenticate hook — this plugin is the public, one-click surface.

  // GET supports a plain click; POST supports RFC 8058 one-click clients
  // (List-Unsubscribe-Post) that resubmit the same link as a POST.
  app.get("/unsubscribe", handleUnsubscribe);
  app.post("/unsubscribe", handleUnsubscribe);
};
