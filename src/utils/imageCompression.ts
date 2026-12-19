// Strict Payment Screenshot & QR Image Validation + Canvas Compression (<= 2 MB)
// Accepts strictly JPEG, PNG, and WebP images. Compresses oversized images cleanly
// client-side before uploading to private Supabase Storage.

export const MAX_PAYMENT_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB
export const ALLOWED_PAYMENT_IMAGE_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export function validatePaymentImageFile(file: File): string | null {
  const mime = (file.type || '').toLowerCase();
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  const validMime =
    ALLOWED_PAYMENT_IMAGE_MIMES.includes(
      mime as (typeof ALLOWED_PAYMENT_IMAGE_MIMES)[number]
    ) || ['jpg', 'jpeg', 'png', 'webp'].includes(ext);

  if (!validMime) {
    return 'Only JPEG, PNG, and WebP images are accepted.';
  }
  return null;
}

export async function preparePaymentImageUpload(
  file: File,
  maxBytes: number = MAX_PAYMENT_IMAGE_BYTES
): Promise<File> {
  const err = validatePaymentImageFile(file);
  if (err) {
    throw new Error(err);
  }

  if (file.size <= maxBytes) {
    return file;
  }

  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') {
    throw new Error(
      `Screenshot size (${(file.size / 1024 / 1024).toFixed(2)} MB) exceeds the 2 MB limit.`
    );
  }

  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    let scale = Math.min(1, Math.sqrt(maxBytes / file.size) * 1.25);
    let width = Math.max(400, Math.round(bitmap.width * scale));
    let height = Math.max(400, Math.round(bitmap.height * scale));
    let quality = 0.86;
    const outputMime =
      file.type === 'image/png' ? 'image/webp' : file.type || 'image/jpeg';
    const outputExt = outputMime === 'image/webp' ? 'webp' : 'jpg';

    for (let attempt = 0; attempt < 5; attempt++) {
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) break;
      ctx.drawImage(bitmap, 0, 0, width, height);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), outputMime, quality)
      );

      if (blob && blob.size <= maxBytes) {
        const baseName = file.name.replace(/\.[^.]+$/, '');
        return new File([blob], `${baseName}.${outputExt}`, {
          type: outputMime,
        });
      }

      quality = Math.max(0.5, quality - 0.12);
      scale *= 0.82;
      width = Math.max(360, Math.round(bitmap.width * scale));
      height = Math.max(360, Math.round(bitmap.height * scale));
    }
  } finally {
    bitmap.close();
  }

  throw new Error('Could not compress image under 2 MB. Please upload a smaller screenshot.');
}
