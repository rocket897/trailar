// bibo.run — Dedicated Web Worker for Frame-Drop-Free YOLOv8n Obstacle Detection
// Runs model download (with Cache API persistence), OffscreenCanvas letterbox preprocessing,
// ONNX Runtime Web inference (WebGPU -> SIMD WASM fallback), NMS, and 3-lane clearance
// completely off the main UI/AR thread so Three.js & camera stay locked at 60 FPS.

/* global importScripts, ort, OffscreenCanvas */

const ORT_CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/';
const MODEL_CACHE_NAME = 'bibo-yolo-models-v1';

const DEFAULT_MODEL_URLS = [
  '../models/yolov8n-320.onnx',
  '../models/yolov8n.onnx',
  'https://huggingface.co/Kalray/yolov8/resolve/main/yolov8n.onnx',
  'https://huggingface.co/SpotLab/YOLOv8Detection/resolve/3005c6751fb19cdeb6b10c066185908faf66a097/yolov8n.onnx',
];

const COCO_CLASSES = [
  'person', 'bicycle', 'car', 'motorcycle', 'airplane', 'bus', 'train', 'truck', 'boat',
  'traffic light', 'fire hydrant', 'stop sign', 'parking meter', 'bench', 'bird', 'cat',
  'dog', 'horse', 'sheep', 'cow', 'elephant', 'bear', 'zebra', 'giraffe', 'backpack',
  'umbrella', 'handbag', 'tie', 'suitcase', 'frisbee', 'skis', 'snowboard', 'sports ball',
  'kite', 'baseball bat', 'baseball glove', 'skateboard', 'surfboard', 'tennis racket',
  'bottle', 'wine glass', 'cup', 'fork', 'knife', 'spoon', 'bowl', 'banana', 'apple',
  'sandwich', 'orange', 'broccoli', 'carrot', 'hot dog', 'pizza', 'donut', 'cake', 'chair',
  'couch', 'potted plant', 'bed', 'dining table', 'toilet', 'tv', 'laptop', 'mouse',
  'remote', 'keyboard', 'cell phone', 'microwave', 'oven', 'toaster', 'sink',
  'refrigerator', 'book', 'clock', 'vase', 'scissors', 'teddy bear', 'hair drier',
  'toothbrush',
];

const OBSTACLE_CLASSES = new Set([
  'person', 'bicycle', 'car', 'motorcycle', 'bus', 'truck', 'fire hydrant',
  'stop sign', 'parking meter', 'bench', 'dog', 'cat', 'backpack', 'suitcase',
  'chair', 'couch', 'potted plant', 'bed', 'dining table', 'toilet', 'tv',
  'refrigerator', 'oven', 'sink', 'skateboard',
]);

const INV_255 = 1 / 255;

let session = null;
let modelBytesCache = null;
let inputName = 'images';
let outputName = 'output0';
let inputSize = 640;
let activeBackend = 'wasm';
let ortLoaded = false;

let prepCanvas = null;
let prepCtx = null;
let inputBuffer = null;
let supportsOffscreen2d = false;

function checkOffscreenSupport() {
  try {
    if (typeof OffscreenCanvas === 'undefined') return false;
    const c = new OffscreenCanvas(2, 2);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    return Boolean(ctx);
  } catch {
    return false;
  }
}

function ensureBuffers(size) {
  if (inputBuffer && inputSize === size && (!supportsOffscreen2d || prepCanvas)) {
    return;
  }
  inputSize = size;
  inputBuffer = new Float32Array(3 * size * size);
  if (supportsOffscreen2d) {
    if (!prepCanvas) {
      prepCanvas = new OffscreenCanvas(size, size);
      prepCtx = prepCanvas.getContext('2d', { willReadFrequently: true });
    } else {
      prepCanvas.width = size;
      prepCanvas.height = size;
    }
  }
}

function loadOrtRuntime() {
  if (ortLoaded && typeof self.ort !== 'undefined') return;
  // ort.webgpu.min.js bundles both WebGPU + JSEP SIMD WASM backends cleanly inside Workers
  try {
    importScripts(`${ORT_CDN}ort.webgpu.min.js`);
  } catch {
    importScripts(`${ORT_CDN}ort.wasm.min.js`);
  }
  if (typeof self.ort === 'undefined') {
    throw new Error('ONNX Runtime Web failed to initialize in worker');
  }
  ort.env.wasm.wasmPaths = ORT_CDN;
  ort.env.wasm.simd = true;
  // Already inside a dedicated worker: do NOT spawn ORT's internal proxy worker
  ort.env.wasm.proxy = false;
  ort.env.wasm.numThreads = self.crossOriginIsolated
    ? Math.min(4, Math.max(1, (self.navigator && self.navigator.hardwareConcurrency) || 2))
    : 1;
  ortLoaded = true;
}

async function fetchModelWithProgress(modelUrls) {
  let lastError = null;
  let cache = null;
  try {
    if (typeof caches !== 'undefined') {
      cache = await caches.open(MODEL_CACHE_NAME);
    }
  } catch {
    cache = null;
  }

  for (const rawUrl of modelUrls) {
    const resolvedUrl = new URL(rawUrl, self.location.href).href;
    try {
      // 1) Serve instantly from persistent Cache API if previously downloaded
      if (cache) {
        const cachedRes = await cache.match(resolvedUrl);
        if (cachedRes && cachedRes.ok) {
          self.postMessage({ type: 'progress', message: 'Loading cached YOLOv8n…', pct: 95 });
          const buf = await cachedRes.arrayBuffer();
          if (buf.byteLength > 1000000) {
            return { bytes: new Uint8Array(buf), url: resolvedUrl };
          }
        }
      }

      const res = await fetch(resolvedUrl);
      if (!res.ok) continue;

      const total = parseInt(res.headers.get('content-length') || '0', 10);
      let merged = null;

      if (!res.body || !total) {
        const buf = await res.arrayBuffer();
        if (buf.byteLength <= 1000000) continue;
        merged = new Uint8Array(buf);
      } else {
        const reader = res.body.getReader();
        const chunks = [];
        let received = 0;
        let lastPct = -1;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          received += value.byteLength;
          const pct = Math.min(99, Math.round((received / total) * 100));
          if (pct !== lastPct) {
            lastPct = pct;
            self.postMessage({
              type: 'progress',
              message: `Downloading YOLO… ${pct}%`,
              pct,
            });
          }
        }

        if (received <= 1000000) continue;
        merged = new Uint8Array(received);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
      }

      // Persist downloaded model bytes in Cache API for instant offline reuse
      if (cache && merged) {
        try {
          await cache.put(
            resolvedUrl,
            new Response(merged.slice().buffer, {
              headers: { 'content-type': 'application/octet-stream' },
            })
          );
        } catch {
          // Ignore quota errors
        }
      }

      return { bytes: merged, url: resolvedUrl };
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error('Could not download yolov8n.onnx');
}

async function createSession(bytes, preferWebGPU = true) {
  const canWebGPU = Boolean(preferWebGPU && self.navigator && self.navigator.gpu);

  if (canWebGPU) {
    try {
      const s = await ort.InferenceSession.create(bytes, {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'all',
      });
      activeBackend = 'webgpu';
      return s;
    } catch {
      // Fall through to SIMD WASM
    }
  }

  const s = await ort.InferenceSession.create(bytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  activeBackend = 'wasm';
  return s;
}

function parseExpectedSizeFromError(err) {
  const msg = String((err && err.message) || err || '');
  // ORT format: "Got invalid dimensions for input: images ... index: 2 Got: 320 Expected: 640"
  const m = msg.match(/Expected:\s*(\d+)/i);
  if (m) {
    const val = parseInt(m[1], 10);
    if (Number.isFinite(val) && val >= 160 && val <= 1280) {
      return val;
    }
  }
  return null;
}

/**
 * Run a 1-time dummy warm-up pass during init so we:
 *  1) Confirm the exact input resolution the ONNX graph expects (e.g. 640 vs 320),
 *  2) Immediately fall back from WebGPU to SIMD WASM if the device GPU fails on run(),
 *  3) Warm up shaders / WASM JIT before the first live camera frame arrives.
 */
async function warmupAndVerifyInputSize(initialSize) {
  const candidates = initialSize === 320 ? [320, 640] : [640, 320];
  let triedSizes = new Set();
  let queue = [...candidates];
  let lastErr = null;

  while (queue.length > 0) {
    const size = queue.shift();
    if (triedSizes.has(size)) continue;
    triedSizes.add(size);

    ensureBuffers(size);
    inputBuffer.fill(0);
    const tensor = new ort.Tensor('float32', inputBuffer, [1, 3, size, size]);

    try {
      const outputs = await session.run({ [inputName]: tensor });
      const outTensor = outputs[outputName];
      if (!outTensor) {
        const firstKey = Object.keys(outputs)[0];
        if (firstKey) outputName = firstKey;
      }
      const verifiedOut = outputs[outputName];
      if (verifiedOut) {
        if (typeof verifiedOut.getData === 'function') {
          await verifiedOut.getData();
        }
        if (typeof verifiedOut.dispose === 'function') {
          verifiedOut.dispose();
        }
      }
      return size;
    } catch (err) {
      lastErr = err;
      const expected = parseExpectedSizeFromError(err);
      if (expected && !triedSizes.has(expected)) {
        queue.unshift(expected);
        continue;
      }
      // If WebGPU failed for a non-shape reason (driver/shader error), retry on SIMD WASM
      if (!expected && activeBackend === 'webgpu' && modelBytesCache) {
        try {
          await session.release?.();
        } catch {
          // ignore
        }
        session = await createSession(modelBytesCache, false);
        triedSizes = new Set();
        queue = [size, ...candidates];
        continue;
      }
    }
  }

  throw lastErr || new Error('YOLO warm-up verification failed');
}

async function initModel({ modelUrls } = {}) {
  supportsOffscreen2d = checkOffscreenSupport();
  self.postMessage({ type: 'progress', message: 'Starting YOLO worker…', pct: 2 });
  loadOrtRuntime();

  self.postMessage({ type: 'progress', message: 'Fetching YOLOv8n…', pct: 5 });
  const fetched = await fetchModelWithProgress(modelUrls || DEFAULT_MODEL_URLS);
  modelBytesCache = fetched.bytes;

  self.postMessage({ type: 'progress', message: 'Compiling YOLOv8n…', pct: 97 });
  session = await createSession(modelBytesCache, true);

  inputName = (session.inputNames && session.inputNames[0]) || 'images';
  outputName = (session.outputNames && session.outputNames[0]) || 'output0';

  const initialGuess = /320/.test(fetched.url) ? 320 : 640;
  self.postMessage({ type: 'progress', message: 'Warming up YOLOv8n…', pct: 99 });
  const verifiedSize = await warmupAndVerifyInputSize(initialGuess);
  ensureBuffers(verifiedSize);

  // Release raw ONNX bytes after confirmed working backend
  modelBytesCache = null;

  self.postMessage({
    type: 'ready',
    inputSize,
    backend: activeBackend,
    supportsOffscreen2d,
  });
}

function rgbaToChwFloat32(rgba, size, dst) {
  const area = size * size;
  const area2 = area * 2;
  for (let i = 0, p = 0; i < area; i++, p += 4) {
    dst[i] = rgba[p] * INV_255;
    dst[i + area] = rgba[p + 1] * INV_255;
    dst[i + area2] = rgba[p + 2] * INV_255;
  }
}

function parseYoloOutput(data, dims, padX, padY, scale, vw, vh) {
  const confThresh = 0.18;
  const boxes = [];

  if (!data || !dims || dims.length < 2) return boxes;

  const transposed = dims.length === 3 && dims[1] <= 128 && dims[2] > dims[1];
  const numAttrs = dims.length === 3 ? (transposed ? dims[1] : dims[2]) : dims[1];
  const numAnchors = dims.length === 3 ? (transposed ? dims[2] : dims[1]) : dims[0];
  const numClasses = numAttrs - 4;
  if (numClasses <= 0 || numAnchors <= 0) return boxes;

  for (let i = 0; i < numAnchors; i++) {
    let bestScore = 0;
    let bestClass = -1;

    if (transposed) {
      for (let c = 0; c < numClasses; c++) {
        const score = data[(4 + c) * numAnchors + i];
        if (score > bestScore) {
          bestScore = score;
          bestClass = c;
        }
      }
    } else {
      const base = i * numAttrs;
      for (let c = 0; c < numClasses; c++) {
        const score = data[base + 4 + c];
        if (score > bestScore) {
          bestScore = score;
          bestClass = c;
        }
      }
    }

    if (bestScore < confThresh) continue;

    let cx, cy, w, h;
    if (transposed) {
      cx = data[i];
      cy = data[numAnchors + i];
      w = data[2 * numAnchors + i];
      h = data[3 * numAnchors + i];
    } else {
      const base = i * numAttrs;
      cx = data[base];
      cy = data[base + 1];
      w = data[base + 2];
      h = data[base + 3];
    }

    if (w <= 1.05 && h <= 1.05 && cx <= 1.05 && cy <= 1.05) {
      cx *= inputSize;
      cy *= inputSize;
      w *= inputSize;
      h *= inputSize;
    }

    const x1 = Math.max(0, (cx - w * 0.5 - padX) / scale);
    const y1 = Math.max(0, (cy - h * 0.5 - padY) / scale);
    const x2 = Math.min(vw, (cx + w * 0.5 - padX) / scale);
    const y2 = Math.min(vh, (cy + h * 0.5 - padY) / scale);

    if (x2 - x1 < 6 || y2 - y1 < 6) continue;

    boxes.push({
      x1,
      y1,
      x2,
      y2,
      score: bestScore,
      classId: bestClass,
      label: COCO_CLASSES[bestClass] || `obj-${bestClass}`,
    });
  }

  return boxes;
}

function iou(a, b) {
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
  if (inter <= 0) return 0;
  const areaA = (a.x2 - a.x1) * (a.y2 - a.y1);
  const areaB = (b.x2 - b.x1) * (b.y2 - b.y1);
  return inter / (areaA + areaB - inter);
}

function nms(boxes, iouThresh) {
  boxes.sort((a, b) => b.score - a.score);
  const selected = [];
  for (let i = 0; i < boxes.length; i++) {
    const candidate = boxes[i];
    let keep = true;
    for (let j = 0; j < selected.length; j++) {
      // Class-aware NMS so overlapping distinct objects (e.g. person + phone + chair) all keep boxes
      if (selected[j].classId === candidate.classId && iou(candidate, selected[j]) > iouThresh) {
        keep = false;
        break;
      }
    }
    if (keep) selected.push(candidate);
    if (selected.length >= 40) break;
  }
  return selected;
}

function analyzeLaneClearance(detections) {
  const lanes = { left: 0, center: 0, right: 0 };
  let topBlocker = null;
  let topBlockerScore = 0;

  for (let i = 0; i < detections.length; i++) {
    const d = detections[i];
    if (!d.isObstacle) continue;
    const boxW = d.nx2 - d.nx1;
    const boxH = d.ny2 - d.ny1;
    if (d.ny2 < 0.42 || boxH < 0.14) continue;

    const proximity = Math.min(1, boxH * 1.15 + Math.max(0, d.ny2 - 0.55) * 0.9);
    const invW = 1 / Math.max(0.01, boxW);
    const leftOv = Math.max(0, Math.min(d.nx2, 0.34) - Math.max(d.nx1, 0.0)) * invW;
    const centerOv = Math.max(0, Math.min(d.nx2, 0.66) - Math.max(d.nx1, 0.34)) * invW;
    const rightOv = Math.max(0, Math.min(d.nx2, 1.0) - Math.max(d.nx1, 0.66)) * invW;

    lanes.left = Math.min(1, lanes.left + proximity * leftOv);
    lanes.center = Math.min(1, lanes.center + proximity * centerOv);
    lanes.right = Math.min(1, lanes.right + proximity * rightOv);

    const centerThreat = proximity * centerOv;
    if (centerThreat > topBlockerScore) {
      topBlockerScore = centerThreat;
      topBlocker = d.label;
    }
  }

  const blockedThresh = 0.32;
  if (lanes.center < blockedThresh) {
    return {
      status: 'clear',
      nudgeDeg: 0,
      message: '',
      blockerLabel: null,
      lanes,
    };
  }

  const cap = topBlocker ? topBlocker.charAt(0).toUpperCase() + topBlocker.slice(1) : 'Obstacle';

  if (lanes.left >= 0.52 && lanes.right >= 0.52) {
    return {
      status: 'stop',
      nudgeDeg: 0,
      message: `🛑 ${cap} blocking path — tap Detour`,
      blockerLabel: topBlocker,
      lanes,
    };
  }

  if (lanes.left <= lanes.right) {
    return {
      status: 'steer-left',
      nudgeDeg: -28,
      message: `⚠️ ${cap} ahead — Bear Left ↖`,
      blockerLabel: topBlocker,
      lanes,
    };
  }

  return {
    status: 'steer-right',
    nudgeDeg: 28,
    message: `⚠️ ${cap} ahead — Bear Right ↗`,
    blockerLabel: topBlocker,
    lanes,
  };
}

async function runInferenceOnInput({
  bitmap = null,
  rgbaBuffer = null,
  videoWidth,
  videoHeight,
  screenW,
  screenH,
  padX: passedPadX,
  padY: passedPadY,
  scale: passedScale,
}) {
  const t0 = performance.now();
  const S = inputSize;
  let padX = passedPadX || 0;
  let padY = passedPadY || 0;
  let scale = passedScale || Math.min(S / videoWidth, S / videoHeight);

  try {
    if (bitmap) {
      // Use actual bitmap dimensions (matches video frame orientation reliably on Android/iOS)
      const bw = bitmap.width || videoWidth;
      const bh = bitmap.height || videoHeight;
      videoWidth = bw;
      videoHeight = bh;
      scale = Math.min(S / bw, S / bh);
      const drawW = Math.round(bw * scale);
      const drawH = Math.round(bh * scale);
      padX = Math.floor((S - drawW) / 2);
      padY = Math.floor((S - drawH) / 2);

      prepCtx.fillStyle = '#727272';
      prepCtx.fillRect(0, 0, S, S);
      prepCtx.drawImage(bitmap, padX, padY, drawW, drawH);
      bitmap.close();
      bitmap = null;

      const imgData = prepCtx.getImageData(0, 0, S, S).data;
      rgbaToChwFloat32(imgData, S, inputBuffer);
    } else if (rgbaBuffer) {
      const rgba = new Uint8ClampedArray(rgbaBuffer);
      rgbaToChwFloat32(rgba, S, inputBuffer);
    } else {
      throw new Error('No frame payload supplied to YOLO worker');
    }

    const tensor = new ort.Tensor('float32', inputBuffer, [1, 3, S, S]);
    const outputs = await session.run({ [inputName]: tensor });
    const outTensor = outputs[outputName];
    const outData =
      typeof outTensor.getData === 'function' ? await outTensor.getData() : outTensor.data;
    const outDims = outTensor.dims;

    const rawBoxes = parseYoloOutput(outData, outDims, padX, padY, scale, videoWidth, videoHeight);
    if (outTensor && typeof outTensor.dispose === 'function') {
      outTensor.dispose();
    }

    const kept = nms(rawBoxes, 0.45);

    const coverScale = Math.max(screenW / videoWidth, screenH / videoHeight);
    const offsetX = (screenW - videoWidth * coverScale) * 0.5;
    const offsetY = (screenH - videoHeight * coverScale) * 0.5;

    const detections = kept.map((d) => {
      const sx1 = Math.max(0, Math.min(screenW, d.x1 * coverScale + offsetX));
      const sy1 = Math.max(0, Math.min(screenH, d.y1 * coverScale + offsetY));
      const sx2 = Math.max(0, Math.min(screenW, d.x2 * coverScale + offsetX));
      const sy2 = Math.max(0, Math.min(screenH, d.y2 * coverScale + offsetY));
      return {
        label: d.label,
        classId: d.classId,
        score: d.score,
        sx1,
        sy1,
        sx2,
        sy2,
        nx1: sx1 / Math.max(1, screenW),
        ny1: sy1 / Math.max(1, screenH),
        nx2: sx2 / Math.max(1, screenW),
        ny2: sy2 / Math.max(1, screenH),
        isObstacle: OBSTACLE_CLASSES.has(d.label),
      };
    });

    const guidance = analyzeLaneClearance(detections);
    const latencyMs = Math.round(performance.now() - t0);

    self.postMessage({
      type: 'result',
      detections,
      guidance,
      latencyMs,
      backend: activeBackend,
      inputSize,
    });
  } finally {
    if (bitmap) {
      try {
        bitmap.close();
      } catch {
        // ignore
      }
    }
  }
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg || !msg.type) return;

  if (msg.type === 'init') {
    try {
      await initModel(msg);
    } catch (err) {
      self.postMessage({
        type: 'error',
        phase: 'init',
        message: (err && err.message) || String(err),
      });
    }
    return;
  }

  if (msg.type === 'infer' || msg.type === 'infer-rgba') {
    if (!session) {
      if (msg.bitmap) {
        try {
          msg.bitmap.close();
        } catch {
          // ignore
        }
      }
      self.postMessage({ type: 'error', phase: 'infer', message: 'YOLO session not ready' });
      return;
    }
    try {
      await runInferenceOnInput(msg);
    } catch (err) {
      self.postMessage({
        type: 'error',
        phase: 'infer',
        message: (err && err.message) || String(err),
      });
    }
  }
};
