/**
 * fastify.d.ts
 *
 * Module augmentation for Fastify decorators and JWT payload shape.
 * The payload matches what verifyChallenge signs in
 * src/modules/auth/auth.service.ts (sub, wallet, slug).
 */

import type { FastifyReply, FastifyRequest } from "fastify";
import "@fastify/jwt";

declare module "fastify" {
  interface FastifyInstance {
    authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void>;
  }

  interface FastifyRequest {
    startTime?: number;
  }
}

declare module "@fastify/jwt" {
  interface FastifyJWT {
    // Session tokens carry wallet and slug; the email-verification link
    // signed by PATCH /creators/me carries only sub, email and purpose.
    payload:
      | {
          sub: string;
          wallet: string;
          slug: string;
          email?: string;
          purpose?: "creator-email-verification";
        }
      | {
          sub: string;
          email: string;
          purpose: "creator-email-verification";
        };
    user:
      | {
          sub: string;
          wallet: string;
          slug: string;
          email?: string;
          purpose?: "creator-email-verification";
        }
      | {
          sub: string;
          email: string;
          purpose: "creator-email-verification";
        };
  }
}
