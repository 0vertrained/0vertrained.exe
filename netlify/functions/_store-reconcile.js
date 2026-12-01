import { OwnedElsewhere, currentAppleStatus } from "./_store-subscription.js";

// Records Apple's present state for one purchase chain and resolves true while
// `owner` still holds it. When Apple's newest transaction names another
// athlete, the chain passes to them if their account is admitted here.
// apply_store_status lets only a newer purchase take a chain over
// (migration_v40), so a replayed older transaction can't move it back.
export async function reconcile(store, db, owner, original) {
  try {
    await db.apply(await currentAppleStatus(store, owner, original));
    return true;
  } catch (error) {
    if (!(error instanceof OwnedElsewhere)) throw error;
    if (error.state && await db.admitted(error.state.p_owner)) await db.apply(error.state);
    return false;
  }
}
