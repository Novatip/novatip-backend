import pino from "pino";

process.env["DATABASE_URL"] ??= "postgresql://user:pass@localhost:5432/test";
process.env["JWT_SECRET"] ??= "test-secret-not-used-for-signing";
process.env["TIP_SPLITTER_CONTRACT_ID"] ??= `C${"A".repeat(55)}`;

const { buildLoggerOptions } = await import("../../utils/logger.js");

describe("logger redaction", () => {
  it("omits authorization and cookie values from log output", () => {
    let output = "";
    const logger = pino(buildLoggerOptions(true), {
      write: (line: string) => {
        output += line;
      },
    });

    logger.error({
      req: {
        headers: { authorization: "Bearer req-token", cookie: "req-session" },
      },
      request: {
        headers: {
          authorization: "Bearer request-token",
          cookie: "request-session",
        },
      },
      headers: {
        authorization: "Bearer direct-token",
        cookie: "direct-session",
      },
    });

    expect(output).toContain("[Redacted]");
    expect(output).not.toContain("req-token");
    expect(output).not.toContain("req-session");
    expect(output).not.toContain("request-token");
    expect(output).not.toContain("request-session");
    expect(output).not.toContain("direct-token");
    expect(output).not.toContain("direct-session");
  });

  it("redacts sensitive query parameters from req.url and request.url", () => {
    let output = "";
    const logger = pino(buildLoggerOptions(true), {
      write: (line: string) => {
        output += line;
      },
    });

    logger.info({
      req: {
        method: "GET",
        url: "/email/verify?token=secret-token-12345&foo=bar",
      },
    });

    expect(output).toContain("/email/verify?token=[Redacted]&foo=bar");
    expect(output).not.toContain("secret-token-12345");
  });

  it("redacts sensitive query parameters from request serializer", () => {
    let output = "";
    const logger = pino(buildLoggerOptions(true), {
      write: (line: string) => {
        output += line;
      },
    });

    logger.info({
      request: {
        method: "GET",
        url: "/api/check?key=secret-key-xyz&other=value",
      },
    });

    expect(output).toContain("/api/check?key=[Redacted]&other=value");
    expect(output).not.toContain("secret-key-xyz");
  });
});

describe("logger level", () => {
  const originalLogLevel = process.env["LOG_LEVEL"];

  afterEach(() => {
    if (originalLogLevel === undefined) delete process.env["LOG_LEVEL"];
    else process.env["LOG_LEVEL"] = originalLogLevel;
  });

  it("derives the level from NODE_ENV when LOG_LEVEL is unset", () => {
    delete process.env["LOG_LEVEL"];

    expect(buildLoggerOptions(true).level).toBe("info");
    expect(buildLoggerOptions(false).level).toBe("debug");
  });

  it("lets LOG_LEVEL override both production and non-production defaults", () => {
    process.env["LOG_LEVEL"] = "warn";

    expect(buildLoggerOptions(true).level).toBe("warn");
    expect(buildLoggerOptions(false).level).toBe("warn");
  });

  it.each(["fatal", "error", "warn", "info", "debug", "trace", "silent"])(
    "accepts pino level %s",
    (level) => {
      process.env["LOG_LEVEL"] = level;

      expect(buildLoggerOptions(true).level).toBe(level);
      expect(buildLoggerOptions(false).level).toBe(level);
    },
  );
});
