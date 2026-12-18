import { expect, test } from "@jest/globals";

test("NodeNext requires .js on relative ESM imports", async () => {
  // @ts-expect-error TS2835: Bundler resolution would leave this directive unused.
  type Extensionless = typeof import("../utils/html");
  const html: Extensionless = await import("../utils/html.js");
  expect(html.escapeHtml).toEqual(expect.any(Function));
});
