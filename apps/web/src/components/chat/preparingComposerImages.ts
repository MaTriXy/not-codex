import { create } from "zustand";

import type { ComposerThreadTarget } from "../../composerDraftStore";

/** An accepted image that is still being read or compressed. Never persisted or sent. */
export interface PreparingComposerImage {
  readonly id: string;
  readonly name: string;
  /** The draft the finished image joins. */
  readonly target: ComposerThreadTarget;
}

const NO_PREPARING_IMAGES: readonly PreparingComposerImage[] = [];

/**
 * Images accepted into a draft but still being compressed, by `composerTargetKey`.
 * Kept outside the composer: the draft can move to another project, or the user can
 * open another thread, while an image is prepared. The composer shows them as tiles,
 * and they hold their attachment slots until the finished image joins the draft.
 */
const usePreparingComposerImageStore = create<{
  readonly byTargetKey: Readonly<Record<string, readonly PreparingComposerImage[]>>;
}>(() => ({ byTargetKey: {} }));

export function usePreparingComposerImages(targetKey: string): readonly PreparingComposerImage[] {
  return usePreparingComposerImageStore(
    (state) => state.byTargetKey[targetKey] ?? NO_PREPARING_IMAGES,
  );
}

export function countPreparingComposerImages(targetKey: string): number {
  return usePreparingComposerImageStore.getState().byTargetKey[targetKey]?.length ?? 0;
}

export function addPreparingComposerImages(
  targetKey: string,
  images: readonly PreparingComposerImage[],
): void {
  usePreparingComposerImageStore.setState(({ byTargetKey }) => ({
    byTargetKey: {
      ...byTargetKey,
      [targetKey]: [...(byTargetKey[targetKey] ?? NO_PREPARING_IMAGES), ...images],
    },
  }));
}

/** Where the image belongs now, which differs from where it was added after a move. */
export function preparingComposerImageTarget(imageId: string): ComposerThreadTarget | null {
  for (const images of Object.values(usePreparingComposerImageStore.getState().byTargetKey)) {
    const image = images.find((candidate) => candidate.id === imageId);
    if (image) return image.target;
  }
  return null;
}

export function removePreparingComposerImage(imageId: string): void {
  usePreparingComposerImageStore.setState((state) => {
    for (const [targetKey, images] of Object.entries(state.byTargetKey)) {
      const remaining = images.filter((image) => image.id !== imageId);
      if (remaining.length === images.length) continue;
      const byTargetKey = { ...state.byTargetKey };
      if (remaining.length > 0) byTargetKey[targetKey] = remaining;
      else delete byTargetKey[targetKey];
      return { byTargetKey };
    }
    return state;
  });
}

/** Lets the images follow their draft, so they finish at its new place. */
export function movePreparingComposerImages(
  fromKey: string,
  toKey: string,
  target: ComposerThreadTarget,
): void {
  usePreparingComposerImageStore.setState((state) => {
    const images = state.byTargetKey[fromKey];
    if (!images || fromKey === toKey) return state;
    const byTargetKey = { ...state.byTargetKey };
    delete byTargetKey[fromKey];
    byTargetKey[toKey] = [
      ...(byTargetKey[toKey] ?? NO_PREPARING_IMAGES),
      ...images.map((image) => ({ ...image, target })),
    ];
    return { byTargetKey };
  });
}
