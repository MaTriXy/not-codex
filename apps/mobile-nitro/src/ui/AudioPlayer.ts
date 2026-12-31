import { AudioPlayer, type AudioPlayerStatus } from "app-notcodexuikit";

export type { AudioPlayerStatus };

export function createAudioPlayer(): AudioPlayer {
  return new AudioPlayer();
}
