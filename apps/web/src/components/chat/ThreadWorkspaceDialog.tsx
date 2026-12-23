import { isScratchProjectId } from "@notcodex/shared/path";
import { projectEnvironment } from "~/state/projects";
import {
  workspaceDestinations,
  workspaceMoveInput,
  workspaceRepairInput,
} from "@notcodex/client-runtime/state/threads";
import { useState } from "react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@notcodex/client-runtime/state/runtime";
import { useWorkspaceMove } from "~/state/threadWorkspace";
import {
  supportsScratchProjects,
  supportsProjectRepair,
  useProjects,
  type readThreadShell,
} from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Dialog,
  DialogHeader,
  DialogDescription,
  DialogTitle,
  DialogFooter,
  DialogPopup,
  DialogPanel,
} from "../ui/dialog";
import { Select, SelectItem, SelectTrigger, SelectValue, SelectPopup } from "../ui/select";
import { toastManager } from "../ui/toast";

export function ThreadWorkspaceDialog() {
  const thread = useWorkspaceMove((s) => s.thread);
  return thread ? <WorkspaceForm thread={thread} /> : null;
}

function WorkspaceForm({ thread }: { thread: NonNullable<ReturnType<typeof readThreadShell>> }) {
  const supportsScratch = supportsScratchProjects(thread.environmentId);
  const projects = workspaceDestinations(useProjects(), thread.environmentId, supportsScratch);
  const [projectId, setProjectId] = useState<typeof thread.projectId | "">(thread.projectId);
  const [folder, setFolder] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const source = projects.find((p) => p.id === thread.projectId);
  const target = projects.find((p) => p.id === projectId);
  const scratch = target?.id === "" || isScratchProjectId(target?.id);
  const cwd = thread.worktreePath ?? source?.workspaceRoot;
  const supportsRepair = supportsProjectRepair(thread.environmentId);
  const [originalRoot] = useState(target?.workspaceRoot);
  const [repairing, setRepairing] = useState(
    () => useWorkspaceMove.getState().repair && supportsRepair && thread.worktreePath === null,
  );
  const showRepair =
    supportsRepair && thread.worktreePath === null && projectId === thread.projectId;
  const input = repairing
    ? showRepair
      ? workspaceRepairInput(thread, target, originalRoot, folder)
      : null
    : workspaceMoveInput(thread, target, folder);
  const repair = useAtomCommand(projectEnvironment.repairWorkspace, { reportFailure: false });
  const move = useAtomCommand(threadEnvironment.moveWorkspace, { reportFailure: false });
  const close = () => useWorkspaceMove.setState({ thread: null });
  const submit = async () => {
    if (!target || saving || !input) return;
    setSaving(true);
    setError(null);
    const environmentId = thread.environmentId;
    const result =
      "workspaceRoot" in input
        ? await repair({ environmentId, input })
        : await move({ environmentId, input });
    setSaving(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const reason = squashAtomCommandFailure(result);
        setError(
          reason instanceof Error
            ? reason.message
            : "Could not change the working folder. Check the folder and try again.",
        );
      }
      return;
    }
    close();
    toastManager.add({
      type: "success",
      title: repairing ? "Project folder repaired" : "Thread moved",
      description:
        "workspaceRoot" in input
          ? input.workspaceRoot
          : scratch
            ? "The thread has a new folder."
            : (input.worktreePath ?? target.workspaceRoot),
    });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <DialogPopup className="max-w-lg">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>Move thread</DialogTitle>
            <DialogDescription>
              The conversation stays in this thread. The next message starts a new provider session
              in the selected folder with recent conversation context. Files and existing terminals
              stay where they are.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-4">
            <div className="min-w-0 text-sm">
              <p className="truncate font-medium">{thread.title}</p>
              <p className="break-all text-muted-foreground">{cwd}</p>
            </div>
            <div className="grid gap-1.5">
              <span className="text-sm font-medium">Destination project</span>
              <Select<string>
                value={projectId}
                disabled={saving}
                items={projects.map((p) => ({ value: p.id, label: p.title }))}
                onValueChange={(value) => {
                  const project = projects.find((p) => p.id === value);
                  if (project) {
                    setProjectId(project.id);
                    setRepairing(false);
                    setFolder("");
                    setError(null);
                  }
                }}
              >
                <SelectTrigger className="w-full" aria-label="Destination project">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      <span className="grid min-w-0">
                        <span className="truncate">{p.title}</span>
                        <span className="truncate text-xs text-muted-foreground">
                          {p.workspaceRoot}
                        </span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            {showRepair && (
              <label className="flex items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  disabled={saving}
                  checked={repairing}
                  onChange={(event) => {
                    setRepairing(event.target.checked);
                    setError(null);
                  }}
                />
                Repair missing project folder
              </label>
            )}
            {repairing && (
              <p className="text-sm text-muted-foreground">
                All threads that use this project folder will start new sessions. They keep their
                history and lose their branch and pull request links. Separate worktrees, files and
                terminals stay unchanged.
              </p>
            )}
            {scratch ? (
              <p className="text-sm text-muted-foreground">
                This thread will start in a new, empty folder. Its conversation stays here.
              </p>
            ) : (
              <label className="grid gap-1.5 text-sm font-medium">
                Working folder
                <Input
                  disabled={saving}
                  value={folder}
                  placeholder={target?.workspaceRoot}
                  onChange={(event) => {
                    setFolder(event.target.value);
                    setError(null);
                  }}
                />
                <span className="text-xs font-normal text-muted-foreground">
                  {repairing
                    ? "Enter the absolute path of the replacement folder."
                    : "Leave blank for the project root or enter an absolute path on this environment."}
                </span>
              </label>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !input}>
              {repairing
                ? saving
                  ? "Repairing…"
                  : "Repair project"
                : saving
                  ? "Moving…"
                  : "Move thread"}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
