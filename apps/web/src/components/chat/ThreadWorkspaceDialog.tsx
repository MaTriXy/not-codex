import { workspaceMoveInput } from "@notcodex/client-runtime/state/threads";
import { useState } from "react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@notcodex/client-runtime/state/runtime";
import { useWorkspaceMove } from "~/state/threadWorkspace";
import { useProjects, type readThreadShell } from "~/state/entities";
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
  const projects = useProjects().filter((row) => row.environmentId === thread.environmentId);
  const [projectId, setProjectId] = useState(thread.projectId);
  const [folder, setFolder] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const source = projects.find((p) => p.id === thread.projectId);
  const target = projects.find((p) => p.id === projectId);
  const cwd = thread.worktreePath ?? source?.workspaceRoot;
  const input = workspaceMoveInput(thread, target, folder);
  const move = useAtomCommand(threadEnvironment.moveWorkspace, { reportFailure: false });
  const close = () => useWorkspaceMove.setState({ thread: null });
  const submit = async () => {
    if (!target || saving || !input) return;
    setSaving(true);
    setError(null);
    const result = await move({
      environmentId: thread.environmentId,
      input,
    });
    setSaving(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const reason = squashAtomCommandFailure(result);
        setError(
          reason instanceof Error
            ? reason.message
            : "Could not move this thread. Check the folder and try again.",
        );
      }
      return;
    }
    close();
    toastManager.add({
      type: "success",
      title: "Thread moved",
      description: input.worktreePath ?? target.workspaceRoot,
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
              <Select
                value={projectId}
                disabled={saving}
                items={projects.map((p) => ({ value: p.id, label: p.title }))}
                onValueChange={(value) => {
                  const project = projects.find((p) => p.id === value);
                  if (project) {
                    setProjectId(project.id);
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
                Leave blank for the project root or enter an absolute path on this environment.
              </span>
            </label>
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
              {saving ? "Moving…" : "Move thread"}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
