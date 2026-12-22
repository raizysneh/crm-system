"use client";

import { useEffect } from "react";
import { toast } from "sonner";
import { useTimerStore, readAlive, markAlive, HEARTBEAT_MS, SHUTDOWN_GAP_MS } from "@/store/timerStore";

// Stops running timers when the computer was shut down (or asleep, or the
// browser closed): see the "alive" stamp in timerStore. Mounted once, app-wide.
export function useTimerShutdownGuard() {
  useEffect(() => {
    const check = () => {
      const now = Date.now();
      const last = readAlive();
      if (last && now - last > SHUTDOWN_GAP_MS) {
        const backup = useTimerStore.getState().pauseAllAt(last);
        if (backup) {
          const at = new Date(last).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jerusalem" });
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
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pagehide", onHide);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pagehide", onHide);
    };
  }, []);
}
