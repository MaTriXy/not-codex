import {
  DndContext,
  PointerSensor,
  getClientRect,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useCallback, useMemo, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import {
  familyDropKey,
  nestThreadTree,
  type ThreadTreeNode,
  type ThreadTreeRow,
} from "./threadTree.logic";

/**
 * Go on the row itself, so a press on a child never drags its parent. There is no
 * separate handle: the sensor's distance keeps plain clicks working. dnd-kit's
 * aria attributes are left out since there is no keyboard sensor.
 */
export type ThreadDragListeners = ReturnType<typeof useSortable>["listeners"];

type RenderRow<T> = (
  row: ThreadTreeRow<T>,
  dragListeners: ThreadDragListeners | undefined,
) => ReactNode;

const DRAG_MODIFIERS = [restrictToVerticalAxis, restrictToFirstScrollableAncestor];

// The visible list bounds the dragged card and not its whole family, which may
// not fit in it and would then be pushed away from the pointer.
const MEASURING = {
  draggable: {
    measure: (family: HTMLElement) => {
      const rect = getClientRect(family, { ignoreTransform: true });
      const card = family.querySelector<HTMLElement>("[data-thread-item]");
      const height = card?.offsetHeight ?? rect.height;
      return { ...rect, height, bottom: rect.top + height };
    },
  },
};

/** Only siblings are drop targets, because a drop only reorders siblings. */
const detectSibling: CollisionDetection = ({ active, collisionRect, droppableRects }) => {
  const activeKey = String(active.id);
  const siblingKeys: readonly (string | number)[] = active.data.current?.sortable?.items ?? [
    activeKey,
  ];
  const siblings = siblingKeys.flatMap((key) => {
    const rect = droppableRects.get(key);
    return rect ? [{ key: String(key), top: rect.top, height: rect.height }] : [];
  });
  return [{ id: familyDropKey({ activeKey, siblings, dragTop: collisionRect.top }) }];
};

/**
 * The pinned rows, with drag to reorder. Each family is one element, so the
 * children travel with their parent and take their room in the list along.
 */
export function PinnedThreadTree<T>(props: {
  rows: readonly ThreadTreeRow<T>[];
  /** Rows whose server can store an order. */
  reorderableKeys: ReadonlySet<string>;
  renderRow: RenderRow<T>;
  onDrop: (activeKey: string, overKey: string) => void;
  onDraggingChange: (dragging: boolean) => void;
}) {
  const { onDrop, onDraggingChange, reorderableKeys, renderRow, rows } = props;
  const families = useMemo(() => nestThreadTree(rows), [rows]);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const handleDragStart = useCallback(() => onDraggingChange(true), [onDraggingChange]);
  const handleDragCancel = useCallback(() => onDraggingChange(false), [onDraggingChange]);
  const handleDragEnd = useCallback(
    ({ active, over }: DragEndEvent) => {
      onDraggingChange(false);
      if (over !== null && over.id !== active.id) onDrop(String(active.id), String(over.id));
    },
    [onDraggingChange, onDrop],
  );
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={detectSibling}
      measuring={MEASURING}
      modifiers={DRAG_MODIFIERS}
      onDragStart={handleDragStart}
      onDragCancel={handleDragCancel}
      onDragEnd={handleDragEnd}
    >
      <Siblings families={families} reorderableKeys={reorderableKeys} renderRow={renderRow} />
    </DndContext>
  );
}

function Siblings<T>(props: {
  families: readonly ThreadTreeNode<ThreadTreeRow<T>>[];
  reorderableKeys: ReadonlySet<string>;
  renderRow: RenderRow<T>;
}) {
  const { families, reorderableKeys, renderRow } = props;
  const items = useMemo(
    () => families.map(({ row }) => row.key).filter((key) => reorderableKeys.has(key)),
    [families, reorderableKeys],
  );
  return (
    <SortableContext items={items} strategy={verticalListSortingStrategy}>
      {families.map((family) => (
        <Family
          key={family.row.key}
          family={family}
          reorderableKeys={reorderableKeys}
          renderRow={renderRow}
        />
      ))}
    </SortableContext>
  );
}

function Family<T>(props: {
  family: ThreadTreeNode<ThreadTreeRow<T>>;
  reorderableKeys: ReadonlySet<string>;
  renderRow: RenderRow<T>;
}) {
  const { family, reorderableKeys, renderRow } = props;
  const reorderable = reorderableKeys.has(family.row.key);
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: family.row.key,
    disabled: !reorderable,
  });
  return (
    // Only for layout: assistive tech keeps one flat list, with levels on the rows.
    <li
      ref={setNodeRef}
      role="none"
      data-dragging-family={isDragging || undefined}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("list-none", isDragging && "relative z-20 opacity-80")}
    >
      <ul role="none" className="flex flex-col gap-px">
        {renderRow(family.row, reorderable ? listeners : undefined)}
        {family.children.length > 0 ? (
          <Siblings
            families={family.children}
            reorderableKeys={reorderableKeys}
            renderRow={renderRow}
          />
        ) : null}
      </ul>
    </li>
  );
}
