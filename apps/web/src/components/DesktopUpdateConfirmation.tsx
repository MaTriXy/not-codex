import type { DesktopUpdateState } from "@notcodex/contracts";
import { requestConfirmDialog } from "../confirmDialog";
import { getDesktopUpdateInstallConfirmationMessage } from "./desktopUpdate.logic";
import { Separator } from "./ui/separator";

export function DesktopUpdateReleaseNotes({
  state,
}: {
  state: Pick<DesktopUpdateState, "releaseNotes">;
}) {
  return (
    <>
      {state.releaseNotes.map((releaseNote, index) => (
        <div key={releaseNote.version}>
          {index > 0 && <Separator className="my-3 bg-border/60" />}
          <section>
            <h3 className="text-foreground text-xs leading-4 font-semibold">
              {index === 0 ? "What's changed" : `Changes in ${releaseNote.version}`}
            </h3>
            <ul className="mt-2 space-y-1.5 pl-4 text-xs leading-5 text-popover-foreground/90">
              {releaseNote.items.map((item) => (
                <li className="list-disc break-words" key={item}>
                  {item}
                </li>
              ))}
            </ul>
          </section>
        </div>
      ))}
    </>
  );
}

export async function confirmDesktopUpdate(state: DesktopUpdateState | null | undefined) {
  if (!state) return false;
  const details = state.releaseNotes.length ? (
    <section
      aria-label="Update release notes"
      tabIndex={0}
      className="max-h-[min(24rem,40dvh)] min-h-0 overflow-y-auto overscroll-contain border-t px-6 py-4 text-left"
    >
      <DesktopUpdateReleaseNotes state={state} />
    </section>
  ) : null;
  return (
    (await requestConfirmDialog(getDesktopUpdateInstallConfirmationMessage(state), { details })) ??
    false
  );
}
