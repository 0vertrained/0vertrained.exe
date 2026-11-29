import { describe, expect, it } from "vitest";
import { EXERCISES } from "../programExerciseLibrary";
import { TRACKING_MODES } from "../workoutLogging";
import { freeLiftMovement, freeLiftMovements, freeLiftWorkouts, searchFreeLiftMovements } from "../watch/freeLiftCatalog";

describe("offline free-lifting catalog", () => {
  it("gives every movement a unique persistent ID and preserves planned exercise names", () => {
    const names = new Set(freeLiftMovements.map(movement => movement.name));
    expect(names.size).toBe(freeLiftMovements.length);
    expect(EXERCISES.filter(exercise => !names.has(exercise.name))).toEqual([]);
    for (const movement of freeLiftMovements) {
      expect(movement.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(freeLiftMovement(movement.id)).toBe(movement);
      expect(movement.group && movement.equipment).toBeTruthy();
      expect(Object.values(TRACKING_MODES)).toContain(movement.trackingMode);
    }
    expect(freeLiftMovement("missing-id")).toBeNull();
  });

  it("keeps holds, carries and fixed-wrist movements available for manual logging", () => {
    for (const movement of freeLiftMovements.filter(move => ["timed_hold", "carry"].includes(move.trackingMode))) {
      expect(movement.motionFamily).toBeUndefined();
    }
    for (const id of ["leg-press", "pull-up", "assisted-pull-up", "push-up", "pallof-press"]) {
      expect(freeLiftMovement(id).motionFamily).toBeUndefined();
    }
    expect(freeLiftMovement("assisted-pull-up").trackingMode).toBe("assisted_reps");
    expect(freeLiftMovement("weighted-pull-up").trackingMode).toBe("loaded_reps");
    expect(freeLiftMovement("single-arm-cable-row")).toMatchObject({ motionFamily: "row", perSide: true });
    expect(new Set(freeLiftMovements.map(move => move.motionFamily).filter(Boolean))).toEqual(
      new Set(["press", "pull", "row", "squat", "hinge", "raise", "curl", "triceps"]));
  });

  it.each([
    [" RDL ", "romanian-deadlift"], ["DB floor", "db-floor-press"], ["Floor Dumbbell", "db-floor-press"], ["dumbbells curls", "dumbbell-curl"],
    ["cable chest", "cable-fly"], ["FaRmEr’S WaLk", "farmer-carry"], ["unilateral kettlebell", "suitcase-carry"],
  ])("finds %s by alias, equipment or movement group", (query, id) => {
    expect(searchFreeLiftMovements(query)).toContain(freeLiftMovement(id));
  });

  it("leaves zero-result and empty searches distinct", () => {
    expect(searchFreeLiftMovements(" orthogonal ")).toEqual([]);
    expect(searchFreeLiftMovements("  ")).toEqual(freeLiftMovements);
  });

  it("resolves every workout step in order with explicit sets and units", () => {
    expect(new Set(freeLiftWorkouts.map(w => w.id)).size).toBe(freeLiftWorkouts.length);
    for (const workout of freeLiftWorkouts) {
      expect(workout.name && workout.description).toBeTruthy();
      expect(workout.steps.length).toBeGreaterThan(1);
      expect(workout.movementIDs).toEqual(workout.steps.map(step => step.movementID));
      expect(new Set(workout.movementIDs).size).toBe(workout.steps.length);
      for (const step of workout.steps) {
        const movement = freeLiftMovement(step.movementID);
        expect(movement, step.movementID).toBeTruthy();
        expect(Number.isInteger(step.sets) && step.sets > 0).toBe(true);
        const units = { carry: /\d+ m\b/, timed_hold: /\d+ seconds/ };
        expect(step.target).toMatch(units[movement.trackingMode] || /\d+ reps?/);
        if (movement.perSide) expect(step.target).toContain("per side");
      }
    }
  });
});
