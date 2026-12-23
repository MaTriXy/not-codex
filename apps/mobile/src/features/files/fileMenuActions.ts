export function buildFileMenuActions({
  relativePath,
  canPreview,
  isBrowserFile,
  isImageFile,
  assetPreviewUri,
  resolvedActiveMode,
  isIOS,
  setMode,
  refresh,
  copyPath,
  openBrowser,
}: {
  readonly relativePath: string | null;
  readonly canPreview: boolean;
  readonly isBrowserFile: boolean;
  readonly isImageFile: boolean;
  readonly assetPreviewUri: string | null;
  readonly resolvedActiveMode: "preview" | "source";
  readonly isIOS: boolean;
  readonly setMode: (mode: "preview" | "source") => void;
  readonly refresh: () => void;
  readonly copyPath: (path: string) => void;
  readonly openBrowser: (uri: string) => void;
}) {
  if (relativePath === null) return [];
  const canToggleMode = canPreview && !isImageFile;
  return [
    canToggleMode
      ? ({
          id: "preview",
          title: "Preview",
          icon: "eye",
          inline: true,
          onPress: () => setMode("preview"),
        } as const)
      : null,
    canToggleMode
      ? ({
          id: "source",
          title: "Source",
          icon: "doc.text",
          inline: true,
          onPress: () => setMode("source"),
        } as const)
      : null,
    {
      id: "copy-path",
      title: "Copy path",
      icon: "doc.on.doc",
      inline: false,
      onPress: () => copyPath(relativePath),
    } as const,
    isBrowserFile && typeof assetPreviewUri === "string"
      ? ({
          id: "open-browser",
          title: isIOS ? "Open in Safari" : "Open in browser",
          icon: "safari",
          inline: false,
          onPress: () => openBrowser(assetPreviewUri),
        } as const)
      : null,
    resolvedActiveMode === "preview" && (isBrowserFile || isImageFile)
      ? ({
          id: "refresh",
          title: "Refresh",
          icon: "arrow.clockwise",
          inline: false,
          onPress: () => refresh(),
        } as const)
      : null,
  ].filter((action) => action !== null);
}
