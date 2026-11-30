import { appApiFetch } from "./appApi";
import { useEffect, useState } from "react";
import { supabase } from "./supabaseClient";

export function useCoachInvitation(owner) {
  const [invited, setInvited] = useState(null);
  useEffect(() => {
    if (!owner) { setInvited(null); return; }
    const controller = new AbortController();
    async function check() {
      const { data } = await supabase.auth.getSession();
      if (controller.signal.aborted || data?.session?.user?.id !== owner) return;
      const response = await appApiFetch("/api/coach", { headers: { authorization: "Bearer " + data.session.access_token },
        cache: "no-store", signal: controller.signal });
      const allowed = response.ok && (await response.json()).invited === true;
      if (!controller.signal.aborted) setInvited(allowed ? owner : null);
    }
    check().catch(() => { if (!controller.signal.aborted) setInvited(null); });
    return () => controller.abort();
  }, [owner]);
  return Boolean(owner && invited === owner);
}
