/* global document, history, location, MouseEvent -- the back-control checks run in the jsdom test environment. */
// The legal pages: what the privacy policy discloses, the way back to the app
// from them, and the site's Content Security Policy that governs them.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const read = path => readFileSync(path, "utf8");
const pages = ["index.html", "privacy-policy.html", "terms-of-service.html"].map(name => [name, read("public/legal/" + name)]);
const policy = read("public/legal/privacy-policy.html");
const text = policy.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("privacy policy", () => {
  it("carries the new revision date", () => {
    expect(policy).toContain("Last updated: December 28, 2026");
  });

  it("says when the Watch reads wrist motion and what it keeps", () => {
    const watch = text.split("iPhone, Apple Watch and courses")[1].split("Food, barcode and terrain lookups")[0];
    expect(watch).toContain("Counting a set with the rep counter is your choice each time");
    expect(watch).toMatch(/A free lifting workout is different\. The Watch listens for sets throughout the workout/);
    expect(watch).toMatch(/walking, running, cycling or driving, so that these aren’t offered as a set/);
    expect(watch).toContain("it keeps reading wrist motion to find each set and suggest which lift it was");
    expect(watch).toContain("Free lifting has no switch to turn the listening off");
    expect(watch).toContain("The Watch shows each count first");
    expect(watch).toContain("No set is logged until you confirm it");
    // What the Watch does when the athlete turns the setting off. The policy is HTML, so its "&" is written "&amp;".
    // The Watch-side lines that keep these three sentences true are pinned in src/__tests__/privacyManifests.test.js.
    // The three run on from one another with nothing between them to take a promise back.
    expect(watch).toContain("No set is logged until you confirm it. To stop the Watch reading wrist motion altogether, "
      + "turn Motion &amp; Fitness off for the app in your Apple Watch privacy settings. "
      + "The rep counter then doesn’t start and free lifting doesn’t listen for sets; if either is running, it stops within a few seconds. "
      + "You can still log every set yourself. Raw motion readings are held");
    // They close the paragraph that says when the Watch reads, and the setting is named nowhere else in the policy.
    expect(policy).toContain("No set is logged until you confirm it. To stop the Watch reading wrist motion altogether,");
    expect(policy).toContain("You can still log every set yourself.</p>");
    expect(policy.match(/Motion (?:&amp;|&|and) Fitness/gi)).toEqual(["Motion &amp; Fitness"]);
    expect(policy).not.toMatch(/Motion & Fitness/);
    expect(watch).toMatch(/Raw motion readings are held in the Watch’s memory [^.]*\. They are never saved or sent/);
    // Not every summary holds every item: a detected set has no lift until it is confirmed.
    expect(watch).toContain("A summary can include which lift it was and when");
    expect(watch).toMatch(/summaries stay on the Watch and are left out of its backups/);
    expect(watch).toContain("The Watch keeps a limited number of the most recent ones for each lift");
    expect(watch).toMatch(/Rep learning is on for each lift until you turn it off/);
    // Only deleting the account in the iPhone app reaches the Watch, so the policy says what to do otherwise.
    expect(watch).toContain("Deleting your account in the iPhone app erases these summaries from the paired Watch the next time the two connect");
    expect(watch).toContain("If you delete your account another way, removing the app from the Watch erases them");
    expect(watch).toContain("it reads measurements such as heart rate, active energy and distance, and saves the workout");
    expect(watch).toMatch(/including the rep count as the Watch counts\. The iPhone displays that count and does not save it/);
    // One Action button press can log an estimate unseen, so the policy can't promise that every count is checked.
    expect(text).not.toMatch(/You check every count|optional rep counting|HealthKit|Deleting your account in the app erases/);
  });

  it("names the services that receive lookups, and which come straight from the device", () => {
    expect(text).toContain("the App’s server sends the search terms to the USDA FoodData Central API");
    expect(text).toContain("It does not send your account, your device or your IP address.");
    expect(text).not.toMatch(/your device sends the search terms/);
    expect(text).toContain("sends the scanned barcode number to Open Food Facts");
    expect(text).toContain("USGS elevation service");
    expect(text).toMatch(/receive what you look up and your IP address/);
  });

  it("describes Coach usage records and what goes to Ollama Cloud", () => {
    expect(text).toMatch(/Each Coach request also stores a usage record linked to your account/);
    expect(text).toMatch(/does not contain your question or the reply/);
    expect(text).toMatch(/Ollama processes it under its own terms and privacy policy/);
  });

  it("lists Apple among the services information is shared with", () => {
    const sharing = text.split("5. How we share information")[1].split("6. Cookies")[0];
    expect(sharing).toMatch(/Apple: processes Pro purchases/);
  });

  it("says Apple Health daily values join the training log automatically", () => {
    expect(text).toMatch(/adds each day’s steps and weight to your training log automatically/);
    expect(text).toMatch(/sleep, resting heart rate and heart rate variability when Oura or WHOOP isn’t connected/);
    expect(text).not.toMatch(/Imported entries you choose to log can sync/);
  });

  it("describes only the public app, not the personal Xcode build", () => {
    expect(text).not.toMatch(/Personal Xcode build|personal build/i);
  });

  it("says disconnecting also revokes access at the provider", () => {
    expect(text).toMatch(/The App also asks the provider to revoke its access/);
  });
});

describe("back to the app", () => {
  it.each(pages)("%s opens with a 44px Back to app control and an external script", (_name, html) => {
    const body = html.split("<body>")[1];
    expect(body.indexOf('id="back-to-app"')).toBeGreaterThan(-1);
    expect(body.indexOf('id="back-to-app"')).toBeLessThan(body.indexOf("<h1"));
    expect(html).toMatch(/<a class="back" id="back-to-app" href="\/">Back to app<\/a>/);
    expect(html).toMatch(/\.back \{[^}]*min-height: 44px/);
    expect(html).toContain('<script src="back.js"></script>');
    expect(html).not.toMatch(/<script>(?!<)/);
    expect(html).toContain("viewport-fit=cover");
  });

  describe("behaviour", () => {
    const script = read("public/legal/back.js");
    const setReferrer = value => Object.defineProperty(document, "referrer", { value, configurable: true });
    function open(referrer) {
      setReferrer(referrer);
      document.body.innerHTML = pages[1][1].split("<body>")[1].split("</body>")[0];
      new Function(script)();
      const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
      return { event, link: document.getElementById("back-to-app") };
    }
    afterEach(() => { vi.restoreAllMocks(); setReferrer(""); document.body.innerHTML = ""; });

    it("goes back when the athlete came from this site", () => {
      const back = vi.spyOn(history, "back").mockImplementation(() => {});
      const { event, link } = open(location.origin + "/#/settings");
      link.dispatchEvent(event);
      expect(back).toHaveBeenCalledOnce();
      expect(event.defaultPrevented).toBe(true);
    });

    it("goes back when the app's web view reports no referrer but has history", () => {
      const back = vi.spyOn(history, "back").mockImplementation(() => {});
      history.pushState({}, "", location.href);
      const { event, link } = open("");
      link.dispatchEvent(event);
      expect(back).toHaveBeenCalledOnce();
    });

    it("opens the app's home page when the athlete arrived from elsewhere", () => {
      const back = vi.spyOn(history, "back").mockImplementation(() => {});
      const { event, link } = open("https://search.example/results");
      link.dispatchEvent(event);
      expect(back).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
      expect(link.getAttribute("href")).toBe("/");
    });
  });
});

describe("site Content Security Policy", () => {
  const csp = read("netlify.toml").match(/Content-Security-Policy = "([^"]+)"/)[1];
  const directive = name => csp.split(";").map(part => part.trim()).find(part => part.startsWith(name + " "));

  it("forbids base URLs and plugins and loads scripts only from the site", () => {
    expect(directive("base-uri")).toBe("base-uri 'none'");
    expect(directive("object-src")).toBe("object-src 'none'");
    expect(directive("script-src")).toBe("script-src 'self'");
  });

  it("connects only to the production Supabase project", () => {
    const connect = directive("connect-src");
    expect(connect).toContain("https://bvknpdayviaxwgcayggj.supabase.co");
    expect(connect).not.toContain("*.supabase.co");
  });

  it("leaves the iPhone build's injected policy to the app page, so the legal pages' script runs", () => {
    const build = read("scripts/build-ios-web.mjs");
    expect(build).toMatch(/transformIndexHtml/);
    for (const [, html] of pages) expect(html).not.toMatch(/http-equiv="Content-Security-Policy"/i);
  });
});
