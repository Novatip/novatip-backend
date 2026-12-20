import { jest } from "@jest/globals";
import Fastify from "fastify";

const readFileSyncMock = jest.fn(() => JSON.stringify({ version: "1.2.3" }));

jest.unstable_mockModule("node:fs", () => ({
  readFileSync: readFileSyncMock,
}));

const { healthRoutes } = await import("../../modules/health/health.routes.js");

describe("GET /version caching", () => {
  it("reads package.json at most once across multiple /version requests", async () => {
    const app = Fastify();
    await app.register(healthRoutes);

    const res1 = await app.inject({ method: "GET", url: "/version" });
    const res2 = await app.inject({ method: "GET", url: "/version" });

    expect(res1.statusCode).toBe(200);
    expect(res2.statusCode).toBe(200);
    expect(res1.json().version).toBe("1.2.3");
    expect(res2.json().version).toBe("1.2.3");
    expect(readFileSyncMock).toHaveBeenCalledTimes(1);

    await app.close();
  });
});
