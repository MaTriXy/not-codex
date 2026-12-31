import { Spinner } from "../ui/spinner";

/** Holds the place of a pasted image, at the size of its final tile, until it is ready. */
export function ComposerPendingImageTile(props: { name: string }) {
  return (
    <div
      role="status"
      aria-label={`Preparing ${props.name}`}
      title={props.name}
      className="flex h-16 w-16 items-center justify-center rounded-lg border border-border/80 bg-background text-muted-foreground/70"
    >
      <Spinner className="size-4 motion-reduce:animate-none" role={undefined} aria-hidden="true" />
    </div>
  );
}
