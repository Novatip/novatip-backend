import { jest } from "@jest/globals";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  createPinnedLookup,
  postWebhook,
} from "../../modules/webhooks/webhook-request.js";
import {
  startLocalHttpsServer,
  trustWebhookTestCertificate,
  type LocalHttpsServer,
} from "./webhook-server.helper.js";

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
  let localServer: LocalHttpsServer;
  let restoreTrust: () => void;
  let handler: (req: IncomingMessage, res: ServerResponse) => void = (
    _req,
    res,
  ) => {
    res.writeHead(500);
    res.end();
  };
  const destination = { address: "127.0.0.1", family: 4 };

  beforeAll(async () => {
    restoreTrust = trustWebhookTestCertificate();
    localServer = await startLocalHttpsServer((req, res) => handler(req, res));
  });

  afterAll(async () => {
    await localServer.close();
    restoreTrust();
  });

  function url(): string {
    return localServer.url;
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
