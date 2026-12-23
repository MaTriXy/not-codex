import { useState } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import type { ScopedThreadRef, ThreadId, TurnId } from "@notcodex/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@notcodex/client-runtime/state/runtime";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";
import { Button } from "../ui/button";

export function MergeBackButton({
  source,
  parentId,
  turnId,
}: {
  readonly source: ScopedThreadRef;
  readonly parentId: ThreadId;
  readonly turnId: TurnId | null;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const mergeBack = useAtomCommand(threadEnvironment.mergeBack, { reportFailure: false });
  const [pending, setPending] = useState(false);
  const submit = async () => {
    if (!turnId || pending) return;
    const path = router.latestLocation.pathname;
    setPending(true);
    try {
      const result = await mergeBack({
        environmentId: source.environmentId,
        input: {
          threadId: parentId,
          sourceThreadId: source.threadId,
          sourceTurnId: turnId,
        },
      });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return;
        throw squashAtomCommandFailure(result);
      }
      toastManager.add({
        type: "info",
        title: "Fork context ready",
        description: "Send a message in the parent thread to include the selected context.",
      });
      if (router.latestLocation.pathname === path)
        await navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: source.environmentId, threadId: parentId },
        });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Could not merge back",
        description: error instanceof Error ? error.message : "Check the connection and try again.",
      });
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={!turnId || pending}
        onClick={() => void submit()}
      >
        {pending ? "Preparing…" : "Merge back"}
      </Button>
      <span>
        {turnId
          ? "Include recent fork messages with the next parent message. Files stay unchanged."
          : "Complete a reply in this fork to merge back."}
      </span>
    </div>
  );
}
