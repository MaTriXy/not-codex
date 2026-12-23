import { isScratchProjectId } from "@notcodex/shared/path";
import { projectEnvironment } from "../../state/projects";
import { useAtomValue } from "@effect/atom-react";
import { createContext, use, useCallback, useState, type PropsWithChildren } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  Switch,
  TextInput,
  View,
} from "react-native";
import type { EnvironmentThreadShell } from "@notcodex/client-runtime/state/shell";
import {
  workspaceDestinations,
  workspaceMoveInput,
  workspaceRepairInput,
} from "@notcodex/client-runtime/state/threads";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@notcodex/client-runtime/state/runtime";
import { AppText as Text } from "../../components/AppText";
import { useProjects } from "../../state/entities";
import { environmentServerConfigsAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

const MoveContext = createContext<
  ((thread: EnvironmentThreadShell, repair?: boolean) => void) | null
>(null);

export function useWorkspaceMove(thread: EnvironmentThreadShell) {
  const open = use(MoveContext);
  const supported = useAtomValue(
    environmentServerConfigsAtom,
    (configs) =>
      configs.get(thread.environmentId)?.environment.capabilities.threadWorkspaceMove === true,
  );
  return supported && thread.archivedAt === null ? open : null;
}

export function ThreadWorkspaceProvider({ children }: PropsWithChildren) {
  const [target, setTarget] = useState<{ thread: EnvironmentThreadShell; repair: boolean } | null>(
    null,
  );
  const open = useCallback(
    (thread: EnvironmentThreadShell, repair = false) => setTarget({ thread, repair }),
    [],
  );
  return (
    <MoveContext value={open}>
      {children}
      {target ? (
        <ThreadWorkspaceSheet
          thread={target.thread}
          repairProject={target.repair}
          close={() => setTarget(null)}
        />
      ) : null}
    </MoveContext>
  );
}

function ThreadWorkspaceSheet({
  thread,
  repairProject,
  close,
}: {
  thread: EnvironmentThreadShell;
  repairProject: boolean;
  close: () => void;
}) {
  const supportsScratch = useAtomValue(
    environmentServerConfigsAtom,
    (configs) =>
      configs.get(thread.environmentId)?.environment.capabilities.scratchProjects === true,
  );
  const projects = workspaceDestinations(useProjects(), thread.environmentId, supportsScratch);
  const [projectId, setProjectId] = useState<typeof thread.projectId | "">(thread.projectId);
  const [folder, setFolder] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const target = projects.find((p) => p.id === projectId);
  const supportsRepair = useAtomValue(
    environmentServerConfigsAtom,
    (configs) =>
      configs.get(thread.environmentId)?.environment.capabilities.projectWorkspaceRepair === true,
  );
  const [originalRoot] = useState(target?.workspaceRoot);
  const [repairing, setRepairing] = useState(
    repairProject && supportsRepair && thread.worktreePath === null,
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
  const submit = async () => {
    if (!input || saving) return;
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
  };
  return (
    <Modal
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (!saving) close();
      }}
    >
      <KeyboardAvoidingView
        behavior="padding"
        className="flex-1 justify-center bg-backdrop px-6 py-12"
      >
        <View className="max-h-full rounded-3xl bg-card p-5">
          <Text className="text-lg font-notcodex-medium">Move thread</Text>
          <Text numberOfLines={1} className="mt-1 text-foreground-secondary">
            {thread.title}
          </Text>
          <ScrollView keyboardShouldPersistTaps="handled">
            <Text className="mt-3 text-sm text-foreground-secondary">
              The next message starts a new session with recent conversation context. Files and
              terminals stay in the original folder.
            </Text>
            <Text className="mt-4 mb-2 font-notcodex-medium">Destination project</Text>
            {projects.map((project) => (
              <Pressable
                key={project.id}
                accessibilityRole="radio"
                accessibilityState={{ checked: project.id === projectId }}
                disabled={saving}
                onPress={() => {
                  setProjectId(project.id);
                  setRepairing(false);
                  setFolder("");
                  setError(null);
                }}
                className="min-h-12 py-2"
              >
                <Text>
                  {project.id === projectId ? "✓  " : ""}
                  {project.title}
                </Text>
                <Text
                  numberOfLines={1}
                  ellipsizeMode="middle"
                  className="text-xs text-foreground-secondary"
                >
                  {project.workspaceRoot}
                </Text>
              </Pressable>
            ))}
            {showRepair && (
              <View className="mt-3 flex-row items-center justify-between gap-2">
                <Text className="flex-1">Repair missing project folder</Text>
                <Switch
                  accessibilityLabel="Repair missing project folder"
                  disabled={saving}
                  value={repairing}
                  onValueChange={(value) => {
                    setRepairing(value);
                    setError(null);
                  }}
                />
              </View>
            )}
            {repairing && (
              <Text className="mt-2 text-sm text-foreground-secondary">
                All threads that use this project folder will start new sessions. They keep their
                history and lose their branch and pull request links. Separate worktrees, files and
                terminals stay unchanged.
              </Text>
            )}
            {target?.id === "" || isScratchProjectId(target?.id) ? (
              <Text className="mt-3 text-sm text-foreground-secondary">
                This thread will start in a new, empty folder. Its conversation stays here.
              </Text>
            ) : (
              <>
                <Text className="mt-3 mb-2 font-notcodex-medium">Working folder</Text>
                <TextInput
                  accessibilityLabel="Working folder"
                  placeholder={target?.workspaceRoot}
                  value={folder}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!saving}
                  onChangeText={(text) => {
                    setFolder(text);
                    setError(null);
                  }}
                  className="h-11 rounded-xl bg-subtle px-3 text-foreground"
                  placeholderTextColorClassName="accent-placeholder"
                />
                <Text className="mt-1 text-xs text-foreground-secondary">
                  {repairing
                    ? "Enter the absolute path of the replacement folder."
                    : "Leave blank for the project root or enter an absolute path on this environment."}
                </Text>
              </>
            )}
            {error ? (
              <Text accessibilityRole="alert" className="mt-2 text-danger-foreground">
                {error}
              </Text>
            ) : null}
          </ScrollView>
          <View className="mt-3 flex-row justify-end gap-3">
            <Pressable
              accessibilityRole="button"
              disabled={saving}
              onPress={close}
              className="min-h-11 justify-center px-2"
            >
              <Text>Cancel</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={saving || !input}
              onPress={submit}
              className="min-h-11 justify-center px-2"
            >
              <Text
                className={saving || !input ? "text-foreground-secondary" : "font-notcodex-medium"}
              >
                {repairing
                  ? saving
                    ? "Repairing…"
                    : "Repair project"
                  : saving
                    ? "Moving…"
                    : "Move thread"}
              </Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
