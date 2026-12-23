// MP4 stores a single decoder configuration. Keep the first decoded size
// throughout the clip, even if the guest switches between device presets.
export async function createRecordingCompositor(source: MediaStream, frameRate: number) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("Recording canvas is unavailable.");
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = source;
  let output: MediaStream | undefined;
  let timer: number | undefined;
  let callback: number | undefined;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    window.clearTimeout(timer);
    if (callback !== undefined) video.cancelVideoFrameCallback(callback);
    video.pause();
    video.srcObject = null;
    for (const track of output?.getTracks() ?? []) track.stop();
  };
  const draw = () => {
    if (disposed) return;
    window.clearTimeout(timer);
    const { videoWidth: w, videoHeight: h } = video;
    if (video.readyState >= 2 && w && h) {
      const scale = Math.min(canvas.width / w, canvas.height / h);
      const width = Math.round(w * scale);
      const height = Math.round(h * scale);
      if (width !== canvas.width || height !== canvas.height) {
        context.fillStyle = "#000";
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      context.drawImage(
        video,
        Math.floor((canvas.width - width) / 2),
        Math.floor((canvas.height - height) / 2),
        width,
        height,
      );
    }
    // A static page can stop sending frames. Continue painting it to let the
    // encoder refine text and to preserve the duration of an idle recording.
    timer = window.setTimeout(draw, 1000 / frameRate);
  };
  const frame = () => {
    if (disposed) return;
    draw();
    callback = video.requestVideoFrameCallback(frame);
  };
  try {
    await Promise.race([
      video.play(),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(
          () => reject(new Error("The preview did not deliver a video frame.")),
          5000,
        );
      }),
    ]);
    if (video.videoWidth < 2 || video.videoHeight < 2)
      throw new Error("The preview returned an invalid video size.");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    output = canvas.captureStream(frameRate);
    frame();
    return { stream: output, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
