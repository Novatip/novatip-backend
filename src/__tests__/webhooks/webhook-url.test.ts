import { isIP } from "node:net";

process.env["DATABASE_URL"] ??= "postgresql://localhost:5432/test";
process.env["JWT_SECRET"] ??= "test-secret-not-used-for-signing";
process.env["TIP_SPLITTER_CONTRACT_ID"] ??= `C${"A".repeat(55)}`;
process.env["WEBHOOK_ALLOW_PRIVATE_HOSTS"] = "false";

const {
  assertWebhookDestinationAllowed,
  assertWebhookUrlForRegistration,
  isUnsafeWebhookAddress,
} = await import("../../modules/webhooks/webhook-url.js");

describe("webhook destination validation", () => {
  it.each([
    ["IPv4 loopback", "127.0.0.1"],
    ["IPv4 private 10/8", "10.2.3.4"],
    ["IPv4 private 172.16/12", "172.20.1.1"],
    ["IPv4 private 192.168/16", "192.168.1.2"],
    ["IPv4 IETF Protocol Assignments 192.0.0/24", "192.0.0.5"],
    ["IPv4 TEST-NET-1 192.0.2/24", "192.0.2.5"],
    ["IPv4 link-local", "169.254.169.254"],
    ["IPv6 unspecified", "::"],
    ["IPv6 loopback", "::1"],
    ["IPv6 unique-local", "fd12::1"],
    ["IPv6 link-local", "fe80::1"],
    ["IPv4-mapped loopback", "::ffff:127.0.0.1"],
    ["hex IPv4-mapped loopback", "::ffff:7f00:1"],
    ["6to4 loopback", "2002:7f00:0001::"],
    ["Teredo private client", "2001:0000:4136:e378:8000:63bf:f5ff:fffa"],
  ])("rejects %s (%s)", (_label, address) => {
    expect(isIP(address)).not.toBe(0);
    expect(isUnsafeWebhookAddress(address)).toBe(true);
    expect(() =>
      assertWebhookUrlForRegistration(`https://[${address}]/hook`),
    ).toThrow();
  });

  it.each(["localhost", "localhost.", "hooks.localhost"])(
    "rejects local hostname %s",
    (hostname) => {
      expect(() =>
        assertWebhookUrlForRegistration(`https://${hostname}/hook`),
      ).toThrow(/localhost/);
    },
  );

  it("refuses a hostname that resolves to any private address", async () => {
    await expect(
      assertWebhookDestinationAllowed(
        "https://mixed.example/hook",
        async () => [
          { address: "93.184.216.34", family: 4 },
          { address: "10.0.0.5", family: 4 },
        ],
      ),
    ).rejects.toThrow(/private or reserved/);
  });

  it("pins the first public resolution instead of using a later private DNS answer", async () => {
    let resolutions = 0;
    const resolveAddresses = async () => {
      resolutions += 1;
      return resolutions === 1
        ? [{ address: "93.184.216.34", family: 4 }]
        : [{ address: "127.0.0.1", family: 4 }];
    };

    await expect(
      assertWebhookDestinationAllowed(
        "https://rebind.example/hook",
        resolveAddresses,
      ),
    ).resolves.toEqual({ address: "93.184.216.34", family: 4 });
    expect(resolutions).toBe(1);
  });

  it("allows a public literal address", () => {
    expect(isUnsafeWebhookAddress("93.184.216.34")).toBe(false);
    expect(() =>
      assertWebhookUrlForRegistration("https://93.184.216.34/hook"),
    ).not.toThrow();
  });

  it.each(["2002:5db8:d822::1", "2001:0000:4136:e378:8000:63bf:a247:27dd"])(
    "allows a 6to4/Teredo address embedding a public IPv4 (%s)",
    (address) => {
      expect(isUnsafeWebhookAddress(address)).toBe(false);
      expect(() =>
        assertWebhookUrlForRegistration(`https://[${address}]/hook`),
      ).not.toThrow();
    },
  );

  it("rejects a hostname resolving to a 6to4 address with a private IPv4", async () => {
    await expect(
      assertWebhookDestinationAllowed(
        "https://tunnel.example/hook",
        async () => [{ address: "2002:7f00:0001::", family: 6 }],
      ),
    ).rejects.toThrow(/private or reserved/);
  });

  it("allows a 192.0.x.x address outside the two reserved /24s (#480)", () => {
    // 192.0.1.0/24 and the rest of 192.0.0.0/16 beyond the two reserved
    // blocks are ordinary, publicly-routable unicast space.
    expect(isUnsafeWebhookAddress("192.0.1.5")).toBe(false);
    expect(() =>
      assertWebhookUrlForRegistration("https://192.0.1.5/hook"),
    ).not.toThrow();
  });
});
