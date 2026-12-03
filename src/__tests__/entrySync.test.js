// Two devices editing one day. The merge keeps both devices' changes; the
// server-copy store says what each shown day was built on.
import { beforeEach, describe, expect, it } from "vitest";
import { defaultDay } from "../constants";
import {
  MAX_WAITING_SENDS, adoptServerRows, coverServerDays, forgetOtherAccounts, forgetServerDays, mergeEntryDay, noteSaveAttempt, omitDays,
  onServerCopy, rememberEmptyDay, rememberLaunchRead, rememberSavedDay, rememberServerDays, restoreServerDays, sameValue, serverClock,
  serverCopy, serverDayRecords, settleSaveAttempts, settleServerDay, waitingSends,
} from "../entrySync";

const day = (change = {}) => {
  const base = defaultDay();
  return { ...base, ...change, workout: { ...base.workout, ...change.workout }, nutrition: { ...base.nutrition, ...change.nutrition }, body: { ...base.body, ...change.body } };
};
const breakfast = { id: "m1", name: "Oats", calories: 400 };
const lunch = { id: "m2", name: "Rice", calories: 600 };
const benchSet = { Bench: { sets: [{ done: true, weight: "100", reps: "8" }] } };

describe("mergeEntryDay", () => {
  it("keeps breakfast logged on the web when the phone saves a set to the same day", () => {
    const morning = day();
    const phone = day({ workout: { exercises: benchSet } });
    const web = day({ nutrition: { calories: "400", meals: [breakfast] } });
    const merged = mergeEntryDay(morning, phone, web);
    expect(merged.workout.exercises).toEqual(benchSet);
    expect(merged.nutrition.meals).toEqual([breakfast]);
    expect(merged.nutrition.calories).toBe("400");
  });

  it("answers the other side's day when only one side changed", () => {
    const base = day({ body: { weight: "180" } });
    const changed = day({ body: { weight: "181" } });
    expect(mergeEntryDay(base, base, changed)).toEqual(changed);
    expect(mergeEntryDay(base, changed, base)).toEqual(changed);
    expect(mergeEntryDay(base, changed, changed)).toEqual(changed);
  });

  it("merges records field by field and keeps this device's value when both changed it", () => {
    const base = day({ body: { weight: "180", sleep: "7" } });
    const phone = day({ body: { weight: "181", sleep: "7" }, workout: { exercises: benchSet } });
    const web = day({ body: { weight: "182", sleep: "8" }, workout: { exercises: { Squat: { sets: [{ done: true }] } } } });
    const merged = mergeEntryDay(base, phone, web);
    expect(merged.body).toMatchObject({ weight: "181", sleep: "8" });
    expect(Object.keys(merged.workout.exercises).sort()).toEqual(["Bench", "Squat"]);
  });

  it("merges lists by id: both additions kept, a removal kept unless the other device changed the item", () => {
    const base = day({ nutrition: { meals: [breakfast, lunch] } });
    const snack = { id: "m3", name: "Apple", calories: 95 };
    const dinner = { id: "m4", name: "Pasta", calories: 800 };
    // Phone removed lunch and added a snack; web added dinner.
    const merged = mergeEntryDay(base, day({ nutrition: { meals: [breakfast, snack] } }), day({ nutrition: { meals: [breakfast, lunch, dinner] } }));
    expect(merged.nutrition.meals.map(m => m.id)).toEqual(["m1", "m3", "m4"]);
    // Web edited lunch's servings after the phone removed it: the edit survives.
    const edited = { ...lunch, qty: 2 };
    expect(mergeEntryDay(base, day({ nutrition: { meals: [breakfast] } }), day({ nutrition: { meals: [breakfast, edited] } })).nutrition.meals)
      .toEqual([breakfast, edited]);
    // Both changed the same item: its fields merge.
    const phoneItem = { ...breakfast, qty: 2 };
    const webItem = { ...breakfast, note: "with milk" };
    expect(mergeEntryDay(base, day({ nutrition: { meals: [phoneItem, lunch] } }), day({ nutrition: { meals: [webItem, lunch] } })).nutrition.meals[0])
      .toEqual({ ...breakfast, qty: 2, note: "with milk" });
  });

  it("adds both devices' amounts to the day's nutrition totals", () => {
    const base = day({ nutrition: { calories: "500", water: "16" } });
    const phone = day({ nutrition: { calories: "1100", water: "24", meals: [lunch] } });
    const web = day({ nutrition: { calories: "900", water: "32", meals: [breakfast] } });
    const merged = mergeEntryDay(base, phone, web);
    expect(merged.nutrition).toMatchObject({ calories: "1500", water: "40" });
    expect(merged.nutrition.meals.map(m => m.id)).toEqual(["m2", "m1"]);
  });

  it("counts a glass logged on each device, though both days then look the same", () => {
    const base = day({ nutrition: { water: "8" } });
    const glass = day({ nutrition: { water: "16" } });
    expect(mergeEntryDay(base, glass, glass).nutrition.water).toBe("24");
    // Any other change made on both is one change.
    const weighed = day({ body: { weight: "181" } });
    expect(mergeEntryDay(day(), weighed, weighed)).toEqual(weighed);
  });

  it("keeps the totals what the merged foods add up to, plus what was typed in", () => {
    const base = day({ nutrition: { calories: "1000", meals: [breakfast, lunch] } });
    // Both took lunch off; the phone added a snack, the web typed in 150.
    const snack = { id: "m3", name: "Apple", calories: 100 };
    const phone = day({ nutrition: { calories: "500", meals: [breakfast, snack] } });
    const web = day({ nutrition: { calories: "550", meals: [breakfast] } });
    const merged = mergeEntryDay(base, phone, web);
    expect(merged.nutrition.meals.map(m => m.id)).toEqual(["m1", "m3"]);
    expect(merged.nutrition.calories).toBe("650");
    // Both added the same food (a send whose answer was lost): it counts once.
    const both = day({ nutrition: { calories: "1100", meals: [breakfast, lunch, snack] } });
    expect(mergeEntryDay(base, both, { ...both, nutrition: { ...both.nutrition, water: "8" } }).nutrition).toMatchObject({ calories: "1100", water: "8" });
  });

  describe("a lift's sets, which have no ids, merge set by set in their places", () => {
    const set = (weight, reps, done = true) => ({ done, weight: String(weight), reps: String(reps) });
    const bench = sets => day({ workout: { exercises: { Bench: { sets } } } });
    const merged = (base, phone, web) => mergeEntryDay(base && bench(base), bench(phone), bench(web)).workout.exercises.Bench.sets;

    it("keeps the sets both devices added, the server's first", () => {
      expect(merged([set(100, 5)], [set(100, 5), set(110, 3)], [set(100, 5), set(105, 5)])).toEqual([set(100, 5), set(105, 5), set(110, 3)]);
    });

    it("keeps changes each device made to different sets, and to different fields of one set", () => {
      const open = set(100, 5, false);
      expect(merged([open, open], [set(100, 5), open], [open, set(100, 6)])).toEqual([set(100, 5), set(100, 6)]);
      // One ticked it done, the other typed its reps.
      expect(merged([set(100, "", false)], [set(100, "", true)], [set(100, 8, false)])).toEqual([set(100, 8, true)]);
      // Both typed the weight: this device's is the newer intent.
      expect(merged([set(100, 5)], [set(110, 5)], [set(105, 5)])).toEqual([set(110, 5)]);
    });

    it("takes off a set one device took off, unless the other changed it", () => {
      expect(merged([set(100, 5), set(105, 5)], [set(100, 5)], [set(100, 5), set(105, 5), set(110, 3)])).toEqual([set(100, 5), set(110, 3)]);
      expect(merged([set(100, 5), set(105, 5, false)], [set(100, 5)], [set(100, 5), set(105, 5)])).toEqual([set(100, 5), set(105, 5)]);
      expect(merged([set(100, 5), set(105, 5)], [set(100, 5), set(105, 5), set(110, 3)], [set(100, 5)])).toEqual([set(100, 5), set(110, 3)]);
    });

    it("never takes off a set the edited view didn't show", () => {
      // An older view of the day: the server has a set saved since.
      expect(merged([set(100, 5)], [], [set(100, 5), set(105, 5)])).toEqual([set(105, 5)]);
      expect(merged([set(100, 5, false)], [set(100, 5)], [set(100, 5, false), set(105, 5)])).toEqual([set(100, 5), set(105, 5)]);
      // A day edited without having it on screen: built on an empty day.
      expect(merged(null, [set(110, 3)], [set(100, 5), set(105, 5)])).toEqual([set(100, 5), set(105, 5), set(110, 3)]);
      expect(merged([], [set(110, 3)], [set(100, 5)])).toEqual([set(100, 5), set(110, 3)]);
    });

    it("counts a set both devices added in the same place once", () => {
      expect(merged([set(100, 5)], [set(100, 5), set(105, 5)], [set(100, 5), set(105, 5)])).toEqual([set(100, 5), set(105, 5)]);
      // Each grew the grid by open sets: the longer grid, not both.
      const open = set("", "", false);
      expect(merged([set(100, 5)], [set(100, 5), open], [set(100, 5), open, open])).toEqual([set(100, 5), open, open]);
    });

    it("finds a set by its content when sets before it were taken off or added", () => {
      // The other device took off the first set; this one, the second.
      expect(merged([set(100, 5), set(105, 5)], [set(100, 5)], [set(105, 5)])).toEqual([]);
      // A set added before this device's sets doesn't move its change.
      expect(merged([set(100, 5), set(105, 5, false)], [set(100, 5), set(105, 5)], [set(100, 5), set(60, 10), set(105, 5, false)]))
        .toEqual([set(100, 5), set(60, 10), set(105, 5)]);
      expect(merged([set(100, 5), set(105, 5)], [set(100, 5)], [set(100, 5), set(60, 10), set(105, 5)])).toEqual([set(100, 5), set(60, 10)]);
    });

    // The logging screens show a grid of the prescribed sets and edit it in place.
    describe("in a grid of open slots", () => {
      const open = set("", "", false);
      const at = (weight, reps, completedAt) => ({ ...set(weight, reps), completedAt });

      it("keeps both sets when each device logged one in the same open slot", () => {
        // This device's view showed the slot open; the other had ticked its set there.
        expect(merged([at(100, 5, "t1"), open, open], [at(100, 5, "t1"), at(110, 3, "t3"), open], [at(100, 5, "t1"), at(105, 5, "t2"), open]))
          .toEqual([at(100, 5, "t1"), at(105, 5, "t2"), at(110, 3, "t3"), open]);
        // Typing into the slot, before ticking it, doesn't change the other's set either.
        expect(merged([at(100, 5, "t1"), open], [at(100, 5, "t1"), set(110, "", false)], [at(100, 5, "t1"), at(105, 5, "t2")]))
          .toEqual([at(100, 5, "t1"), at(105, 5, "t2"), set(110, "", false)]);
        // A set reopened on one device (its stamp taken off) and retyped on the other is one set.
        expect(merged([at(100, 5, "t1")], [at(100, 6, "t1")], [set(100, 5, false)])).toEqual([set(100, 6, false)]);
      });

      it("keeps a set once, by its stamp, when the two sides have it in different places", () => {
        // The server's list lost the open slots and gained a set before this
        // one, whose reps the other device changed; this device logged a set
        // in the next open slot and changed the same set's reps.
        expect(merged([at(105, 5, "t20"), open, open], [at(105, 9, "t20"), at(110, 8, "t36"), open], [at(275, 12, "t3"), at(105, 4, "t20")]))
          .toEqual([at(275, 12, "t3"), at(105, 9, "t20"), at(110, 8, "t36")]);
        // Both took the same set (from a day saved since) into different open slots.
        expect(merged([open, open], [at(100, 9, "t7"), open], [open, at(100, 5, "t7")])).toEqual([at(100, 9, "t7")]);
        // Both added it, with different reps.
        expect(merged([], [at(100, 9, "t7")], [at(100, 5, "t7")])).toEqual([at(100, 9, "t7")]);
      });

      it("fills the other device's open slots with this device's sets when both filled in a grid from an empty day", () => {
        expect(merged(null, [set(110, 3), open, open], [set(100, 5), set(105, 5), open])).toEqual([set(100, 5), set(105, 5), set(110, 3)]);
        expect(merged(null, [open, set(110, 3), open], [set(100, 5), open, open])).toEqual([set(100, 5), set(110, 3), open]);
        expect(merged([], [set(110, 3), open], [open])).toEqual([set(110, 3), open]);
      });
    });

    it("takes a set ticked again (a new stamp) for another set, not the same one changed", () => {
      const at = (weight, reps, completedAt) => ({ ...set(weight, reps), completedAt });
      // Both took off the copy's set and logged their own in its place.
      expect(merged([at(100, 5, "t1")], [at(110, 3, "t3")], [at(105, 5, "t2")])).toEqual([at(105, 5, "t2"), at(110, 3, "t3")]);
      // Typing in a ticked set keeps its stamp: the same set, changed.
      expect(merged([at(100, 5, "t1")], [at(100, 6, "t1")], [at(105, 5, "t1")])).toEqual([at(105, 6, "t1")]);
    });
  });

  // Only a lift's sets merge item by item. A mix of two other lists can name
  // an item twice or leave one out.
  describe("other lists without ids, and the day's frozen plan, are one device's when both changed them", () => {
    const orders = names => names.length <= 1 ? [names] : names.flatMap((name, i) =>
      orders([...names.slice(0, i), ...names.slice(i + 1)]).map(rest => [name, ...rest]));
    const ordered = names => day({ workout: { exerciseOrder: { main: { names, at: "2026-12-03T10:" + names.join("") } } } });

    it("keeps one device's order of a session's lifts, never a mix of both", () => {
      const base = ["A", "B", "C", "D"];
      // The order the watch sent last, over an older cached day, and the order saved since.
      expect(mergeEntryDay(ordered(base), ordered(["C", "A", "B", "D"]), ordered(["A", "B", "D", "C"])).workout.exerciseOrder.main.names)
        .toEqual(["C", "A", "B", "D"]);
      const wrong = [];
      for (const phone of orders(base)) {
        for (const web of orders(base)) {
          const names = mergeEntryDay(ordered(base), ordered(phone), ordered(web)).workout.exerciseOrder.main.names;
          const expected = sameValue(phone, base) ? web : phone;
          if (!sameValue(names, expected)) wrong.push({ phone, web, names });
        }
      }
      expect(wrong).toEqual([]);
    });

    it("keeps one device's frozen plan for the day whole when each froze its own", () => {
      // Each device made today's first lift edit before it had the other's,
      // after a different recovery reading.
      const lift = (name, sets) => ({ name, sets, reps: "8-10" });
      const phonePlan = { dateKey: "2026-12-03", day: { code: "UP", lifting: [lift("Bench Press", 3), lift("Barbell Row", 2)],
        adaptation: { dateKey: "2026-12-03", status: "reduce", reason: "Recovery is low." } } };
      const webPlan = { dateKey: "2026-12-03", day: { code: "UP", lifting: [lift("Bench Press", 3), lift("Barbell Row", 3)],
        sessions: [{ id: "upper", lifting: [lift("Bench Press", 3), lift("Barbell Row", 3)], cardio: null }],
        adaptation: { dateKey: "2026-12-03", status: "progress", reason: "Recovery is high." } } };
      const frozen = (plan, set) => day({ workout: { customPlanSnapshot: plan, exercises: { "Bench Press": { sets: [set] } } } });
      const merged = mergeEntryDay(null, frozen(phonePlan, { done: true, weight: "135", reps: "6", completedAt: "p1" }),
        frozen(webPlan, { done: true, weight: "140", reps: "8", completedAt: "w1" }));
      expect(merged.workout.customPlanSnapshot).toEqual(phonePlan);
      // The sets both logged still merge.
      expect(merged.workout.exercises["Bench Press"].sets.map(set => set.completedAt)).toEqual(["w1", "p1"]);
    });
  });

  it("treats a missing copy as the empty day both devices start from", () => {
    const phone = day({ workout: { exercises: benchSet } });
    const web = day({ nutrition: { meals: [breakfast] } });
    const merged = mergeEntryDay(null, phone, web);
    expect(merged.workout.exercises).toEqual(benchSet);
    expect(merged.nutrition.meals).toEqual([breakfast]);
    // A sparse stored day compares in its filled-in shape: no phantom changes.
    expect(mergeEntryDay({ body: { weight: "180" } }, day({ body: { weight: "180" } }), { body: { weight: "181" } }).body.weight).toBe("181");
  });

  it("compares JSON values regardless of key order or undefined fields", () => {
    expect(sameValue({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(sameValue({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(sameValue({ a: 1 }, { a: "1" })).toBe(false);
    expect(sameValue([1], { 0: 1 })).toBe(false);
  });
});

describe("server copies", () => {
  beforeEach(() => forgetOtherAccounts(null));

  it("remembers versions, content-only copies, unknown days and a covered window", () => {
    rememberServerDays("alice", { "2026-11-01": { a: 1 }, "2026-11-02": { b: 2 } }, { "2026-11-01": "v1" });
    expect(serverCopy("alice", "2026-11-01")).toMatchObject({ payload: { a: 1 }, version: "v1" });
    expect(serverCopy("alice", "2026-11-02")).toMatchObject({ payload: { b: 2 }, version: undefined });
    expect(serverCopy("alice", "2026-11-03")).toBeNull();
    coverServerDays("alice", "2026-11-03");
    expect(serverCopy("alice", "2026-11-04")).toMatchObject({ payload: null, version: null });
    expect(serverCopy("alice", "2026-10-01")).toBeNull();
    forgetServerDays("alice", ["2026-11-05", "2026-11-01"]);
    expect(serverCopy("alice", "2026-11-05")).toBeNull();
    expect(serverCopy("alice", "2026-11-01")).toBeNull();
    expect(serverCopy("bob", "2026-11-02")).toBeNull();
    // Loading the same account again keeps the copies its unsent edits were built on.
    forgetOtherAccounts("alice");
    expect(serverCopy("alice", "2026-11-02")).toMatchObject({ payload: { b: 2 } });
    forgetOtherAccounts("bob");
    expect(serverCopy("alice", "2026-11-02")).toBeNull();
  });

  it("omits days already shown", () => {
    expect(omitDays({ a: 1, b: 2, c: 3 }, { b: {}, d: {} })).toEqual({ a: 1, c: 3 });
    expect(omitDays(undefined, {})).toEqual({});
  });

  it("adopts re-read days except those waiting to upload or saved during the read", () => {
    const shown = {
      "2026-11-10": day({ body: { weight: "180" } }),
      "2026-11-11": day({ body: { weight: "170" } }),
      "2026-11-12": day({ body: { weight: "160" } }),
      "2026-11-13": day({ body: { weight: "150" } }),
    };
    rememberServerDays("alice", shown, { "2026-11-10": "v1", "2026-11-11": "v1", "2026-11-12": "v1", "2026-11-13": "v1" });
    const since = serverClock();
    // A save finished while the read was out.
    rememberServerDays("alice", { "2026-11-12": shown["2026-11-12"] }, { "2026-11-12": "v3" });
    const rows = [
      { entry_date: "2026-11-10", payload: day({ body: { weight: "181" } }), updated_at: "v2" },
      { entry_date: "2026-11-11", payload: day({ body: { weight: "171" } }), updated_at: "v2" },
      { entry_date: "2026-11-12", payload: day({ body: { weight: "161" } }), updated_at: "v2" },
      { entry_date: "2026-11-13", payload: shown["2026-11-13"], updated_at: "v1" },
      { entry_date: "2026-11-14", payload: { nutrition: { water: "8" } }, updated_at: "v1" },
    ];
    const updates = adoptServerRows("alice", shown, rows, { pending: { "2026-11-11": shown["2026-11-11"] }, since });
    expect(Object.keys(updates).sort()).toEqual(["2026-11-10", "2026-11-14"]);
    expect(updates["2026-11-10"].body.weight).toBe("181");
    expect(updates["2026-11-14"]).toEqual(day({ nutrition: { water: "8" } }));
    expect(serverCopy("alice", "2026-11-10").version).toBe("v2");
    expect(serverCopy("alice", "2026-11-11").version).toBe("v1");
    expect(serverCopy("alice", "2026-11-12").version).toBe("v3");
  });

  it("keeps a shown change that isn't saved yet when adopting another device's change", () => {
    const base = day({ body: { weight: "180" } });
    rememberServerDays("alice", { "2026-11-10": base }, { "2026-11-10": "v1" });
    const shown = { "2026-11-10": day({ body: { weight: "180", sleep: "7" } }) };
    const updates = adoptServerRows("alice", shown, [{ entry_date: "2026-11-10", payload: day({ body: { weight: "181" } }), updated_at: "v2" }], { since: serverClock() });
    expect(updates["2026-11-10"].body).toMatchObject({ weight: "181", sleep: "7" });
  });

  it("builds a day edited without being shown on an empty day, whatever was known of it", () => {
    rememberServerDays("alice", { "2026-11-10": day({ nutrition: { water: "16" } }) });
    rememberEmptyDay("alice", "2026-11-10");
    rememberEmptyDay("alice", "2026-11-11");
    expect(serverCopy("alice", "2026-11-10")).toMatchObject({ payload: null, version: null });
    expect(serverCopy("alice", "2026-11-11")).toMatchObject({ payload: null, version: null });
  });

  it("builds the launch read's days on it, cached days it didn't return on the cache, and waiting edits on their own", () => {
    const cached = day({ body: { weight: "180" } });
    rememberServerDays("alice", { "2026-11-10": day({ body: { weight: "181" } }), "2026-11-12": cached }, { "2026-11-10": "v5", "2026-11-12": "v1" });
    rememberLaunchRead("alice", {
      cached: { "2026-11-10": cached, "2026-11-11": cached, "2026-11-12": cached },
      recent: { "2026-11-11": day(), "2026-11-12": day() },
      versions: { "2026-11-11": "v2", "2026-11-12": "v3" },
      edits: { "2026-11-12": cached },
    });
    expect(serverCopy("alice", "2026-11-10")).toMatchObject({ payload: cached, version: undefined });
    expect(serverCopy("alice", "2026-11-11")).toMatchObject({ payload: day(), version: "v2" });
    expect(serverCopy("alice", "2026-11-12")).toMatchObject({ payload: cached, version: "v1" });
  });
});

describe("sends whose answers never came", () => {
  beforeEach(() => forgetOtherAccounts(null));
  const D = "2026-11-10";
  const base = day();
  const first = day({ nutrition: { water: "8" } });
  const second = day({ nutrition: { water: "16" } });

  it("notes each send with the copy, and a retry of a send keeps its id", () => {
    let made = 0;
    const newId = () => "s" + ++made;
    expect(noteSaveAttempt("alice", D, { expected: "v1", local: first, saving: first }, newId)).toBeNull();
    rememberServerDays("alice", { [D]: base }, { [D]: "v1" });
    expect(noteSaveAttempt("alice", D, { expected: "v1", local: first, saving: first }, newId).id).toBe("s1");
    expect(noteSaveAttempt("alice", D, { expected: "v1", local: second, saving: second }, newId).id).toBe("s2");
    // The same day over the same version again: the same send.
    expect(noteSaveAttempt("alice", D, { expected: "v1", local: first, saving: first }, newId).id).toBe("s1");
    // Over another version it's another send.
    expect(noteSaveAttempt("alice", D, { expected: "v2", local: first, saving: first }, newId).id).toBe("s3");
    expect(waitingSends(serverCopy("alice", D))).toEqual(["s1", "s2", "s3"]);
    // The waiting edit is kept only when it isn't the day sent.
    expect(serverCopy("alice", D).attempts[0]).toEqual({ id: "s1", expected: "v1", saving: first });
    expect(noteSaveAttempt("alice", D, { expected: "v1", local: second, saving: first }, newId).id).toBe("s4");
    expect(serverCopy("alice", D).attempts[3]).toEqual({ id: "s4", expected: "v1", local: second, saving: first });
    // A new copy starts without them.
    rememberServerDays("alice", { [D]: base }, { [D]: "v2" });
    expect(serverCopy("alice", D).attempts).toBeUndefined();
  });

  it("never forgets a waiting send until an answer about the day comes", () => {
    rememberServerDays("alice", { [D]: base }, { [D]: "v1" });
    let made = 0;
    for (let i = 0; i < 100; i++) noteSaveAttempt("alice", D, { expected: "v1", local: first, saving: day({ notes: String(i) }) }, () => "s" + ++made);
    expect(waitingSends(serverCopy("alice", D))).toHaveLength(100);
    expect(MAX_WAITING_SENDS).toBe(64);
  });

  it("settles every waiting send with the answer: the saved one, still on the server or saved over since", () => {
    const note = () => {
      rememberServerDays("alice", { [D]: base }, { [D]: "v1" });
      noteSaveAttempt("alice", D, { expected: "v1", local: first, saving: first }, () => "s1");
      noteSaveAttempt("alice", D, { expected: "v1", local: second, saving: second }, () => "s2");
    };
    note();
    expect(settleSaveAttempts("alice", D, ["s1"], first)).toEqual({ local: first, saving: first, exact: true, behind: false });
    expect(serverCopy("alice", D).attempts).toBeUndefined();
    note();
    expect(settleSaveAttempts("alice", D, ["w1", "s2"], first)).toEqual({ local: second, saving: second, exact: false, behind: false });
    // The same day from another device isn't this device's send.
    note();
    expect(settleSaveAttempts("alice", D, ["w1"], first)).toBeNull();
    expect(serverCopy("alice", D)).toMatchObject({ payload: base, version: "v1" });
    expect(serverCopy("alice", D).attempts).toBeUndefined();
  });

  it("keeps the sends over the version the answer reports, which may still be saved", () => {
    rememberServerDays("alice", { [D]: base }, { [D]: undefined });
    noteSaveAttempt("alice", D, { expected: "v1", local: first, saving: first }, () => "s1");
    noteSaveAttempt("alice", D, { expected: "v2", local: first, saving: first }, () => "s2");
    noteSaveAttempt("alice", D, { expected: "v2", local: second, saving: second }, () => "s3");
    noteSaveAttempt("alice", D, { expected: null, local: second, saving: second }, () => "s4");
    // At v2, s1 can never be saved; s2 and s3 can, until the version moves.
    expect(settleSaveAttempts("alice", D, [], base, "v2")).toBeNull();
    expect(waitingSends(serverCopy("alice", D))).toEqual(["s2", "s3"]);
    expect(serverCopy("alice", D)).toMatchObject({ payload: base, version: undefined });
    // With no row yet, a send that creates it still can be saved.
    noteSaveAttempt("alice", D, { expected: null, local: second, saving: second }, () => "s4");
    expect(settleSaveAttempts("alice", D, [], null, null)).toBeNull();
    expect(waitingSends(serverCopy("alice", D))).toEqual(["s4"]);
    // A receipt settles a send whatever its version.
    noteSaveAttempt("alice", D, { expected: "v3", local: first, saving: first }, () => "s5");
    expect(settleSaveAttempts("alice", D, ["s4"], second, "v3")).toEqual({ local: second, saving: second, exact: true, behind: false });
    expect(waitingSends(serverCopy("alice", D))).toEqual(["s5"]);
    // A saved copy keeps the ones handed to it.
    const kept = serverCopy("alice", D).attempts;
    expect(rememberSavedDay("alice", D, second, undefined, second, kept).attempts).toEqual(kept);
    expect(rememberSavedDay("alice", D, second, "v4", second).attempts).toBeUndefined();
  });

  it("tells a saved send whose day was read before it was saved: it went over the version reported", () => {
    rememberServerDays("alice", { [D]: base }, { [D]: "v1" });
    // The receipts, read after the day, list it; the day read is still v1.
    noteSaveAttempt("alice", D, { expected: "v1", local: first, saving: first }, () => "s1");
    expect(settleSaveAttempts("alice", D, ["s1"], base, "v1")).toEqual({ local: first, saving: first, exact: false, behind: true });
    // Though it saved the very day read.
    noteSaveAttempt("alice", D, { expected: "v1", local: base, saving: base }, () => "s2");
    expect(settleSaveAttempts("alice", D, ["s2"], base, "v1")).toEqual({ local: base, saving: base, exact: false, behind: true });
    // With no row read, one that made the row.
    noteSaveAttempt("alice", D, { expected: null, local: first, saving: first }, () => "s3");
    expect(settleSaveAttempts("alice", D, ["s3"], null, null)).toMatchObject({ exact: false, behind: true });
    // Read after it was saved, the day is at the version it made, or a later one.
    noteSaveAttempt("alice", D, { expected: "v1", local: first, saving: first }, () => "s4");
    expect(settleSaveAttempts("alice", D, ["s4"], first, "v2")).toMatchObject({ exact: true, behind: false });
  });

  it("keeps the newest 64 of the sends that may still be saved", () => {
    rememberServerDays("alice", { [D]: base }, { [D]: "v1" });
    let made = 0;
    for (let i = 0; i < 70; i++) noteSaveAttempt("alice", D, { expected: "v1", local: first, saving: day({ notes: String(i) }) }, () => "s" + ++made);
    settleSaveAttempts("alice", D, [], base, "v1");
    expect(waitingSends(serverCopy("alice", D))).toEqual(Array.from({ length: MAX_WAITING_SENDS }, (_, i) => "s" + (i + 7)));
  });
  it("carries a day built on a send onto the copy that took it in, until the queue settles it", () => {
    const merged = day({ nutrition: { water: "8", meals: [breakfast], calories: "400" } });
    const copy = rememberSavedDay("alice", D, merged, "v3", first);
    expect(onServerCopy(copy, first)).toBe(merged);
    expect(onServerCopy(copy, second).nutrition).toMatchObject({ water: "16", calories: "400", meals: [breakfast] });
    settleServerDay("alice", D);
    expect(serverCopy("alice", D).sent).toBeUndefined();
    expect(onServerCopy(serverCopy("alice", D), second)).toBe(second);
  });

  it("keeps the copies of waiting edits across a relaunch, unless this page knows newer ones", () => {
    rememberServerDays("alice", { [D]: base }, { [D]: "v1" });
    noteSaveAttempt("alice", D, { expected: "v1", local: first, saving: first }, () => "s1");
    const records = JSON.parse(JSON.stringify(serverDayRecords("alice", [D, "2026-11-11"])));
    expect(records).toEqual({ [D]: { payload: base, version: "v1", attempts: [{ id: "s1", expected: "v1", saving: first }] } });
    forgetOtherAccounts(null);
    expect(restoreServerDays("alice", { ...records, "2026-11-12": { payload: "nope" } })).toBe(false);
    expect(serverCopy("alice", D)).toMatchObject(records[D]);
    expect(serverCopy("alice", "2026-11-12")).toBeNull();
    rememberServerDays("alice", { [D]: second }, { [D]: "v9" });
    restoreServerDays("alice", records);
    expect(serverCopy("alice", D).version).toBe("v9");
    // Another window's stored copy replaces this page's when asked.
    expect(restoreServerDays("alice", records, { replace: true })).toBe(true);
    expect(serverCopy("alice", D)).toMatchObject(records[D]);
    // A record from before sends had one id each isn't taken.
    forgetOtherAccounts(null);
    restoreServerDays("alice", { [D]: { payload: base, version: "v1", attempts: [{ ids: ["s1"], local: first, saving: first }] } });
    expect(serverCopy("alice", D)).toBeNull();
  });
});
