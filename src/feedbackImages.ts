import { screenshotMime } from './feedback';

export const MAX_IMAGES = 5;
export const MAX_IMAGE_MIB = 10;
const MAX_FILE_BYTES = MAX_IMAGE_MIB * 1024 * 1024;
const MAX_PIXELS = 40_000_000;

function encode(canvas: HTMLCanvasElement, mime: string, quality: number) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob?.size && blob.type === mime) resolve(blob);
      else reject(new Error('无法压缩截图，请裁剪后重试'));
    }, mime, quality);
  });
}

export async function prepareScreenshot(file: File) {
  if (!screenshotMime(file) || !file.size) throw new Error('仅支持 PNG、JPEG、WebP 格式');

  const image = new Image();
  const url = URL.createObjectURL(file);
  const canvas = document.createElement('canvas');
  try {
    image.src = url;
    await image.decode().catch(() => { throw new Error('无法读取截图，请重新选择'); });
    const { naturalWidth: width, naturalHeight: height } = image;
    if (width * height > MAX_PIXELS) throw new Error('截图超过 4000 万像素，请裁剪后重试');

    // Probe a small canvas first. WebKit may silently return PNG for a WebP request.
    const webp = canvas.toDataURL('image/webp').startsWith('data:image/webp');
    const mime = webp ? 'image/webp' : 'image/jpeg';
    const context = canvas.getContext('2d');
    if (!context) throw new Error('无法压缩截图，请裁剪后重试');

    // Preserve small text at native resolution first. Always redraw from the original.
    let scale = 1;
    for (let pass = 0; pass < 3; pass++) {
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      context.imageSmoothingQuality = 'high';
      if (!webp) {
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      let size = 0;
      for (const quality of [0.95, 0.9, 0.85]) {
        const blob = await encode(canvas, mime, quality);
        // Avoid losing detail when the original is already smaller.
        if (file.size <= MAX_FILE_BYTES && file.size <= blob.size) return file;
        if (blob.size <= MAX_FILE_BYTES) {
          const stem = file.name.replace(/\.[^.]+$/, '');
          const name = stem ? stem + (webp ? '.webp' : '.jpg') : '';
          return new File([blob], name, { type: mime });
        }
        size = blob.size;
      }
      if (scale <= 0.6) break;
      scale = Math.max(0.6, scale * Math.sqrt(MAX_FILE_BYTES / size) * 0.95);
    }
    throw new Error('压缩后仍超出单张限制，请裁剪关键区域');
  } finally {
    canvas.width = canvas.height = 0;
    URL.revokeObjectURL(url);
  }
}
