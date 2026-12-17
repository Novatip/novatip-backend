import { jest } from "@jest/globals";
import { createServer, type Server } from "node:https";
import { createPinnedLookup, postWebhook } from "../../modules/webhooks/webhook-request.js";

/**
 * Self-signed, test-only certificate for `localhost`/`127.0.0.1` (20-year
 * validity), used solely to let postWebhook's real HTTPS path talk to a
 * local server in this suite. Not a secret — generated for, and only valid
 * against, this throwaway local server.
 */
const TEST_CERT = `-----BEGIN CERTIFICATE-----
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

const TEST_KEY = `-----BEGIN PRIVATE KEY-----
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

describe("pinned webhook DNS lookup", () => {
  it("uses only the address already validated, including for all-address lookups", () => {
    const lookup = createPinnedLookup({
      address: "93.184.216.34",
      family: 4,
    });
    const callback = jest.fn();

    lookup("rebind.example", {}, callback);

    expect(callback).toHaveBeenCalledWith(null, "93.184.216.34", 4);
  });

  it("returns only the pinned address when the request asks for all addresses", () => {
    const lookup = createPinnedLookup({
      address: "93.184.216.34",
      family: 4,
    });
    const callback = jest.fn();

    lookup("rebind.example", { all: true }, callback);

    expect(callback).toHaveBeenCalledWith(null, [
      { address: "93.184.216.34", family: 4 },
    ]);
  });
});

describe("postWebhook", () => {
  let server: Server;
  let port: number;
  let handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void;
  const originalRejectUnauthorized = process.env["NODE_TLS_REJECT_UNAUTHORIZED"];
  const destination = { address: "127.0.0.1", family: 4 };

  beforeAll(async () => {
    // Our server's cert is self-signed; only this process's own requests to
    // it need to accept that, which this scoped env var (restored in
    // afterAll) rather than a postWebhook option change achieves.
    process.env["NODE_TLS_REJECT_UNAUTHORIZED"] = "0";
    server = createServer({ key: TEST_KEY, cert: TEST_CERT }, (req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("Expected the test server to bind to a network address.");
    }
    port = address.port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (originalRejectUnauthorized === undefined) {
      delete process.env["NODE_TLS_REJECT_UNAUTHORIZED"];
    } else {
      process.env["NODE_TLS_REJECT_UNAUTHORIZED"] = originalRejectUnauthorized;
    }
  });

  function url(): string {
    return `https://127.0.0.1:${port}/hook`;
  }

  it("delivers a normal body over the real HTTPS path and returns the response", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
    };

    const response = await postWebhook(
      url(),
      { method: "POST", body: "payload" },
      destination,
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
  });

  it("surfaces a non-2xx status without throwing", async () => {
    handler = (_req, res) => {
      res.writeHead(500);
      res.end("server error");
    };

    const response = await postWebhook(
      url(),
      { method: "POST", body: "payload" },
      destination,
    );

    expect(response.status).toBe(500);
    expect(await response.text()).toBe("server error");
  });

  it("special-cases a no-body status with a null response body", async () => {
    handler = (_req, res) => {
      res.writeHead(204);
      res.end();
    };

    const response = await postWebhook(
      url(),
      { method: "POST", body: "payload" },
      destination,
    );

    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
  });

  it("rejects a response status outside the valid range", async () => {
    handler = (_req, res) => {
      res.writeHead(600);
      res.end();
    };

    await expect(
      postWebhook(url(), { method: "POST", body: "payload" }, destination),
    ).rejects.toThrow(/Unsupported webhook response status 600/);
  });

  it("rejects a non-string request body before ever opening a connection", async () => {
    handler = (_req, res) => {
      res.writeHead(200);
      res.end();
    };

    await expect(
      postWebhook(
        url(),
        { method: "POST", body: new Blob(["x"]) as unknown as string },
        destination,
      ),
    ).rejects.toThrow(TypeError);
  });

  it("falls back to plain fetch when no pinned destination is given", async () => {
    const realFetch = globalThis.fetch;
    const mockFetch = jest.fn(async () => new Response("ok", { status: 200 }));
    globalThis.fetch = mockFetch as unknown as typeof fetch;

    try {
      const response = await postWebhook("https://example.com/hook", {
        method: "POST",
        body: "payload",
      });

      expect(mockFetch).toHaveBeenCalledWith(
        "https://example.com/hook",
        expect.objectContaining({ method: "POST", body: "payload" }),
      );
      expect(response.status).toBe(200);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
