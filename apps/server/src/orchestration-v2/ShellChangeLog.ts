import type { OrchestrationEvent } from "@notcodex/contracts";

// Retain only routing data, never prompts, tool output, or attachment bodies.
export type ShellChange = Pick<
  OrchestrationEvent,
  "sequence" | "aggregateKind" | "aggregateId" | "type"
>;
export const shellChange = ({
  sequence,
  aggregateKind,
  aggregateId,
  type,
}: ShellChange): ShellChange => ({ sequence, aggregateKind, aggregateId, type });

// Each entry represents a refetch of the current row. A missing sequence or
// an eviction makes earlier cursors ineligible even if a later key overlaps.
export function makeShellChangeLog(maxChanges = 50) {
  const changes = new Map<string, ShellChange>();
  let head: number | undefined;
  let coveredAfter = Number.POSITIVE_INFINITY;
  return {
    record(events: ReadonlyArray<ShellChange>) {
      for (const event of events) {
        if (head === undefined) coveredAfter = event.sequence - 1;
        else if (event.sequence !== head + 1) {
          coveredAfter = Math.max(coveredAfter, event.sequence - 1, head);
          if (event.sequence <= head) continue;
        }
        head = event.sequence;
        const key = event.aggregateKind + ":" + event.aggregateId;
        changes.delete(key);
        changes.set(key, shellChange(event));
        if (changes.size > maxChanges) {
          const [id, evicted] = changes.entries().next().value!;
          changes.delete(id);
          coveredAfter = Math.max(coveredAfter, evicted.sequence);
        }
      }
    },
    // The caller attached its live tail before capturing throughSequence.
    // Never let a newer entry hide a previous change inside that range.
    changesAfter(afterSequence: number, throughSequence: number) {
      if (
        head !== throughSequence ||
        afterSequence < coveredAfter ||
        afterSequence > throughSequence
      )
        return undefined;
      return Array.from(changes.values()).filter((item) => item.sequence > afterSequence);
    },
  };
}
