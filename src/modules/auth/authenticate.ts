import type { FastifyReply, FastifyRequest } from "fastify";
import { areCreatorTokensRevoked } from "../../redis.js";

type CreatorTokenResult =
  | { creatorId: string; reason?: undefined }
  | { reason: "invalid"; error: unknown }
  | { reason: "purpose" | "revoked"; creatorId: string };

export async function getCreatorTokenResult(
  request: FastifyRequest,
): Promise<CreatorTokenResult> {
  try {
    await request.jwtVerify();
  } catch (error) {
    return { reason: "invalid", error };
  }

  const creatorId = request.user.sub;
  if (request.user.purpose !== undefined) {
    return { reason: "purpose", creatorId };
  }

  if (await areCreatorTokensRevoked(creatorId)) {
    return { reason: "revoked", creatorId };
  }

  return { creatorId };
}

function unauthorized(reply: FastifyReply) {
  return reply.status(401).send({
    error: {
      code: "UNAUTHORIZED",
      message: "Authentication required.",
    },
  });
}

export async function authenticate(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const result = await getCreatorTokenResult(request);
  if (result.reason === "invalid") {
    request.log.warn(
      { err: result.error, url: request.url },
      "authentication failed",
    );
    await unauthorized(reply);
    return;
  }

  if (result.reason === "revoked") {
    request.log.warn(
      { creatorId: result.creatorId, url: request.url },
      "authentication rejected for deleted creator",
    );
    await unauthorized(reply);
    return;
  }

  if (result.reason === "purpose") await unauthorized(reply);
}
