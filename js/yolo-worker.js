// bibo.run — Dedicated Web Worker for Multi-Model YOLO Vision (Seg / Box / v10n INT8 / Pose)
// Runs completely on a background CPU core (SIMD WASM) inside a dedicated Web Worker
// so Three.js WebGL keeps 100% exclusive access to the mobile GPU with zero frame drops!

/* global importScripts, ort, OffscreenCanvas */

const ORT_CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/';
const MODEL_CACHE_NAME = 'bibo-yolo-models-v3-seg';
const LEGACY_CACHE_NAMES = ['bibo-yolo-models-v1', 'bibo-yolo-models-v2'];

const MODEL_REGISTRY = {
  'v8n-seg': {
    id: 'v8n-seg',
    name: 'v8n-Seg',
    task: 'seg',
    urls: [
      '../models/yolov8n-seg-320.onnx',
      '../models/yolov8n-seg.onnx',
      'https://cdn.jsdelivr.net/gh/Hyuto/yolov8-seg-onnxruntime-web@master/public/model/yolov8n-seg.onnx',
      'https://raw.githubusercontent.com/Hyuto/yolov8-seg-onnxruntime-web/master/public/model/yolov8n-seg.onnx',
    ],
  },
  'v10n-q8': {
    id: 'v10n-q8',
    name: 'v10n Q8',
    task: 'det-v10',
    urls: [
      '../models/yolov10n-q8.onnx',
      'https://huggingface.co/onnx-community/yolov10n/resolve/main/onnx/model_quantized.onnx',
    ],
  },
  'v8n-det': {
    id: 'v8n-det',
    name: 'v8n Box',
    task: 'det',
    urls: [
      '../models/yolov8n-320.onnx',
      '../models/yolov8n.onnx',
      'https://cdn.jsdelivr.net/gh/Hyuto/yolov8-onnxruntime-web@master/public/model/yolov8n.onnx',
      'https://huggingface.co/SpotLab/YOLOv8Detection/resolve/3005c6751fb19cdeb6b10c066185908faf66a097/yolov8n.onnx',
      'https://huggingface.co/Kalray/yolov8/resolve/main/yolov8n.onnx',
    ],
  },
  'v10n-fp32': {
    id: 'v10n-fp32',
    name: 'v10n FP32',
    task: 'det-v10',
    urls: [
      '../models/yolov10n.onnx',
      'https://huggingface.co/onnx-community/yolov10n/resolve/main/onnx/model.onnx',
    ],
  },
  'v8n-pose': {
    id: 'v8n-pose',
    name: 'v8n-Pose',
    task: 'pose',
    urls: [
      '../models/yolov8n-pose-q8.onnx',
      'https://huggingface.co/Xenova/yolov8n-pose/resolve/main/onnx/model_quantized.onnx',
      'https://huggingface.co/Xenova/yolov8n-pose/resolve/main/onnx/model.onnx',
    ],
  },
};

const DEFAULT_MODEL_ID = 'v8n-seg';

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
let currentModelId = DEFAULT_MODEL_ID;
let currentModelName = MODEL_REGISTRY[DEFAULT_MODEL_ID].name;
let activeTask = 'seg'; // 'seg' | 'det' | 'det-v10' | 'pose'
let modelByteSize = 0;

let inputName = 'images';
let outputName = 'output0';
let protoOutputName = null;
let numMaskProtos = 0;
let protoH = 0;
let protoW = 0;
let hasSegmentation = false;
let hasPose = false;
let isV10EndToEnd = false;
let inputSize = 640;
let activeBackend = 'wasm';
let ortLoaded = false;

let prepCanvas = null;
let prepCtx = null;
let inputBuffer = null;
let maskGridBuf = new Float32Array(0);
let supportsOffscreen2d = false;

function getWorkerHeapBytes() {
  try {
    if (self.performance && self.performance.memory) {
      return self.performance.memory.usedJSHeapSize || 0;
    }
  } catch {
    // ignore
  }
  return 0;
}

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

function ensureMaskGrid(len) {
  if (maskGridBuf.length < len) {
    maskGridBuf = new Float32Array(len);
  }
  return maskGridBuf;
}

function loadOrtRuntime() {
  if (ortLoaded && typeof self.ort !== 'undefined') return;
  // Pure SIMD WASM runtime inside our dedicated Worker:
  // - Executes on a background CPU core (zero contention with Three.js WebGL on the mobile GPU!)
  // - Avoids Android Adreno/Mali WebGPU shader bugs that can output zeros/NaNs
  importScripts(`${ORT_CDN}ort.wasm.min.js`);
  if (typeof self.ort === 'undefined') {
    throw new Error('ONNX Runtime Web WASM failed to initialize in worker');
  }
  ort.env.wasm.wasmPaths = ORT_CDN;
  ort.env.wasm.simd = true;
  ort.env.wasm.proxy = false;
  ort.env.wasm.numThreads = self.crossOriginIsolated
    ? Math.min(4, Math.max(1, (self.navigator && self.navigator.hardwareConcurrency) || 2))
    : 1;
  ortLoaded = true;
}

async function fetchModelWithProgress(modelUrls, displayName) {
  let lastError = null;
  let cache = null;
  try {
    if (typeof caches !== 'undefined') {
      cache = await caches.open(MODEL_CACHE_NAME);
      for (const oldName of LEGACY_CACHE_NAMES) {
        caches.delete(oldName).catch(() => {});
      }
    }
  } catch {
    cache = null;
  }

  for (const rawUrl of modelUrls) {
    const resolvedUrl = new URL(rawUrl, self.location.href).href;
    try {
      if (cache) {
        const cachedRes = await cache.match(resolvedUrl);
        if (cachedRes && cachedRes.ok) {
          self.postMessage({
            type: 'progress',
            message: `Loading cached ${displayName}…`,
            pct: 95,
          });
          const buf = await cachedRes.arrayBuffer();
          if (buf.byteLength > 500000) {
            return { bytes: new Uint8Array(buf), url: resolvedUrl };
          }
        }
      }

      const res = await fetch(resolvedUrl);
      if (!res.ok) continue;

      const total = parseInt(res.headers.get('content-length') || '0', 10);
      let merged = null;

      if (!res.body || !total) {
        self.postMessage({ type: 'progress', message: `Downloading ${displayName}…`, pct: 40 });
        const buf = await res.arrayBuffer();
        if (buf.byteLength <= 500000) continue;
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
              message: `Downloading ${displayName}… ${pct}%`,
              pct,
            });
          }
        }

        if (received <= 500000) continue;
        merged = new Uint8Array(received);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
      }

      if (cache && merged) {
        try {
          await cache.put(
            resolvedUrl,
            new Response(merged.slice().buffer, {
              headers: { 'content-type': 'application/octet-stream' },
            })
          );
        } catch {
          // Ignore cache quota errors
        }
      }

      return { bytes: merged, url: resolvedUrl };
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error(`Could not download ${displayName}`);
}

function parseExpectedSizeFromError(err) {
  const msg = String((err && err.message) || err || '');
  const m = msg.match(/Expected:\s*(\d+)/i);
  if (m) {
    const val = parseInt(m[1], 10);
    if (Number.isFinite(val) && val >= 160 && val <= 1280) {
      return val;
    }
  }
  return null;
}

function disposeOutputs(outputs) {
  if (!outputs) return;
  const keys = Object.keys(outputs);
  for (let i = 0; i < keys.length; i++) {
    const t = outputs[keys[i]];
    if (t && typeof t.dispose === 'function') {
      t.dispose();
    }
  }
}

async function releaseSession() {
  if (session) {
    const prev = session;
    session = null;
    try {
      if (typeof prev.release === 'function') {
        await prev.release();
      }
    } catch {
      // ignore release errors
    }
  }
}

async function warmupAndVerifyInputSize(initialSize, hintTask) {
  const candidates = initialSize === 320 ? [320, 640] : [640, 320];
  const triedSizes = new Set();
  const queue = [...candidates];
  let lastErr = null;

  while (queue.length > 0) {
    const size = queue.shift();
    if (triedSizes.has(size)) continue;
    triedSizes.add(size);

    ensureBuffers(size);
    inputBuffer.fill(0.5);
    const tensor = new ort.Tensor('float32', inputBuffer, [1, 3, size, size]);

    try {
      const outputs = await session.run({ [inputName]: tensor });
      const keys = Object.keys(outputs);
      protoOutputName = null;
      numMaskProtos = 0;
      protoH = 0;
      protoW = 0;
      hasSegmentation = false;
      hasPose = false;
      isV10EndToEnd = false;

      let detKey = null;
      let detDims = null;
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        const t = outputs[key];
        const dims = (t && t.dims) || [];
        if (dims.length === 4 && dims[1] >= 8 && dims[2] >= 32 && dims[3] >= 32) {
          protoOutputName = key;
          numMaskProtos = dims[1];
          protoH = dims[2];
          protoW = dims[3];
        } else if (!detKey) {
          detKey = key;
          detDims = dims;
        }
      }

      if (detKey) {
        outputName = detKey;
      } else if (keys[0]) {
        outputName = keys[0];
        detDims = (outputs[outputName] && outputs[outputName].dims) || [];
      }

      hasSegmentation = Boolean(protoOutputName && numMaskProtos > 0 && protoH > 0 && protoW > 0);
      if (hasSegmentation) {
        activeTask = 'seg';
      } else if (detDims && detDims.length === 3 && detDims[2] === 6 && detDims[1] <= 1000) {
        isV10EndToEnd = true;
        activeTask = 'det-v10';
      } else if (
        hintTask === 'pose' ||
        (detDims &&
          detDims.length === 3 &&
          ((detDims[1] === 56 && detDims[2] > 56) || (detDims[2] === 56 && detDims[1] > 56)))
      ) {
        hasPose = true;
        activeTask = 'pose';
      } else {
        activeTask = 'det';
      }

      disposeOutputs(outputs);
      return size;
    } catch (err) {
      lastErr = err;
      const expected = parseExpectedSizeFromError(err);
      if (expected && !triedSizes.has(expected)) {
        queue.unshift(expected);
      }
    }
  }

  throw lastErr || new Error('YOLO warm-up verification failed');
}

async function initModel({ modelId, modelUrls } = {}) {
  const chosenId = modelId && MODEL_REGISTRY[modelId] ? modelId : DEFAULT_MODEL_ID;
  const spec = MODEL_REGISTRY[chosenId];
  currentModelId = spec.id;
  currentModelName = spec.name;

  supportsOffscreen2d = checkOffscreenSupport();
  self.postMessage({ type: 'progress', message: `Starting ${spec.name}…`, pct: 2 });
  loadOrtRuntime();

  // Release any previous model session first so WASM memory drops cleanly on switch
  await releaseSession();

  self.postMessage({ type: 'progress', message: `Fetching ${spec.name}…`, pct: 5 });
  const fetched = await fetchModelWithProgress(modelUrls || spec.urls, spec.name);
  modelByteSize = fetched.bytes.byteLength;

  self.postMessage({ type: 'progress', message: `Compiling ${spec.name}…`, pct: 97 });
  session = await ort.InferenceSession.create(fetched.bytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  activeBackend = 'wasm';

  inputName = (session.inputNames && session.inputNames[0]) || 'images';
  outputName = (session.outputNames && session.outputNames[0]) || 'output0';

  const initialGuess = /320/.test(fetched.url) ? 320 : 640;
  self.postMessage({ type: 'progress', message: `Warming up ${spec.name}…`, pct: 99 });
  const verifiedSize = await warmupAndVerifyInputSize(initialGuess, spec.task);
  ensureBuffers(verifiedSize);

  self.postMessage({
    type: 'ready',
    modelId: currentModelId,
    modelName: currentModelName,
    task: activeTask,
    inputSize,
    modelByteSize,
    backend: activeBackend,
    hasSegmentation,
    hasPose,
    supportsOffscreen2d,
    workerHeapBytes: getWorkerHeapBytes(),
  });
}

function rgbaToChwFloat32(rgba, size, dst) {
  const area = size * size;
  const area2 = area * 2;
  let lumaSum = 0;
  let lumaSamples = 0;
  for (let i = 0, p = 0; i < area; i++, p += 4) {
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    dst[i] = r * INV_255;
    dst[i + area] = g * INV_255;
    dst[i + area2] = b * INV_255;
    if ((i & 255) === 0) {
      lumaSum += r + g + b;
      lumaSamples += 3;
    }
  }
  return lumaSamples > 0 ? lumaSum / lumaSamples : 0;
}

function parseYoloV10Output(data, dims, padX, padY, scale, vw, vh) {
  const confThresh = 0.22;
  const boxes = [];
  let maxScore = 0;
  let topLabel = '';

  const numDet = dims.length === 3 ? dims[1] : dims[0];
  const stride = dims.length === 3 ? dims[2] : dims[1];
  if (stride < 6 || numDet <= 0) {
    return { boxes, maxScore, topLabel };
  }

  for (let i = 0; i < numDet; i++) {
    const base = i * stride;
    const score = data[base + 4];
    const classId = Math.round(data[base + 5]);
    const label = COCO_CLASSES[classId] || `obj-${classId}`;

    if (score > maxScore) {
      maxScore = score;
      topLabel = label;
    }
    if (score < confThresh) continue;

    let mx1 = data[base];
    let my1 = data[base + 1];
    let mx2 = data[base + 2];
    let my2 = data[base + 3];

    if (mx2 <= 1.05 && my2 <= 1.05 && mx1 <= 1.05 && my1 <= 1.05) {
      mx1 *= inputSize;
      my1 *= inputSize;
      mx2 *= inputSize;
      my2 *= inputSize;
    }

    const x1 = Math.max(0, (mx1 - padX) / scale);
    const y1 = Math.max(0, (my1 - padY) / scale);
    const x2 = Math.min(vw, (mx2 - padX) / scale);
    const y2 = Math.min(vh, (my2 - padY) / scale);

    if (x2 - x1 < 6 || y2 - y1 < 6) continue;

    boxes.push({
      x1,
      y1,
      x2,
      y2,
      mx1,
      my1,
      mx2,
      my2,
      score,
      classId,
      label,
      maskCoeffs: null,
      keypoints: null,
    });
    if (boxes.length >= 24) break;
  }

  return { boxes, maxScore, topLabel };
}

function parseYoloPoseOutput(data, dims, padX, padY, scale, vw, vh) {
  const confThresh = 0.25;
  const boxes = [];
  let maxScore = 0;
  let topLabel = '';

  const transposed = dims.length === 3 && dims[1] <= 128 && dims[2] > dims[1];
  const numAttrs = dims.length === 3 ? (transposed ? dims[1] : dims[2]) : dims[1];
  const numAnchors = dims.length === 3 ? (transposed ? dims[2] : dims[1]) : dims[0];
  if (numAttrs < 56 || numAnchors <= 0) {
    return { boxes, maxScore, topLabel };
  }

  for (let i = 0; i < numAnchors; i++) {
    const score = transposed ? data[4 * numAnchors + i] : data[i * numAttrs + 4];
    if (score > maxScore) {
      maxScore = score;
      topLabel = 'person';
    }
    if (score < confThresh) continue;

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

    const normalized = w <= 1.05 && h <= 1.05 && cx <= 1.05 && cy <= 1.05;
    if (normalized) {
      cx *= inputSize;
      cy *= inputSize;
      w *= inputSize;
      h *= inputSize;
    }

    const mx1 = Math.max(0, cx - w * 0.5);
    const my1 = Math.max(0, cy - h * 0.5);
    const mx2 = Math.min(inputSize, cx + w * 0.5);
    const my2 = Math.min(inputSize, cy + h * 0.5);

    const x1 = Math.max(0, (mx1 - padX) / scale);
    const y1 = Math.max(0, (my1 - padY) / scale);
    const x2 = Math.min(vw, (mx2 - padX) / scale);
    const y2 = Math.min(vh, (my2 - padY) / scale);
    if (x2 - x1 < 8 || y2 - y1 < 8) continue;

    // 17 COCO keypoints x 3 (x, y, confidence)
    const keypoints = new Float32Array(17 * 3);
    for (let k = 0; k < 17; k++) {
      let kx, ky, kc;
      if (transposed) {
        kx = data[(5 + k * 3) * numAnchors + i];
        ky = data[(5 + k * 3 + 1) * numAnchors + i];
        kc = data[(5 + k * 3 + 2) * numAnchors + i];
      } else {
        const kb = i * numAttrs + 5 + k * 3;
        kx = data[kb];
        ky = data[kb + 1];
        kc = data[kb + 2];
      }
      if (normalized) {
        kx *= inputSize;
        ky *= inputSize;
      }
      keypoints[k * 3] = (kx - padX) / scale;
      keypoints[k * 3 + 1] = (ky - padY) / scale;
      keypoints[k * 3 + 2] = kc;
    }

    boxes.push({
      x1,
      y1,
      x2,
      y2,
      mx1,
      my1,
      mx2,
      my2,
      score,
      classId: 0,
      label: 'person',
      maskCoeffs: null,
      keypoints,
    });
  }

  return { boxes, maxScore, topLabel };
}

function parseYoloOutput(data, dims, padX, padY, scale, vw, vh) {
  if (!data || !dims || dims.length < 2) {
    return { boxes: [], maxScore: 0, topLabel: '' };
  }

  if (isV10EndToEnd) {
    return parseYoloV10Output(data, dims, padX, padY, scale, vw, vh);
  }
  if (hasPose) {
    return parseYoloPoseOutput(data, dims, padX, padY, scale, vw, vh);
  }

  const confThresh = 0.22;
  const boxes = [];
  let maxScore = 0;
  let topLabel = '';

  const transposed = dims.length === 3 && dims[1] <= 256 && dims[2] > dims[1];
  const numAttrs = dims.length === 3 ? (transposed ? dims[1] : dims[2]) : dims[1];
  const numAnchors = dims.length === 3 ? (transposed ? dims[2] : dims[1]) : dims[0];
  const maskCoeffCount = hasSegmentation ? numMaskProtos : 0;
  const numClasses = numAttrs - 4 - maskCoeffCount;
  if (numClasses <= 0 || numAnchors <= 0) {
    return { boxes, maxScore, topLabel };
  }

  const coeffOffset = 4 + numClasses;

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

    if (bestScore > maxScore) {
      maxScore = bestScore;
      topLabel = COCO_CLASSES[bestClass] || `obj-${bestClass}`;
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

    const mx1 = Math.max(0, cx - w * 0.5);
    const my1 = Math.max(0, cy - h * 0.5);
    const mx2 = Math.min(inputSize, cx + w * 0.5);
    const my2 = Math.min(inputSize, cy + h * 0.5);

    const x1 = Math.max(0, (mx1 - padX) / scale);
    const y1 = Math.max(0, (my1 - padY) / scale);
    const x2 = Math.min(vw, (mx2 - padX) / scale);
    const y2 = Math.min(vh, (my2 - padY) / scale);

    if (x2 - x1 < 6 || y2 - y1 < 6) continue;

    let maskCoeffs = null;
    if (maskCoeffCount > 0) {
      maskCoeffs = new Float32Array(maskCoeffCount);
      if (transposed) {
        for (let k = 0; k < maskCoeffCount; k++) {
          maskCoeffs[k] = data[(coeffOffset + k) * numAnchors + i];
        }
      } else {
        const base = i * numAttrs + coeffOffset;
        for (let k = 0; k < maskCoeffCount; k++) {
          maskCoeffs[k] = data[base + k];
        }
      }
    }

    boxes.push({
      x1,
      y1,
      x2,
      y2,
      mx1,
      my1,
      mx2,
      my2,
      score: bestScore,
      classId: bestClass,
      label: COCO_CLASSES[bestClass] || `obj-${bestClass}`,
      maskCoeffs,
      keypoints: null,
    });
  }

  return { boxes, maxScore, topLabel };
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
      // Class-aware NMS so overlapping distinct objects (e.g. person + phone + chair) all keep outlines
      if (selected[j].classId === candidate.classId && iou(candidate, selected[j]) > iouThresh) {
        keep = false;
        break;
      }
    }
    if (keep) selected.push(candidate);
    if (selected.length >= 24) break;
  }
  return selected;
}

// ---------- Sub-pixel Marching Squares & Ramer–Douglas–Peucker Simplification ----------

function interpZero(vA, vB) {
  const denom = vA - vB;
  if (Math.abs(denom) < 1e-6) return 0.5;
  const t = vA / denom;
  return t < 0.05 ? 0.05 : t > 0.95 ? 0.95 : t;
}

function rdpChain(xs, ys, start, end, epsSq, outX, outY) {
  const ax = xs[start];
  const ay = ys[start];
  const bx = xs[end];
  const by = ys[end];
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;

  let maxDistSq = -1;
  let splitIdx = -1;
  for (let i = start + 1; i < end; i++) {
    const px = xs[i] - ax;
    const py = ys[i] - ay;
    let distSq;
    if (lenSq < 1e-6) {
      distSq = px * px + py * py;
    } else {
      const t = Math.max(0, Math.min(1, (px * dx + py * dy) / lenSq));
      const ex = px - t * dx;
      const ey = py - t * dy;
      distSq = ex * ex + ey * ey;
    }
    if (distSq > maxDistSq) {
      maxDistSq = distSq;
      splitIdx = i;
    }
  }

  if (maxDistSq > epsSq && splitIdx > start && splitIdx < end) {
    rdpChain(xs, ys, start, splitIdx, epsSq, outX, outY);
    rdpChain(xs, ys, splitIdx, end, epsSq, outX, outY);
  } else {
    outX.push(bx);
    outY.push(by);
  }
}

function simplifyClosedPolygon(xs, ys, epsilon) {
  const n = xs.length;
  if (n <= 4) {
    const flat = new Array(n * 2);
    for (let i = 0; i < n; i++) {
      flat[i * 2] = Math.round(xs[i] * 10) / 10;
      flat[i * 2 + 1] = Math.round(ys[i] * 10) / 10;
    }
    return flat;
  }

  let farIdx = Math.floor(n / 2);
  let maxDistSq = -1;
  const x0 = xs[0];
  const y0 = ys[0];
  for (let i = 1; i < n; i++) {
    const dx = xs[i] - x0;
    const dy = ys[i] - y0;
    const d2 = dx * dx + dy * dy;
    if (d2 > maxDistSq) {
      maxDistSq = d2;
      farIdx = i;
    }
  }

  const epsSq = epsilon * epsilon;
  const outX = [x0];
  const outY = [y0];
  rdpChain(xs, ys, 0, farIdx, epsSq, outX, outY);

  const halfLen = n - farIdx + 1;
  const xs2 = new Float32Array(halfLen);
  const ys2 = new Float32Array(halfLen);
  for (let i = 0; i < n - farIdx; i++) {
    xs2[i] = xs[farIdx + i];
    ys2[i] = ys[farIdx + i];
  }
  xs2[halfLen - 1] = x0;
  ys2[halfLen - 1] = y0;
  rdpChain(xs2, ys2, 0, halfLen - 1, epsSq, outX, outY);

  // Drop duplicate closing point (always matches vertex 0)
  const finalLen = Math.max(0, outX.length - 1);
  if (finalLen < 3) return [];
  const flat = new Array(finalLen * 2);
  for (let i = 0; i < finalLen; i++) {
    flat[i * 2] = Math.round(outX[i] * 10) / 10;
    flat[i * 2 + 1] = Math.round(outY[i] * 10) / 10;
  }
  return flat;
}

function extractMaskContours(
  det,
  protoData,
  padX,
  padY,
  scale,
  coverScale,
  offsetX,
  offsetY,
  screenW,
  screenH
) {
  if (!det.maskCoeffs || !protoData || numMaskProtos <= 0 || protoW <= 0 || protoH <= 0) {
    return null;
  }

  const strideX = inputSize / protoW;
  const strideY = inputSize / protoH;

  const minProtoX = det.mx1 / strideX;
  const minProtoY = det.my1 / strideY;
  const maxProtoX = det.mx2 / strideX;
  const maxProtoY = det.my2 / strideY;

  const px1 = Math.max(0, Math.floor(minProtoX));
  const py1 = Math.max(0, Math.floor(minProtoY));
  const px2 = Math.min(protoW - 1, Math.ceil(maxProtoX));
  const py2 = Math.min(protoH - 1, Math.ceil(maxProtoY));

  const boxW = px2 - px1 + 1;
  const boxH = py2 - py1 + 1;
  if (boxW < 2 || boxH < 2) return null;

  const gw = boxW + 2;
  const gh = boxH + 2;
  const grid = ensureMaskGrid(gw * gh);

  for (let gy = 1; gy <= boxH; gy++) {
    const rowStart = gy * gw + 1;
    grid.fill(0, rowStart, rowStart + boxW);
  }

  const coeffs = det.maskCoeffs;
  const planeSize = protoH * protoW;
  for (let k = 0; k < numMaskProtos; k++) {
    const c = coeffs[k];
    if (c === 0) continue;
    const planeOff = k * planeSize;
    for (let dy = 0; dy < boxH; dy++) {
      const gridRow = (dy + 1) * gw + 1;
      const protoRow = planeOff + (py1 + dy) * protoW + px1;
      for (let dx = 0; dx < boxW; dx++) {
        grid[gridRow + dx] += c * protoData[protoRow + dx];
      }
    }
  }

  grid.fill(-1.0, 0, gw);
  grid.fill(-1.0, (gh - 1) * gw, gh * gw);
  for (let gy = 1; gy < gh - 1; gy++) {
    grid[gy * gw] = -1.0;
    grid[gy * gw + (gw - 1)] = -1.0;
  }

  const invScaleCover = coverScale / scale;
  const invScreenW = 1 / Math.max(1, screenW);
  let totalMaskPx = 0;
  let laneLeftPx = 0;
  let laneCenterPx = 0;
  let laneRightPx = 0;

  for (let dy = 0; dy < boxH; dy++) {
    const gridRow = (dy + 1) * gw + 1;
    for (let dx = 0; dx < boxW; dx++) {
      if (grid[gridRow + dx] > 0) {
        totalMaskPx++;
        const sx = ((px1 + dx + 0.5) * strideX - padX) * invScaleCover + offsetX;
        const nx = sx * invScreenW;
        if (nx >= 0 && nx < 0.34) laneLeftPx++;
        else if (nx >= 0.34 && nx <= 0.66) laneCenterPx++;
        else if (nx > 0.66 && nx <= 1.0) laneRightPx++;
      }
    }
  }

  if (totalMaskPx < 4) return null;

  const edgeNext = new Map();
  const edgePtX = new Map();
  const edgePtY = new Map();

  const addSeg = (kFrom, fx, fy, kTo, tx, ty) => {
    edgeNext.set(kFrom, kTo);
    edgePtX.set(kFrom, fx);
    edgePtY.set(kFrom, fy);
    if (!edgePtX.has(kTo)) {
      edgePtX.set(kTo, tx);
      edgePtY.set(kTo, ty);
    }
  };

  for (let y = 0; y < gh - 1; y++) {
    const row0 = y * gw;
    const row1 = (y + 1) * gw;
    for (let x = 0; x < gw - 1; x++) {
      const v0 = grid[row0 + x];
      const v1 = grid[row0 + x + 1];
      const v2 = grid[row1 + x + 1];
      const v3 = grid[row1 + x];

      const idx =
        (v0 > 0 ? 8 : 0) |
        (v1 > 0 ? 4 : 0) |
        (v2 > 0 ? 2 : 0) |
        (v3 > 0 ? 1 : 0);

      if (idx === 0 || idx === 15) continue;

      const kT = (row0 + x) << 1;
      const kR = ((row0 + x + 1) << 1) | 1;
      const kB = (row1 + x) << 1;
      const kL = ((row0 + x) << 1) | 1;

      const tx = x + interpZero(v0, v1);
      const ty = y;
      const rx = x + 1;
      const ry = y + interpZero(v1, v2);
      const bx = x + interpZero(v3, v2);
      const by = y + 1;
      const lx = x;
      const ly = y + interpZero(v0, v3);

      switch (idx) {
        case 1:
          addSeg(kL, lx, ly, kB, bx, by);
          break;
        case 2:
          addSeg(kB, bx, by, kR, rx, ry);
          break;
        case 3:
          addSeg(kL, lx, ly, kR, rx, ry);
          break;
        case 4:
          addSeg(kR, rx, ry, kT, tx, ty);
          break;
        case 5: {
          const center = 0.25 * (v0 + v1 + v2 + v3);
          if (center > 0) {
            addSeg(kL, lx, ly, kT, tx, ty);
            addSeg(kR, rx, ry, kB, bx, by);
          } else {
            addSeg(kR, rx, ry, kT, tx, ty);
            addSeg(kL, lx, ly, kB, bx, by);
          }
          break;
        }
        case 6:
          addSeg(kB, bx, by, kT, tx, ty);
          break;
        case 7:
          addSeg(kL, lx, ly, kT, tx, ty);
          break;
        case 8:
          addSeg(kT, tx, ty, kL, lx, ly);
          break;
        case 9:
          addSeg(kT, tx, ty, kB, bx, by);
          break;
        case 10: {
          const center = 0.25 * (v0 + v1 + v2 + v3);
          if (center > 0) {
            addSeg(kT, tx, ty, kR, rx, ry);
            addSeg(kB, bx, by, kL, lx, ly);
          } else {
            addSeg(kT, tx, ty, kL, lx, ly);
            addSeg(kB, bx, by, kR, rx, ry);
          }
          break;
        }
        case 11:
          addSeg(kT, tx, ty, kR, rx, ry);
          break;
        case 12:
          addSeg(kR, rx, ry, kL, lx, ly);
          break;
        case 13:
          addSeg(kR, rx, ry, kB, bx, by);
          break;
        case 14:
          addSeg(kB, bx, by, kL, lx, ly);
          break;
        default:
          break;
      }
    }
  }

  const visited = new Set();
  const rawLoops = [];

  for (const startKey of edgeNext.keys()) {
    if (visited.has(startKey)) continue;
    const xs = [];
    const ys = [];
    let curr = startKey;
    let steps = 0;
    const maxSteps = edgeNext.size + 2;

    while (curr !== undefined && !visited.has(curr) && steps < maxSteps) {
      visited.add(curr);
      const gx = edgePtX.get(curr);
      const gy = edgePtY.get(curr);
      const protoX = Math.max(minProtoX, Math.min(maxProtoX, px1 + gx - 0.5));
      const protoY = Math.max(minProtoY, Math.min(maxProtoY, py1 + gy - 0.5));
      const sx = Math.max(0, Math.min(screenW, (protoX * strideX - padX) * invScaleCover + offsetX));
      const sy = Math.max(0, Math.min(screenH, (protoY * strideY - padY) * invScaleCover + offsetY));
      xs.push(sx);
      ys.push(sy);
      curr = edgeNext.get(curr);
      steps++;
    }

    if (xs.length < 4) continue;

    let area2 = 0;
    for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
      area2 += xs[j] * ys[i] - xs[i] * ys[j];
    }
    const absArea = Math.abs(area2) * 0.5;
    if (absArea < 48) continue;

    rawLoops.push({ xs, ys, absArea });
  }

  if (rawLoops.length === 0) return null;

  rawLoops.sort((a, b) => b.absArea - a.absArea);
  const largestArea = rawLoops[0].absArea;
  const contours = [];

  for (let i = 0; i < rawLoops.length && contours.length < 4; i++) {
    const loop = rawLoops[i];
    if (i > 0 && loop.absArea < largestArea * 0.04) continue;
    const simplified = simplifyClosedPolygon(loop.xs, loop.ys, 2.0);
    if (simplified.length >= 6) {
      contours.push(simplified);
    }
  }

  if (contours.length === 0) return null;

  const main = contours[0];
  let anchorX = main[0];
  let anchorY = main[1];
  for (let i = 2; i < main.length; i += 2) {
    if (main[i + 1] < anchorY) {
      anchorX = main[i];
      anchorY = main[i + 1];
    }
  }

  const visibleLanePx = laneLeftPx + laneCenterPx + laneRightPx;
  const laneDenom = visibleLanePx > 0 ? visibleLanePx : totalMaskPx;

  return {
    contours,
    anchorX,
    anchorY,
    laneFractions: {
      left: laneLeftPx / laneDenom,
      center: laneCenterPx / laneDenom,
      right: laneRightPx / laneDenom,
    },
  };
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
    let leftOv, centerOv, rightOv;
    if (d.laneFractions) {
      leftOv = d.laneFractions.left;
      centerOv = d.laneFractions.center;
      rightOv = d.laneFractions.right;
    } else {
      const invW = 1 / Math.max(0.01, boxW);
      leftOv = Math.max(0, Math.min(d.nx2, 0.34) - Math.max(d.nx1, 0.0)) * invW;
      centerOv = Math.max(0, Math.min(d.nx2, 0.66) - Math.max(d.nx1, 0.34)) * invW;
      rightOv = Math.max(0, Math.min(d.nx2, 1.0) - Math.max(d.nx1, 0.66)) * invW;
    }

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
  let avgLuma = 0;

  try {
    if (bitmap) {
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
      avgLuma = rgbaToChwFloat32(imgData, S, inputBuffer);
    } else if (rgbaBuffer) {
      const rgba = new Uint8ClampedArray(rgbaBuffer);
      avgLuma = rgbaToChwFloat32(rgba, S, inputBuffer);
    } else {
      throw new Error('No frame payload supplied to YOLO worker');
    }

    const tInfer0 = performance.now();
    const tensor = new ort.Tensor('float32', inputBuffer, [1, 3, S, S]);
    const outputs = await session.run({ [inputName]: tensor });
    const inferMs = Math.round(performance.now() - tInfer0);

    let parsed;
    let protoData = null;
    try {
      const outTensor = outputs[outputName];
      const outData =
        typeof outTensor.getData === 'function' ? await outTensor.getData() : outTensor.data;
      const outDims = outTensor.dims;

      parsed = parseYoloOutput(outData, outDims, padX, padY, scale, videoWidth, videoHeight);

      if (hasSegmentation && protoOutputName && outputs[protoOutputName]) {
        const protoTensor = outputs[protoOutputName];
        protoData =
          typeof protoTensor.getData === 'function'
            ? await protoTensor.getData()
            : protoTensor.data;
      }

      const kept = isV10EndToEnd ? parsed.boxes : nms(parsed.boxes, hasPose ? 0.5 : 0.45);

      const coverScale = Math.max(screenW / videoWidth, screenH / videoHeight);
      const offsetX = (screenW - videoWidth * coverScale) * 0.5;
      const offsetY = (screenH - videoHeight * coverScale) * 0.5;

      const detections = kept.map((d) => {
        const sx1 = Math.max(0, Math.min(screenW, d.x1 * coverScale + offsetX));
        const sy1 = Math.max(0, Math.min(screenH, d.y1 * coverScale + offsetY));
        const sx2 = Math.max(0, Math.min(screenW, d.x2 * coverScale + offsetX));
        const sy2 = Math.max(0, Math.min(screenH, d.y2 * coverScale + offsetY));

        const maskInfo = protoData
          ? extractMaskContours(
              d,
              protoData,
              padX,
              padY,
              scale,
              coverScale,
              offsetX,
              offsetY,
              screenW,
              screenH
            )
          : null;

        let screenKeypoints = null;
        if (d.keypoints) {
          screenKeypoints = new Array(17 * 3);
          for (let k = 0; k < 17; k++) {
            screenKeypoints[k * 3] = Math.round((d.keypoints[k * 3] * coverScale + offsetX) * 10) / 10;
            screenKeypoints[k * 3 + 1] =
              Math.round((d.keypoints[k * 3 + 1] * coverScale + offsetY) * 10) / 10;
            screenKeypoints[k * 3 + 2] = d.keypoints[k * 3 + 2];
          }
        }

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
          contours: maskInfo ? maskInfo.contours : null,
          keypoints: screenKeypoints,
          anchorX: maskInfo ? maskInfo.anchorX : sx1,
          anchorY: maskInfo ? maskInfo.anchorY : sy1,
          laneFractions: maskInfo ? maskInfo.laneFractions : null,
        };
      });

      const guidance = analyzeLaneClearance(detections);
      const latencyMs = Math.round(performance.now() - t0);

      self.postMessage({
        type: 'result',
        modelId: currentModelId,
        modelName: currentModelName,
        task: activeTask,
        detections,
        guidance,
        latencyMs,
        inferMs,
        backend: activeBackend,
        hasSegmentation,
        hasPose,
        inputSize,
        modelByteSize,
        workerHeapBytes: getWorkerHeapBytes(),
        maxScore: parsed.maxScore,
        topLabel: parsed.topLabel,
        avgLuma: Math.round(avgLuma),
      });
    } finally {
      disposeOutputs(outputs);
    }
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

  if (msg.type === 'init' || msg.type === 'switch-model') {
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
