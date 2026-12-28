"use client";

import { useEffect } from "react";
import { toast } from "sonner";
import { useTimerStore, readAlive, markAlive, HEARTBEAT_MS, readFrozen, markFrozen, clearFrozen, shouldStopForGap } from "@/store/timerStore";

// Stops running timers when the computer was shut down (or asleep, or the
// browser closed): see the "alive" stamp in timerStore. A tab the browser put
// to sleep while the computer stayed on does not count. Mounted once, app-wide.
export function useTimerShutdownGuard() {
  useEffect(() => {
    const check = () => {
      const now = Date.now();
      const last = readAlive();
      const frozen = readFrozen();
      if (frozen && last && now - last > HEARTBEAT_MS * 2) clearFrozen(); // used up by this gap
      if (shouldStopForGap(now, last, frozen)) {
        const backup = useTimerStore.getState().pauseAllAt(last!);
        if (backup) {
          const at = new Date(last!).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jerusalem" });
          toast(`הטיימר נעצר בשעה ${at}`, {
            description: "המחשב או הדפדפן היו כבויים. אפשר להמשיך או לשמור את הזמן.",
            duration: Infinity,
            action: {
              label: "לא כיביתי, החזר את הזמן",
              onClick: () => useTimerStore.getState().restoreTimers(backup),
            },
          });
        }
      }
      markAlive(now);
    };

    check();
    const interval = setInterval(check, HEARTBEAT_MS);
    const onVisible = () => { if (document.visibilityState === "visible") check(); };
    const onHide = () => markAlive();
    // The browser is about to put this tab to sleep (the computer stays on).
    const onFreeze = () => { const t = Date.now(); markAlive(t); markFrozen(t); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pagehide", onHide);
    document.addEventListener("freeze", onFreeze);
    return () => {
      document.removeEventListener("freeze", onFreeze);
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pagehide", onHide);
    };
  }, []);
}
