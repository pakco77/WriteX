import { recordingFormat, videoDuration } from "./visualExportCards.ts";

export type VideoFormat = NonNullable<ReturnType<typeof recordingFormat>>;

export function getVideoFormat(): VideoFormat | undefined {
  if (typeof MediaRecorder === "undefined" || !HTMLCanvasElement.prototype.captureStream) return;
  return recordingFormat(mime => MediaRecorder.isTypeSupported(mime));
}

export function svgBlob(svg: string): Blob {
  return new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
}

async function readSlide(svg: string, signal: AbortSignal): Promise<HTMLImageElement> {
  signal.throwIfAborted();
  const image = new Image();
  const url = URL.createObjectURL(svgBlob(svg));
  try {
    image.src = url;
    await image.decode();
    signal.throwIfAborted();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function getContext(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("当前环境缺少画布支持。");
  return context;
}

export async function pngBlob(svg: string, signal: AbortSignal): Promise<Blob> {
  const image = await readSlide(svg, signal);
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  getContext(canvas).drawImage(image, 0, 0);
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("PNG 编码失败。")), "image/png");
  });
}

export async function playCards(
  canvas: HTMLCanvasElement, cards: string[], seconds: number, format: VideoFormat | undefined,
  signal: AbortSignal, progress: (elapsed: number) => void,
): Promise<Blob | undefined> {
  canvas.width = 720;
  canvas.height = 1280;
  const ctx = getContext(canvas);
  const total = videoDuration(cards.length, seconds);
  const first = await readSlide(cards[0], signal);
  signal.throwIfAborted();
  const stream = format ? canvas.captureStream(24) : undefined;
  try {
    const recorder = stream && format ? new MediaRecorder(stream, { mimeType: format.mime, videoBitsPerSecond: 3_000_000 }) : undefined;
    return await new Promise<Blob | undefined>((resolve, reject) => {
      let index = 0, size = 0, timer = 0;
      let stopped = false;
      let current = first;
      let next: HTMLImageElement | undefined;
      const blobs: Blob[] = [];
      const cancel = () => stop(signal.reason);
      function stop(error?: unknown): void {
        if (error) reject(error);
        if (stopped) return;
        stopped = true;
        window.clearInterval(timer);
        signal.removeEventListener("abort", cancel);
        if (!recorder) resolve(undefined);
        else if (recorder.state !== "inactive") recorder.stop();
      }
      if (recorder) {
        recorder.onerror = () => stop(new Error("视频编码失败，请缩短选段或改用分享卡。"));
        recorder.ondataavailable = event => {
          size += event.data.size;
          if (size > 64 * 1024 * 1024) {
            stop(new Error("视频超过 64 MB，请减少选页。"));
          } else if (event.data.size) blobs.push(event.data);
        };
        recorder.onstop = () => {
          if (size && stopped) resolve(new Blob(blobs, { type: recorder.mimeType }));
          else stop(new Error("未生成完整视频。"));
        };
      }

      // 一次解码两张画面，避免长稿的每一页都持有位图。
      const preload = () => {
        next = undefined;
        if (index + 1 < cards.length) {
          void readSlide(cards[index + 1], signal).then(image => { next = image; }, stop);
        }
      };
      const paint = (elapsed: number) => {
        const t = elapsed - index * seconds;
        ctx.globalAlpha = 1;
        ctx.drawImage(current, 0, 0, 720, 1280);
        if (next && t > seconds - 0.42) {
          const p = Math.min(1, (t + 0.42 - seconds) / 0.42);
          ctx.globalAlpha = p * p * (3 - 2 * p);
          ctx.drawImage(next, 0, 0, 720, 1280);
          ctx.globalAlpha = 1;
        }
        ctx.fillStyle = "#273f34";
        ctx.fillRect(0, 1274, 720 * elapsed / total, 6);
      };
      paint(0);
      recorder?.start(1000);
      signal.addEventListener("abort", cancel, { once: true });
      preload();
      const start = performance.now();
      let last = 0;
      timer = window.setInterval(() => {
        try {
          const elapsed = (performance.now() - start) / 1000;
          if (document.hidden || elapsed - last > 1) {
            throw new Error("播放中断。请保持窗口在前台并重试。");
          }
          if (elapsed >= total) { stop(); return; }
          if (elapsed >= (index + 1) * seconds) {
            if (!next) throw new Error("卡片加载超时，请重试。");
            current = next;
            index++;
            preload();
          }
          paint(elapsed);
          if (Math.floor(last) !== Math.floor(elapsed)) progress(Math.floor(elapsed));
          last = elapsed;
        } catch (error) { stop(error); }
      }, 1000 / 24);
    });
  } finally {
    stream?.getTracks().forEach(track => track.stop());
  }
}
