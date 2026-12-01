// @vitest-environment node
import { describe, expect, it } from "vitest";
import { linkedTab, withoutTabLink } from "../tabLink";

const origin = "https://example.test";

describe("links into a screen", () => {
  it("names a tab or Recovery, in any case, on this origin only", () => {
    expect(linkedTab("/?tab=Recovery", origin)).toBe("Recovery");
    expect(linkedTab("/?tab=recovery", origin)).toBe("Recovery");
    expect(linkedTab(origin + "/?tab=Train", origin)).toBe("Train");
    expect(linkedTab("/?tab=Settings", origin)).toBeNull();
    expect(linkedTab("/", origin)).toBeNull();
    expect(linkedTab("https://elsewhere.test/?tab=Train", origin)).toBeNull();
  });

  it("comes out of the address and leaves everything else", () => {
    expect(withoutTabLink(origin + "/?tab=Recovery", origin)).toBe("/");
    expect(withoutTabLink(origin + "/settings?oura_connected=true&tab=Train#x", origin)).toBe("/settings?oura_connected=true#x");
    expect(withoutTabLink(origin + "/?a=1", origin)).toBeNull();
  });
});
