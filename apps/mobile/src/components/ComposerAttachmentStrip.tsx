import type { EnvironmentId } from "@notcodex/contracts";
import {
  useComposerAttachmentUploadState,
  retryComposerAttachmentUpload,
} from "../state/composer-attachment-uploads";
import { AppText as Text } from "./AppText";
import { SymbolView } from "../components/AppSymbol";
import { Image, Pressable, ScrollView, View } from "react-native";
import { useThemeColor } from "../lib/useThemeColor";

import type { DraftComposerAttachment } from "../lib/composerImages";

function UploadBadge({
  environmentId,
  attachment,
}: {
  environmentId: EnvironmentId;
  attachment: DraftComposerAttachment;
}) {
  const upload = useComposerAttachmentUploadState(environmentId, attachment.id);
  if (!upload || upload.status === "ready") return null;
  const failed = upload.status === "failed";
  const label = failed ? "Retry" : Math.floor(upload.progress * 100) + "%";
  return (
    <Pressable
      accessibilityRole={failed ? "button" : "text"}
      accessibilityLabel={
        failed
          ? "Retry uploading " + attachment.name
          : "Uploading " + attachment.name + ", " + label
      }
      accessibilityHint={failed ? upload.reason : undefined}
      disabled={!failed}
      hitSlop={5}
      onPress={() => retryComposerAttachmentUpload(environmentId, attachment.id)}
      className="absolute bottom-0.5 left-0.5 rounded-full bg-black/70 px-1.5 py-0.5"
    >
      <Text className="text-xs font-medium text-white">{label}</Text>
    </Pressable>
  );
}

export interface ComposerAttachmentStripProps {
  readonly environmentId?: EnvironmentId | undefined;
  /** Attachment images to display. */
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  /** Called when the user taps the remove button on an image. */
  readonly onRemove: (imageId: string) => void;
  /** Called when the user taps on an image thumbnail to preview it. */
  readonly onPressImage?: (previewUri: string) => void;
  /** Image thumbnail size in points.  Defaults to 72. */
  readonly imageSize?: number;
  /** Border radius of each image thumbnail.  Defaults to 16. */
  readonly imageBorderRadius?: number;
  /** Whether the remove button should sit in its own gutter instead of overlapping the image. */
  readonly removeButtonPlacement?: "overlay" | "gutter";
}

/**
 * A horizontally-scrollable strip of image attachment thumbnails with remove
 * buttons.  Used by both the thread composer and the new-task draft screen.
 */
export function ComposerAttachmentStrip(props: ComposerAttachmentStripProps) {
  const subtleBg = useThemeColor("--color-subtle");
  const size = props.imageSize ?? 72;
  const radius = props.imageBorderRadius ?? 16;
  const removeButtonPlacement = props.removeButtonPlacement ?? "overlay";
  const removeButtonGutter = removeButtonPlacement === "gutter" ? 10 : 0;

  if (props.attachments.length === 0) {
    return null;
  }

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always"
      className="grow-0"
    >
      <View className="flex-row gap-2.5">
        {props.attachments.map((image) => {
          const previewUri = image.type === "image" ? (image.previewUri ?? image.dataUrl) : null;
          return (
            <View
              key={image.id}
              className="relative"
              style={{
                paddingTop: removeButtonGutter,
                paddingRight: removeButtonGutter,
              }}
            >
              {previewUri === null ? (
                <View
                  className="items-center justify-center gap-1 px-1"
                  style={{
                    width: size,
                    height: size,
                    borderRadius: radius,
                    backgroundColor: subtleBg,
                  }}
                >
                  <SymbolView name="doc.text" size={20} type="monochrome" />
                  <Text
                    className="text-foreground text-2xs"
                    numberOfLines={2}
                    ellipsizeMode="middle"
                  >
                    {image.name}
                  </Text>
                </View>
              ) : (
                <Pressable
                  onPress={props.onPressImage ? () => props.onPressImage!(previewUri) : undefined}
                >
                  <Image
                    source={{ uri: previewUri }}
                    style={{
                      width: size,
                      height: size,
                      borderRadius: radius,
                      backgroundColor: subtleBg,
                    }}
                    resizeMode="cover"
                  />
                </Pressable>
              )}
              {props.environmentId ? (
                <UploadBadge environmentId={props.environmentId} attachment={image} />
              ) : null}
              <Pressable
                accessibilityLabel={`Remove ${image.name}`}
                className="absolute h-[22px] w-[22px] items-center justify-center rounded-[11px] bg-black/55"
                style={{
                  top: removeButtonPlacement === "gutter" ? 0 : 4,
                  right: removeButtonPlacement === "gutter" ? 0 : 4,
                }}
                hitSlop={6}
                onPress={() => props.onRemove(image.id)}
              >
                <SymbolView
                  name="xmark"
                  size={9}
                  tintColor="#ffffff"
                  type="monochrome"
                  weight="bold"
                />
              </Pressable>
            </View>
          );
        })}
      </View>
    </ScrollView>
  );
}
