import { afterEach, expect, it, vi } from "vite-plus/test";
import { createRecordingCompositor } from "./recordingCompositor";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup() {
  vi.useFakeTimers();
  const track = { stop: vi.fn() };
  const context = { drawImage: vi.fn(), fillRect: vi.fn() };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => context,
    captureStream: vi.fn(() => ({ getTracks: () => [track] })),
  };
  const video = {
    videoWidth: 320,
    videoHeight: 180,
    readyState: 2,
    play: vi.fn(async () => {}),
    pause: vi.fn(),
    requestVideoFrameCallback: vi.fn((_cb: () => void) => 1),
    cancelVideoFrameCallback: vi.fn(),
  };
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("document", {
    createElement: (name: string) => (name === "video" ? video : canvas),
  });
  return { video, canvas, track, context };
}

it("letterboxes portrait frames, keeps painting idle content and stops once", async () => {
  const { video, canvas, track, context } = setup();
  const compositor = await createRecordingCompositor({} as MediaStream, 60);
  expect(canvas.captureStream).toHaveBeenCalledWith(60);
  expect(context.drawImage).toHaveBeenLastCalledWith(video, 0, 0, 320, 180);
  video.videoWidth = 90;
  video.videoHeight = 160;
  video.requestVideoFrameCallback.mock.calls[0]?.[0]();
  expect(canvas).toMatchObject({ width: 320, height: 180 });
  expect(context.fillRect).toHaveBeenCalledWith(0, 0, 320, 180);
  expect(context.drawImage).toHaveBeenLastCalledWith(video, 109, 0, 101, 180);
  vi.advanceTimersByTime(18);
  expect(context.drawImage).toHaveBeenCalledTimes(3);
  compositor.dispose();
  compositor.dispose();
  vi.advanceTimersByTime(100);
  expect(context.drawImage).toHaveBeenCalledTimes(3);
  expect(track.stop).toHaveBeenCalledOnce();
  expect(video.cancelVideoFrameCallback).toHaveBeenCalledOnce();
  expect(video).toMatchObject({ srcObject: null });
});

it("releases a stalled source without starting the encoder", async () => {
  const { video, canvas } = setup();
  video.play.mockReturnValueOnce(new Promise(() => {}));
  const failure = expect(createRecordingCompositor({} as MediaStream, 30)).rejects.toThrow(
    "video frame",
  );
  await vi.advanceTimersByTimeAsync(5001);
  await failure;
  expect(video.pause).toHaveBeenCalledOnce();
  expect(canvas.captureStream).not.toHaveBeenCalled();
});
