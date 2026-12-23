import type { DesktopPreviewTabState } from "@notcodex/contracts";

const WEBVIEW_CRASH_RECOVERY_WINDOW_MS = 30_000;
const WEBVIEW_CRASH_RECOVERY_MAX_ATTEMPTS = 3;
const WEBVIEW_CRASH_RECOVERY_BASE_DELAY_MS = 250;

interface WebviewCrashRecoveryState {
  readonly attempts: number;
  readonly windowStartedAt: number | null;
}

interface WebviewCrashRecoveryPlan {
  readonly delayMs: number;
  readonly state: WebviewCrashRecoveryState;
}

const INITIAL_WEBVIEW_CRASH_RECOVERY_STATE: WebviewCrashRecoveryState = {
  attempts: 0,
  windowStartedAt: null,
};

function planWebviewCrashRecovery(
  state: WebviewCrashRecoveryState,
  now: number,
): WebviewCrashRecoveryPlan | null {
  const startsNewWindow =
    state.windowStartedAt === null ||
    now - state.windowStartedAt >= WEBVIEW_CRASH_RECOVERY_WINDOW_MS;
  const attempts = startsNewWindow ? 0 : state.attempts;
  if (attempts >= WEBVIEW_CRASH_RECOVERY_MAX_ATTEMPTS) return null;

  const nextAttempts = attempts + 1;
  return {
    delayMs: WEBVIEW_CRASH_RECOVERY_BASE_DELAY_MS * 2 ** attempts,
    state: {
      attempts: nextAttempts,
      windowStartedAt: startsNewWindow ? now : state.windowStartedAt,
    },
  };
}

// The tab survives element replacement. Keep the retry budget across guests and config refreshes.
export function createGuestRecovery(remount: (url: string) => void) {
  let budget = INITIAL_WEBVIEW_CRASH_RECOVERY_STATE;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let guestId: number | null = null;
  let registered = false;
  let lost = false;
  let url = "about:blank";

  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const replace = () => {
    cancel();
    guestId = null;
    registered = false;
    lost = false;
    remount(url);
  };
  const retry = () => {
    if (!lost) return false;
    budget = INITIAL_WEBVIEW_CRASH_RECOVERY_STATE;
    replace();
    return true;
  };
  const recover = () => {
    if (lost) return;
    lost = true;
    const plan = planWebviewCrashRecovery(budget, Date.now());
    if (!plan) return;
    budget = plan.state;
    timer = setTimeout(replace, plan.delayMs);
  };
  return {
    cancel,
    retry,
    recover,
    attaching(id: number, src: string) {
      if (guestId === id) return;
      guestId = id;
      url = src;
    },
    destroyed(src: string) {
      // An unregistered guest has no corresponding desktop event.
      if (registered || lost) return;
      url = src;
      recover();
    },
    observe(state: DesktopPreviewTabState) {
      if (state.webContentsId !== null) {
        if (state.webContentsId !== guestId) return;
        registered = true;
        if (!lost && state.navStatus.kind !== "Idle") url = state.navStatus.url;
        return;
      }
      if (registered) {
        registered = false;
        if (state.navStatus.kind !== "Idle") url = state.navStatus.url;
        recover();
      }
      // Use the validated address from the desktop, even if automatic recovery has stopped.
      if (lost && state.navStatus.kind === "Loading") {
        url = state.navStatus.url;
        retry();
      }
    },
  };
}
