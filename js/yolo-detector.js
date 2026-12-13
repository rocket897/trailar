// In-Browser YOLOv8n (ONNX Runtime Web) Real-Time Obstacle Detection & Lane Clearance
// Runs completely client-side on mobile browsers (WASM / WebGPU), draws AR bounding brackets,
// and computes Left / Center / Right walking-lane clearance to nudge the 3D AR guide arrow.

const ORT_CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/';

const MODEL_URLS = [
  './models/yolov8n.onnx',
  'https://huggingface.co/Kalray/yolov8/resolve/main/yolov8n.onnx',
  'https://huggingface.co/SpotLab/YOLOv8Detection/resolve/3005c6751fb19cdeb6b10c066185908faf66a097/yolov8n.onnx',
];

// Standard 80 COCO class names used by YOLOv8n
export const COCO_CLASSES = [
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

// Classes that represent meaningful physical obstacles on sidewalks or indoors
const OBSTACLE_CLASSES = new Set([
  'person', 'bicycle', 'car', 'motorcycle', 'bus', 'truck', 'fire hydrant',
  'stop sign', 'parking meter', 'bench', 'dog', 'cat', 'backpack', 'suitcase',
  'chair', 'couch', 'potted plant', 'bed', 'dining table', 'toilet', 'tv',
  'refrigerator', 'oven', 'sink', 'bicycle', 'skateboard',
]);

export class YoloObstacleDetector {
  constructor(overlayCanvas) {
    this.overlayCanvas = overlayCanvas;
    this.ctx = overlayCanvas.getContext('2d');

    this.session = null;
    this.inputName = 'images';
    this.outputName = 'output0';
    this.inputSize = 640;

    this.loading = false;
    this.enabled = false;
    this.runningInference = false;
    this.lastInferenceTime = 0;
    this.intervalMs = 280; // ~3.5 FPS to keep mobile battery & 60 FPS AR smooth
    this.lastLatencyMs = 0;

    // Offscreen canvas for letterboxed RGB extraction
    this.prepCanvas = document.createElement('canvas');
    this.prepCanvas.width = this.inputSize;
    this.prepCanvas.height = this.inputSize;
    this.prepCtx = this.prepCanvas.getContext('2d', { willReadFrequently: true });
    this.inputBuffer = new Float32Array(3 * this.inputSize * this.inputSize);

    // Latest analysis results
    this.detections = [];
    this.guidance = {
      status: 'clear', // 'clear' | 'steer-left' | 'steer-right' | 'stop'
      nudgeDeg: 0,
      message: '',
      blockerLabel: null,
      lanes: { left: 0, center: 0, right: 0 },
    };

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.overlayCanvas.width = Math.round(window.innerWidth * dpr);
    this.overlayCanvas.height = Math.round(window.innerHeight * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  get isReady() {
    return this.session !== null;
  }

  /**
   * Load ONNX Runtime Web + YOLOv8n weights with progress callback.
   */
  async load(onProgress = () => {}) {
    if (this.session) return true;
    if (this.loading) return false;
    this.loading = true;

    try {
      if (typeof window.ort === 'undefined') {
        throw new Error('ONNX Runtime Web failed to load from CDN');
      }

      const ort = window.ort;
      ort.env.wasm.wasmPaths = ORT_CDN;
      // Avoid SharedArrayBuffer errors when not cross-origin isolated
      ort.env.wasm.numThreads = window.crossOriginIsolated ? 2 : 1;
      ort.env.wasm.simd = true;

      onProgress('Downloading YOLOv8n (~12 MB)…');
      const modelBytes = await this._fetchModelWithProgress(onProgress);

      onProgress('Compiling YOLOv8n model…');
      // Try WebGPU first if available, otherwise fast SIMD WASM
      const providers = navigator.gpu ? ['webgpu', 'wasm'] : ['wasm'];
      try {
        this.session = await ort.InferenceSession.create(modelBytes, {
          executionProviders: providers,
          graphOptimizationLevel: 'all',
        });
      } catch {
        this.session = await ort.InferenceSession.create(modelBytes, {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'all',
        });
      }

      this.inputName = this.session.inputNames[0] || 'images';
      this.outputName = this.session.outputNames[0] || 'output0';

      // Auto-detect input size if exposed by runtime metadata
      const meta = this.session.inputMetadata && this.session.inputMetadata[0];
      if (meta && Array.isArray(meta.shape) && typeof meta.shape[2] === 'number' && meta.shape[2] > 0) {
        this._setInputSize(meta.shape[2]);
      }

      onProgress('YOLOv8n Ready!');
      return true;
    } catch (err) {
      console.error('[YOLO] Load failed:', err);
      throw err;
    } finally {
      this.loading = false;
    }
  }

  _setInputSize(size) {
    if (size === this.inputSize) return;
    this.inputSize = size;
    this.prepCanvas.width = size;
    this.prepCanvas.height = size;
    this.inputBuffer = new Float32Array(3 * size * size);
  }

  async _fetchModelWithProgress(onProgress) {
    let lastError = null;
    for (const url of MODEL_URLS) {
      try {
        const res = await fetch(url);
        if (!res.ok) continue;

        const total = parseInt(res.headers.get('content-length') || '0', 10);
        if (!res.body || !total) {
          const buf = await res.arrayBuffer();
          if (buf.byteLength > 1000000) return new Uint8Array(buf);
          continue;
        }

        const reader = res.body.getReader();
        const chunks = [];
        let received = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          received += value.byteLength;
          const pct = Math.min(99, Math.round((received / total) * 100));
          onProgress(`Downloading YOLOv8n… ${pct}%`);
        }

        const merged = new Uint8Array(received);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return merged;
      } catch (e) {
        lastError = e;
      }
    }
    throw lastError || new Error('Could not download yolov8n.onnx');
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    if (!this.enabled) {
      this.detections = [];
      this.guidance = {
        status: 'clear',
        nudgeDeg: 0,
        message: '',
        blockerLabel: null,
        lanes: { left: 0, center: 0, right: 0 },
      };
      this.clearOverlay();
    }
  }

  clearOverlay() {
    this.ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  }

  /**
   * Call once per animation frame; internally throttled to ~3.5 FPS so UI stays 60 FPS.
   */
  tick(videoEl) {
    if (!this.enabled || !this.session) {
      this.clearOverlay();
      return this.guidance;
    }

    // Draw latest detections every frame so HUD stays crisp
    this._drawOverlay();

    const now = performance.now();
    if (
      this.runningInference ||
      now - this.lastInferenceTime < this.intervalMs ||
      !videoEl ||
      videoEl.readyState < 2 ||
      videoEl.videoWidth === 0
    ) {
      return this.guidance;
    }

    this.runningInference = true;
    this.lastInferenceTime = now;
    this._runInference(videoEl)
      .catch((err) => console.warn('[YOLO] Inference error:', err))
      .finally(() => {
        this.runningInference = false;
      });

    return this.guidance;
  }

  async _runInference(videoEl) {
    const t0 = performance.now();
    const vw = videoEl.videoWidth;
    const vh = videoEl.videoHeight;
    const S = this.inputSize;

    // 1. Letterbox video frame into S x S preserving aspect ratio
    const scale = Math.min(S / vw, S / vh);
    const drawW = Math.round(vw * scale);
    const drawH = Math.round(vh * scale);
    const padX = Math.floor((S - drawW) / 2);
    const padY = Math.floor((S - drawH) / 2);

    this.prepCtx.fillStyle = '#727272';
    this.prepCtx.fillRect(0, 0, S, S);
    this.prepCtx.drawImage(videoEl, padX, padY, drawW, drawH);

    const imgData = this.prepCtx.getImageData(0, 0, S, S).data;
    const area = S * S;
    const buf = this.inputBuffer;
    for (let i = 0, p = 0; i < area; i++, p += 4) {
      buf[i] = imgData[p] / 255;
      buf[i + area] = imgData[p + 1] / 255;
      buf[i + area * 2] = imgData[p + 2] / 255;
    }

    // 2. Run YOLOv8n ONNX session
    const tensor = new window.ort.Tensor('float32', buf, [1, 3, S, S]);
    const outputs = await this.session.run({ [this.inputName]: tensor });
    const outTensor = outputs[this.outputName];

    // 3. Parse output boxes + apply Non-Max Suppression
    const rawBoxes = this._parseYoloOutput(outTensor, padX, padY, scale, vw, vh);
    const kept = this._nms(rawBoxes, 0.45);

    // 4. Project video-space boxes to screen-space matching `object-fit: cover`
    const screenW = window.innerWidth;
    const screenH = window.innerHeight;
    const coverScale = Math.max(screenW / vw, screenH / vh);
    const offsetX = (screenW - vw * coverScale) / 2;
    const offsetY = (screenH - vh * coverScale) / 2;

    this.detections = kept.map((d) => {
      const sx1 = Math.max(0, Math.min(screenW, d.x1 * coverScale + offsetX));
      const sy1 = Math.max(0, Math.min(screenH, d.y1 * coverScale + offsetY));
      const sx2 = Math.max(0, Math.min(screenW, d.x2 * coverScale + offsetX));
      const sy2 = Math.max(0, Math.min(screenH, d.y2 * coverScale + offsetY));
      return {
        ...d,
        sx1,
        sy1,
        sx2,
        sy2,
        nx1: sx1 / screenW,
        ny1: sy1 / screenH,
        nx2: sx2 / screenW,
        ny2: sy2 / screenH,
        isObstacle: OBSTACLE_CLASSES.has(d.label),
      };
    });

    this.lastLatencyMs = Math.round(performance.now() - t0);
    this.guidance = this._analyzeLaneClearance(this.detections);
  }

  /**
   * Parse YOLOv8 output tensor in either [1, 84, N] (default) or [1, N, 84] layout.
   */
  _parseYoloOutput(outTensor, padX, padY, scale, vw, vh) {
    const data = outTensor.data;
    const dims = outTensor.dims; // e.g. [1, 84, 8400] or [1, 8400, 84]
    const confThresh = 0.36;
    const boxes = [];

    const transposed = dims.length === 3 && dims[1] <= 128 && dims[2] > dims[1];
    const numAttrs = transposed ? dims[1] : dims[2];
    const numAnchors = transposed ? dims[2] : dims[1];
    const numClasses = numAttrs - 4;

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
        cx = data[0 * numAnchors + i];
        cy = data[1 * numAnchors + i];
        w = data[2 * numAnchors + i];
        h = data[3 * numAnchors + i];
      } else {
        const base = i * numAttrs;
        cx = data[base];
        cy = data[base + 1];
        w = data[base + 2];
        h = data[base + 3];
      }

      // If model outputs normalized [0..1] coords, scale up to inputSize
      if (w <= 1.05 && h <= 1.05 && cx <= 1.05 && cy <= 1.05) {
        cx *= this.inputSize;
        cy *= this.inputSize;
        w *= this.inputSize;
        h *= this.inputSize;
      }

      // Remove letterbox padding & scale back to original video pixels
      const x1 = Math.max(0, (cx - w / 2 - padX) / scale);
      const y1 = Math.max(0, (cy - h / 2 - padY) / scale);
      const x2 = Math.min(vw, (cx + w / 2 - padX) / scale);
      const y2 = Math.min(vh, (cy + h / 2 - padY) / scale);

      if (x2 - x1 < 8 || y2 - y1 < 8) continue;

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

  _nms(boxes, iouThresh) {
    boxes.sort((a, b) => b.score - a.score);
    const selected = [];
    for (const candidate of boxes) {
      let keep = true;
      for (const kept of selected) {
        if (this._iou(candidate, kept) > iouThresh) {
          keep = false;
          break;
        }
      }
      if (keep) selected.push(candidate);
      if (selected.length >= 16) break;
    }
    return selected;
  }

  _iou(a, b) {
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

  /**
   * Compute obstacle density in Left / Center / Right walking lanes
   * and decide whether to steer the AR guide arrow around an obstacle.
   */
  _analyzeLaneClearance(detections) {
    const lanes = { left: 0, center: 0, right: 0 };
    let topBlocker = null;
    let topBlockerScore = 0;

    for (const d of detections) {
      if (!d.isObstacle) continue;
      const boxW = d.nx2 - d.nx1;
      const boxH = d.ny2 - d.ny1;
      // Ignore small/far objects high in the frame
      if (d.ny2 < 0.42 || boxH < 0.14) continue;

      // Closer objects occupy more height and extend lower toward the bottom edge
      const proximity = Math.min(1, boxH * 1.15 + Math.max(0, d.ny2 - 0.55) * 0.9);

      const overlap = (a1, a2, b1, b2) => Math.max(0, Math.min(a2, b2) - Math.max(a1, b1));
      const leftOv = overlap(d.nx1, d.nx2, 0.0, 0.34) / Math.max(0.01, boxW);
      const centerOv = overlap(d.nx1, d.nx2, 0.34, 0.66) / Math.max(0.01, boxW);
      const rightOv = overlap(d.nx1, d.nx2, 0.66, 1.0) / Math.max(0.01, boxW);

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
        message: `🛑 ${cap} blocking path — tap Blocked to detour`,
        blockerLabel: topBlocker,
        lanes,
      };
    }

    if (lanes.left <= lanes.right) {
      return {
        status: 'steer-left',
        nudgeDeg: -28,
        message: `⚠️ ${cap} ahead — Bear Left ↖️`,
        blockerLabel: topBlocker,
        lanes,
      };
    }

    return {
      status: 'steer-right',
      nudgeDeg: 28,
      message: `⚠️ ${cap} ahead — Bear Right ↗️`,
      blockerLabel: topBlocker,
      lanes,
    };
  }

  /**
   * Draw sleek AR corner-bracket bounding boxes and a 3-lane radar indicator on the 2D canvas.
   */
  _drawOverlay() {
    const ctx = this.ctx;
    const w = window.innerWidth;
    const h = window.innerHeight;
    ctx.clearRect(0, 0, w, h);

    for (const d of this.detections) {
      const bw = d.sx2 - d.sx1;
      const bh = d.sy2 - d.sy1;
      if (bw < 10 || bh < 10) continue;

      const isCloseObstacle = d.isObstacle && d.ny2 >= 0.42 && bh / h >= 0.14;
      const color = isCloseObstacle ? '#ff4d6d' : '#38bdf8';

      // Corner bracket style (looks way cleaner in AR than heavy full rectangles)
      const corner = Math.min(18, bw * 0.25, bh * 0.25);
      ctx.strokeStyle = color;
      ctx.lineWidth = isCloseObstacle ? 2.6 : 1.6;
      ctx.beginPath();
      // Top-left
      ctx.moveTo(d.sx1, d.sy1 + corner);
      ctx.lineTo(d.sx1, d.sy1);
      ctx.lineTo(d.sx1 + corner, d.sy1);
      // Top-right
      ctx.moveTo(d.sx2 - corner, d.sy1);
      ctx.lineTo(d.sx2, d.sy1);
      ctx.lineTo(d.sx2, d.sy1 + corner);
      // Bottom-left
      ctx.moveTo(d.sx1, d.sy2 - corner);
      ctx.lineTo(d.sx1, d.sy2);
      ctx.lineTo(d.sx1 + corner, d.sy2);
      // Bottom-right
      ctx.moveTo(d.sx2 - corner, d.sy2);
      ctx.lineTo(d.sx2, d.sy2);
      ctx.lineTo(d.sx2, d.sy2 - corner);
      ctx.stroke();

      // Subtle translucent fill for immediate obstacles
      if (isCloseObstacle) {
        ctx.fillStyle = 'rgba(255, 77, 109, 0.12)';
        ctx.fillRect(d.sx1, d.sy1, bw, bh);
      }

      // Label tag
      const label = `${d.label} ${Math.round(d.score * 100)}%`;
      ctx.font = '700 11px -apple-system, BlinkMacSystemFont, sans-serif';
      const tw = ctx.measureText(label).width + 12;
      const ty = Math.max(18, d.sy1 - 4);
      ctx.fillStyle = isCloseObstacle ? 'rgba(255, 77, 109, 0.88)' : 'rgba(11, 18, 36, 0.78)';
      ctx.fillRect(d.sx1, ty - 16, tw, 17);
      ctx.fillStyle = '#fff';
      ctx.fillText(label, d.sx1 + 6, ty - 4);
    }

    // Draw subtle 3-lane clearance indicator bar near lower-center
    const barW = Math.min(210, w * 0.52);
    const segW = (barW - 8) / 3;
    const startX = (w - barW) / 2;
    const barY = h - 102;
    const laneKeys = ['left', 'center', 'right'];

    laneKeys.forEach((key, idx) => {
      const val = this.guidance.lanes[key] || 0;
      const x = startX + idx * (segW + 4);
      ctx.fillStyle =
        val >= 0.45
          ? 'rgba(255, 77, 109, 0.82)'
          : val >= 0.25
          ? 'rgba(255, 190, 11, 0.8)'
          : 'rgba(0, 245, 212, 0.55)';
      ctx.fillRect(x, barY, segW, 5);
    });
  }
}
