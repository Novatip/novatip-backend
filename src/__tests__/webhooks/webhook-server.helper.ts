import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, globalAgent, type Server } from "node:https";

/**
 * Self-signed, test-only certificate for `localhost`/`127.0.0.1` (20-year
 * validity), used solely to let webhook tests talk to a throwaway local HTTPS
 * server. Not a secret — generated for, and only valid against, this local
 * server.
 */
export const TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIDJTCCAg2gAwIBAgIUZ1+KKYnk4hO4z4+rC3Oqkq7F08cwDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJbG9jYWxob3N0MB4XDTI2MTIxNzA5MTQ0M1oXDTQ2MTIx
MjA5MTQ0M1owFDESMBAGA1UEAwwJbG9jYWxob3N0MIIBIjANBgkqhkiG9w0BAQEF
AAOCAQ8AMIIBCgKCAQEAspNGSBOYRbBllBuNP2ZGJu6YPnyxFJiujDCBK7dgzBNO
gzsRWxaWx71stTIep5B4oFeRdyixxfTO3cD7JYhC5wU+hQfwzjuMSzunp2DgwB4K
jlAgPPUhSFRFUywtvwF2Y0W15lPTrvOPj0Bt2/MC5UzOoPSH/0UxzhqeINx/Amk6
Hr0Q4WEAVyZGmmqTtVz69km6Wv6DGZo8A6w40jxrhtIUVj+3Va54le4f3A2IZTkV
QUGjwARPW0EwnbQZ0R0HqoYLe8F0ONOE8shnYO0iV0yYQGsc8gQOMzxW/3P9xqv4
CljyHIPFUlGbPIQVgeIu4DRMM01DZMI15XGrKKvH+QIDAQABo28wbTAdBgNVHQ4E
FgQUo3mrdnAPT41DdKxii7t2MU2eRrMwHwYDVR0jBBgwFoAUo3mrdnAPT41DdKxi
i7t2MU2eRrMwDwYDVR0TAQH/BAUwAwEB/zAaBgNVHREEEzARgglsb2NhbGhvc3SH
BH8AAAEwDQYJKoZIhvcNAQELBQADggEBABolBBLzs2rsWu7u0A+Ki5mRqmScHyZ/
ssX8irqFOUMs7jX0b1mzwT1GXBmTEw0PpPfRyRGgZ607H+ZoIAPj3pOax6U0zWBb
4usBKhHyMTteObn6qw1hJWgqhNYB4j2BvZ8VP9mVR0/RykeseLm/3Jbirw+AwCBx
XBO4f2AhpZSyrX81lZXZiblA2A9nAaqfb2leC9UBbO3/ddl8pZbN7upBalxsbBnm
kh5vl1Rcw4/hX7p17j9IA7J/kNl9WtpdvO9g80RZZFWD/N+W+yqx0CH9T7j2upFv
JtrbFKyC5+OaPdP5ItAR+a44lTPdo+0vFJ96wlaQp4BgQWef7G/x9Fg=
-----END CERTIFICATE-----`;

export const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCyk0ZIE5hFsGWU
G40/ZkYm7pg+fLEUmK6MMIErt2DME06DOxFbFpbHvWy1Mh6nkHigV5F3KLHF9M7d
wPsliELnBT6FB/DOO4xLO6enYODAHgqOUCA89SFIVEVTLC2/AXZjRbXmU9Ou84+P
QG3b8wLlTM6g9If/RTHOGp4g3H8CaToevRDhYQBXJkaaapO1XPr2Sbpa/oMZmjwD
rDjSPGuG0hRWP7dVrniV7h/cDYhlORVBQaPABE9bQTCdtBnRHQeqhgt7wXQ404Ty
yGdg7SJXTJhAaxzyBA4zPFb/c/3Gq/gKWPIcg8VSUZs8hBWB4i7gNEwzTUNkwjXl
casoq8f5AgMBAAECggEACH6b+cLA3BPLiTOUUP8++Awiftp0m/u1VeLayicTejGy
6ugs563X51F58dacAbGMI2h2+Xmcl0ORcZgD+mGUeSPVOQPLLyxC/LMuQvaHSmxD
aUijd/LbLfMgRxgTZwIdTRScVgQHzks0uYZBk5RoP1sbeymWrIxwlZLLkdmbSxR8
2H1SrG87lZCJV2sUKfu6001qX4d5cSj3uDYVOWtT1+8iUkgKCk3omr/iINKaQl4R
Rua7fz4G+G/4+vqSgXx55s65nDdkCWsbYW1Qidoa5xLOO0/q6FaHTXfQ/BtcKRDU
0wIPqEpExONRNjvOxTWWwZb8BFvA6aFzUFS96RRPRwKBgQDyT4O31HP4ZJDAv4fe
D0/rtOG5FJvw477BkaJjTCs7lcGd2iRFVMFEn2X79HTVZScCjW7T5PeN0YcOae0K
GRUA2Fe1eG8kjbI2jThBwOe5N1W7e63D9jHNII2eEZyWNC4qEEbWlvi1cqiKpKxD
xiE1c6PVs2IYIXQBqt2EAmAWCwKBgQC8qfhWuuYMr5uQ8c2EQAd9yE4KpA1WAez6
qBZxwFMwFZu2YPqc9rUK2bWvKIg6X2w5yvBM4Yj7T226/C4UG3oDrWHUhOb2oNAG
3rX2+Anyffik1kzpSJChj5KkZ/ZXPK4EL/LuNIpw9tn1FGm9sgjUX+YFJmOHxv3Q
4pXwjnFwiwKBgHAHS0LGuwdwl2xGIS8NrUmwy1uip6Zr5VnhV07JfIOD7YxpurND
SEfN2nzuvMWcirinY0IcbkfnQ6XqW2l7xzYo0ARatigUSvzltcjQw1Hiv4R63g/n
14abMl6OjfL0FRPliprUGhDp/fp7wBlllRz9ZhX7ZbL6ZIQQ13GdF4eZAoGBALWs
o0S5Y3BR5mc0QeiZU91u9p/OjD0HS7GwDTTqs/C4ziJYztw5weq57PfH+y7i1q/s
WWxfPm5qdUs7LhAUyXEjE/L3LAXQo6IJ8oXpIoMNhVMOPi/ivcumGtsQdapZ92R2
2+NAWxQe0ZHsX0rZVyFTW4gYCH4mRCJTH3nvYROzAoGAEIf+MmwfbApVMGOzn5gP
269Odq20KS2C5e6PpKlL3qgT3ie5phiPOZDuhdX0ai1ajKGHDt9xmIfAfwOtqEwU
J8iJC1oFU6bL8vy7MCUkJ8ZPVfJTwnMNcVUmEVk7kJRJKWFDUdy/IcaUxzQlNyHv
ugqkutOIAuemMvmkuBGhj4s=
-----END PRIVATE KEY-----`;

export type WebhookRequestHandler = (
  req: IncomingMessage,
  res: ServerResponse,
) => void;

export interface LocalHttpsServer {
  server: Server;
  port: number;
  url: string;
  close: () => Promise<void>;
}

/**
 * Trust only the test certificate on the default HTTPS agent, so the pinned
 * request path verifies TLS without disabling verification process-wide.
 */
export function trustWebhookTestCertificate(): () => void {
  const options = globalAgent.options as {
    ca?: string | Buffer | Array<string | Buffer>;
  };
  const original = options.ca;
  const existing =
    original === undefined
      ? []
      : Array.isArray(original)
        ? original
        : [original];
  options.ca = [...existing, TEST_CERT];

  return () => {
    if (original === undefined) {
      delete options.ca;
    } else {
      options.ca = original;
    }
  };
}

export async function startLocalHttpsServer(
  handler: WebhookRequestHandler,
): Promise<LocalHttpsServer> {
  const server = createServer({ key: TEST_KEY, cert: TEST_CERT }, handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Expected the test server to bind to a network address.");
  }
  const port = address.port;

  return {
    server,
    port,
    url: `https://127.0.0.1:${port}/hook`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        (
          server as { closeAllConnections?: () => void }
        ).closeAllConnections?.();
      }),
  };
}
