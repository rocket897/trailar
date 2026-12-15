// bibo.run — Opt-In Trail Postcard Snapshot Capture, Compression & Upload
// Strictly user-initiated: nothing is captured or uploaded unless the player
// taps SNAP, previews the compressed postcard, and explicitly taps "Share to Bibo".

const SUPABASE_URL = 'https://pqrrgnvjocofeazswerw.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_tOu0bXrFAercs9IBDlPWuQ_xqGnFw8i';
const SNAPSHOT_BUCKET = 'bibo-snap';
const MAX_EDGE_PX = 960;
const TARGET_MAX_BYTES = 220 * 1024;

function randomId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  }
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

function drawCoverSource(ctx, source, sw0, sh0, outW, outH) {
  if (!sw0 || !sh0) return false;

  const targetRatio = outW / outH;
  const srcRatio = sw0 / sh0;
  let sx = 0;
  let sy = 0;
  let sw = sw0;
  let sh = sh0;

  if (srcRatio > targetRatio) {
    sw = sh0 * targetRatio;
    sx = (sw0 - sw) / 2;
  } else {
    sh = sw0 / targetRatio;
    sy = (sh0 - sh) / 2;
  }

  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, outW, outH);
  return true;
}

function drawFallbackSky(ctx, outW, outH) {
  const grad = ctx.createLinearGradient(0, 0, 0, outH);
  grad.addColorStop(0, '#74b8e8');
  grad.addColorStop(0.54, '#dceef7');
  grad.addColorStop(0.55, '#c7d9b7');
  grad.addColorStop(1, '#e6ddcb');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, outW, outH);
}

function drawPostcardStamp(ctx, outW, outH, { steps = 0, orbs = 0 } = {}) {
  const pad = Math.round(Math.min(outW, outH) * 0.035);
  const label = `BIBO.RUN · ${steps} STEPS · ${orbs} ORBS`;
  const fontSize = Math.max(12, Math.round(outW * 0.022));

  ctx.save();
  ctx.font = `700 ${fontSize}px "Space Mono", ui-monospace, monospace`;
  const textW = ctx.measureText(label).width;
  const boxH = Math.round(fontSize * 1.9);
  const boxW = Math.round(textW + fontSize * 1.4);
  const x = pad;
  const y = outH - pad - boxH;

  // Hard offset ink shadow + field-paper pill
  ctx.fillStyle = '#141914';
  ctx.fillRect(x + 3, y + 3, boxW, boxH);
  ctx.fillStyle = '#f4eee2';
  ctx.fillRect(x, y, boxW, boxH);
  ctx.strokeStyle = '#141914';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(x, y, boxW, boxH);

  ctx.fillStyle = '#141914';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x + fontSize * 0.7, y + boxH / 2 + 1);
  ctx.restore();
}

function canvasToBlob(canvas, mimeType, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode snapshot'));
      },
      mimeType,
      quality
    );
  });
}

function hasRealCameraPixels(ctx, width, height) {
  try {
    const cols = 8;
    const rows = 8;
    let nonZero = 0;
    let minLuma = 255;
    let maxLuma = 0;
    for (let r = 1; r <= rows; r++) {
      const y = Math.min(height - 1, Math.floor((r * height) / (rows + 1)));
      for (let c = 1; c <= cols; c++) {
        const x = Math.min(width - 1, Math.floor((c * width) / (cols + 1)));
        const d = ctx.getImageData(x, y, 1, 1).data;
        if (d[3] === 0) continue;
        const luma = (d[0] * 77 + d[1] * 150 + d[2] * 29) >> 8;
        if (luma > 3) nonZero += 1;
        if (luma < minLuma) minLuma = luma;
        if (luma > maxLuma) maxLuma = luma;
      }
    }
    // Reject solid-black / empty uninitialized frames (require visible detail or brightness)
    return nonZero >= 4 && (maxLuma - minLuma >= 6 || maxLuma >= 20);
  } catch {
    return false;
  }
}

/**
 * Captures the current camera frame + AR overlay into a compressed local JPEG Blob.
 * Does NOT upload anything.
 * When `requireCamera` is true (default), throws `NO_CAMERA_FRAME` instead of
 * returning a placeholder sky image so SHARE SNAP never uploads a fake/empty frame.
 */
export async function captureCompressedSnapshot({
  video,
  arCanvas,
  arRenderer,
  steps = 0,
  orbs = 0,
  requireCamera = true,
} = {}) {
  const vw = window.innerWidth || 720;
  const vh = window.innerHeight || 1280;
  const scale = Math.min(1, MAX_EDGE_PX / Math.max(vw, vh));
  const outW = Math.max(320, Math.round(vw * scale));
  const outH = Math.max(320, Math.round(vh * scale));

  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');

  // 1) Capture WebXR camera + 3D AR layers via render-target (works in WebXR AND standard mode!)
  let layers = null;
  if (arRenderer && typeof arRenderer.captureFrameLayers === 'function') {
    try {
      layers = await arRenderer.captureFrameLayers(outW, outH);
    } catch {
      layers = null;
    }
  }

  // 2) Background: WebXR ARCore camera -> standard <video> camera (verified non-blank!)
  let drewCamera = false;
  if (layers && layers.cameraCanvas && layers.cameraCanvas.width > 0) {
    if (
      drawCoverSource(
        ctx,
        layers.cameraCanvas,
        layers.cameraCanvas.width,
        layers.cameraCanvas.height,
        outW,
        outH
      )
    ) {
      drewCamera = hasRealCameraPixels(ctx, outW, outH);
    }
  }
  if (!drewCamera && video && video.readyState >= 2 && video.videoWidth > 0) {
    ctx.clearRect(0, 0, outW, outH);
    if (drawCoverSource(ctx, video, video.videoWidth, video.videoHeight, outW, outH)) {
      drewCamera = hasRealCameraPixels(ctx, outW, outH);
    }
  }

  if (!drewCamera) {
    if (requireCamera) {
      const err = new Error('Live camera frame unavailable');
      err.code = 'NO_CAMERA_FRAME';
      throw err;
    }
    drawFallbackSky(ctx, outW, outH);
  }

  // 3) 3D AR Bibo + orbs + trail overlay composited cleanly over camera frame
  if (layers && layers.arCanvas && layers.arCanvas.width > 0) {
    ctx.drawImage(layers.arCanvas, 0, 0, outW, outH);
  } else {
    if (arRenderer && typeof arRenderer.renderNow === 'function') {
      arRenderer.renderNow();
    }
    if (arCanvas && arCanvas.width > 0 && arCanvas.height > 0) {
      try {
        ctx.drawImage(arCanvas, 0, 0, outW, outH);
      } catch {
        // Ignore tainted or WebXR-owned buffer
      }
    }
  }

  // 3) Subtle field-paper stamp
  drawPostcardStamp(ctx, outW, outH, { steps, orbs });

  // 4) Compress to JPEG, stepping down quality if larger than target budget
  const mimeType = 'image/jpeg';
  let blob = await canvasToBlob(out, mimeType, 0.72);
  if (blob.size > TARGET_MAX_BYTES) {
    blob = await canvasToBlob(out, mimeType, 0.56);
  }

  return {
    blob,
    mimeType,
    width: outW,
    height: outH,
    bytes: blob.size,
    hasCamera: drewCamera,
  };
}

/**
 * Uploads an explicitly user-approved compressed snapshot to Supabase Storage (`trail-snapshots`).
 * No GPS coordinates or personal data are included in the path.
 */
export async function uploadOptInSnapshot({ blob, supabaseClient = null, accessToken = null } = {}) {
  if (!blob) throw new Error('No snapshot to upload');
  const day = new Date().toISOString().slice(0, 10);
  const path = `${day}/${Date.now()}-${randomId()}.jpg`;

  if (supabaseClient && supabaseClient.storage) {
    const { data, error } = await supabaseClient.storage
      .from(SNAPSHOT_BUCKET)
      .upload(path, blob, {
        contentType: 'image/jpeg',
        cacheControl: '3600',
        upsert: false,
      });
    if (error) {
      throw new Error(error.message || 'Storage upload failed');
    }
    return { path: data?.path || path };
  }

  // Direct REST fallback when Supabase JS client hasn't been loaded yet
  const token = accessToken || SUPABASE_PUBLISHABLE_KEY;
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${SNAPSHOT_BUCKET}/${path}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'image/jpeg',
      'x-upsert': 'false',
    },
    body: blob,
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.message || body.error || `Upload failed (${res.status})`);
  }

  return { path };
}

export function downloadSnapshot(blob, filename = `bibo-postcard-${Date.now()}.jpg`) {
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
