// bibo.run — Frame-Drop-Free Multi-Model YOLO Vision (Web Worker + Zero-Copy ImageBitmap)
// Offloads model download, preprocessing, ONNX Runtime Web (SIMD WASM), NMS, mask contour tracing,
// pose skeletons, and 3-lane clearance completely into `js/yolo-worker.js` so AR stays at 60 FPS.

import { getYoloStickerIcon } from './yolo-icons.js?v=71';

const WORKER_URL = new URL('./yolo-worker.js?v=69', import.meta.url);

export const YOLO_MODELS = [
  {
    id: 'v10n-fp32',
    shortName: 'v10n FP32',
    sizeLabel: '9.4M',
    tag: 'Objects',
    task: 'det-v10',
  },
  {
    id: 'v8n-pose',
    shortName: 'v8n-Pose',
    sizeLabel: '3.8M',
    tag: 'Skeleton',
    task: 'pose',
  },
];

// Standard 80 COCO class names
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

// 17-keypoint COCO human skeleton bone pairs
const POSE_EDGES = [
  [0, 1], [0, 2], [1, 3], [2, 4], // head
  [5, 6], [5, 11], [6, 12], [11, 12], // torso
  [5, 7], [7, 9], // left arm
  [6, 8], [8, 10], // right arm
  [11, 13], [13, 15], // left leg
  [12, 14], [14, 16], // right leg
];

function createClearGuidance() {
  return {
    status: 'clear', // 'clear' | 'steer-left' | 'steer-right' | 'stop'
    nudgeDeg: 0,
    message: '',
    blockerLabel: null,
    lanes: { left: 0, center: 0, right: 0 },
  };
}

export class YoloObstacleDetector {
  constructor(overlayCanvas, initialModelId = 'v10n-fp32') {
    this.overlayCanvas = overlayCanvas;
    this.ctx = overlayCanvas ? overlayCanvas.getContext('2d') : null;

    this.worker = null;
    this._ready = false;
    this.loading = false;
    this.enabled = false;
    this.runningInference = false;
    this.backend = 'wasm';

    const validModel = YOLO_MODELS.find((m) => m.id === initialModelId) || YOLO_MODELS[0];
    this.modelId = validModel.id;
    this.modelName = validModel.shortName;
    this.activeTask = validModel.task;
    this.hasSegmentation = validModel.task === 'seg';
    this.hasPose = validModel.task === 'pose';
    this.modelByteSize = 0;

    this.inputSize = 640;
    this._workerSupportsOffscreen = true;
    this._consecutiveErrors = 0;
    this.onResult = null;
    this.onError = null;

    // Adaptive pacing: leaves generous breathing room between background WASM inferences
    this.minIntervalMs = 180;
    this.maxIntervalMs = 950;
    this.intervalMs = 260;
    this.lastInferenceTime = 0;
    this.lastResultAt = 0;
    this.lastLatencyMs = 0;
    this.lastInferMs = 0;
    this.lastWorkerHeapBytes = 0;
    this.lastMaxScore = 0;
    this.lastTopLabel = '';
    this.lastAvgLuma = 0;

    // Live FPS / CPU / RAM telemetry trackers
    this._fpsWindowStart = performance.now();
    this._fpsFrameCount = 0;
    this._currentFps = 0;
    this._lastFrameStamp = performance.now();
    this._emaFrameDeltaMs = 16.67;
    this._emaMainWorkMs = 1.5;
    this._workerRuns = []; // [{ at, ms }] within rolling 2500ms window

    // Only created lazily if browser lacks OffscreenCanvas 2D in Worker
    this._fallbackCanvas = null;
    this._fallbackCtx = null;

    // Latest raw detections + smooth display boxes (dirty-flag redraw avoids 60fps canvas overdraw)
    this.detections = [];
    this._displayBoxes = [];
    this.guidance = createClearGuidance();
    this._overlayDirty = false;
    this._needsRedraw = false;
    this._lastDrawAt = performance.now();

    this._pendingInit = null;
    this._onProgress = null;

    this._onResize = () => this.resize();
    this.resize();
    window.addEventListener('resize', this._onResize);
  }

  resize() {
    if (!this.overlayCanvas || !this.ctx) return;
    // Use 1x DPR for the 2D HUD overlay: 4x fewer pixels to alpha-composite over WebGL + video!
    this.overlayCanvas.width = Math.max(1, Math.round(window.innerWidth));
    this.overlayCanvas.height = Math.max(1, Math.round(window.innerHeight));
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this._needsRedraw = true;
  }

  get isReady() {
    return this._ready;
  }

  /**
   * Call once per animation frame with the main-thread work duration (ms) to compute live FPS & CPU%.
   */
  recordFrameSample(workMs, now = performance.now()) {
    const delta = now - this._lastFrameStamp;
    this._lastFrameStamp = now;
    if (delta > 0 && delta < 250) {
      this._emaFrameDeltaMs = this._emaFrameDeltaMs * 0.9 + delta * 0.1;
    }
    if (typeof workMs === 'number' && workMs >= 0 && workMs < 250) {
      this._emaMainWorkMs = this._emaMainWorkMs * 0.88 + workMs * 0.12;
    }

    this._fpsFrameCount += 1;
    const elapsed = now - this._fpsWindowStart;
    if (elapsed >= 500) {
      this._currentFps = Math.round((this._fpsFrameCount * 1000) / elapsed);
      this._fpsFrameCount = 0;
      this._fpsWindowStart = now;
    }
  }

  /**
   * Return live FPS, CPU%, RAM MB, inference ms, Hz, and active model info for HUD comparison.
   */
  getPerfStats(now = performance.now()) {
    // Prune worker inference samples older than 2.5s
    const windowMs = 2500;
    const cutoff = now - windowMs;
    while (this._workerRuns.length > 0 && this._workerRuns[0].at < cutoff) {
      this._workerRuns.shift();
    }

    let workerBusyMs = 0;
    for (let i = 0; i < this._workerRuns.length; i++) {
      workerBusyMs += this._workerRuns[i].ms;
    }
    const workerCpuPct = this.enabled
      ? Math.min(100, Math.round((workerBusyMs / windowMs) * 100))
      : 0;
    const yoloHz = this.enabled
      ? Math.round((this._workerRuns.length / (windowMs / 1000)) * 10) / 10
      : 0;

    const mainCpuPct = Math.min(
      100,
      Math.round((this._emaMainWorkMs / Math.max(8, this._emaFrameDeltaMs)) * 100)
    );
    const cpuPct = Math.min(100, mainCpuPct + workerCpuPct);

    let mainHeapBytes = 0;
    let ramMeasured = false;
    try {
      if (performance && performance.memory && performance.memory.usedJSHeapSize) {
        mainHeapBytes = performance.memory.usedJSHeapSize;
        ramMeasured = true;
      }
    } catch {
      // Non-Chromium browsers do not expose performance.memory
    }

    const workerHeapBytes = this.worker ? this.lastWorkerHeapBytes || 0 : 0;
    const activeWasmEstBytes = this._ready && this.modelByteSize > 0 ? this.modelByteSize * 1.8 : 0;
    const totalRamBytes = mainHeapBytes + workerHeapBytes + activeWasmEstBytes;

    return {
      fps: this._currentFps,
      cpuPct,
      mainCpuPct,
      workerCpuPct,
      ramMb: totalRamBytes > 0 ? Math.round(totalRamBytes / 1048576) : 0,
      ramMeasured,
      modelMb: this.modelByteSize > 0 ? Math.round((this.modelByteSize / 1048576) * 10) / 10 : 0,
      latencyMs: this.enabled ? this.lastLatencyMs : 0,
      inferMs: this.enabled ? this.lastInferMs : 0,
      yoloHz,
      modelId: this.modelId,
      modelName: this.modelName,
      task: this.activeTask,
      cores: (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4,
    };
  }

  /**
   * Spawn the YOLO Web Worker and initialize the selected YOLO model off the main thread.
   */
  async load(onProgress = () => {}, modelId = this.modelId) {
    const valid = YOLO_MODELS.find((m) => m.id === modelId);
    const targetId = valid ? valid.id : this.modelId;

    if (this._ready && this.modelId === targetId) return true;
    if (this._pendingInit) {
      this._onProgress = onProgress;
      return this._pendingInit.promise;
    }

    if (typeof Worker === 'undefined') {
      throw new Error('Web Workers are not supported in this browser');
    }

    this.modelId = targetId;
    if (valid) {
      this.modelName = valid.shortName;
      this.activeTask = valid.task;
    }

    this.loading = true;
    this._ready = false;
    this.runningInference = false;
    this._workerRuns = [];
    this.lastLatencyMs = 0;
    this.lastInferMs = 0;
    this.detections = [];
    this._displayBoxes = [];
    this.guidance = createClearGuidance();
    this.clearOverlay();
    this._onProgress = onProgress;

    this._pendingInit = {};
    this._pendingInit.promise = new Promise((resolve, reject) => {
      this._pendingInit.resolve = resolve;
      this._pendingInit.reject = reject;
    });

    try {
      const hadWorker = Boolean(this.worker);
      this._spawnWorker();
      this.worker.postMessage({
        type: hadWorker ? 'switch-model' : 'init',
        modelId: targetId,
      });
      return await this._pendingInit.promise;
    } finally {
      this.loading = false;
      this._pendingInit = null;
    }
  }

  /**
   * Hot-switch to another YOLO model inside the existing Web Worker, releasing the old session first.
   */
  async switchModel(modelId, onProgress = () => {}) {
    return this.load(onProgress, modelId);
  }

  _spawnWorker() {
    if (this.worker) return;
    this.worker = new Worker(WORKER_URL);

    this.worker.onmessage = (event) => {
      const msg = event.data;
      if (!msg || !msg.type) return;

      if (msg.type === 'progress') {
        if (this._onProgress) {
          this._onProgress(msg.message || 'Loading YOLO…', msg.pct ?? 0);
        }
        return;
      }

      if (msg.type === 'ready') {
        this._ready = true;
        this.inputSize = msg.inputSize || 640;
        this.backend = msg.backend || 'wasm';
        this.modelId = msg.modelId || this.modelId;
        this.modelName = msg.modelName || this.modelName;
        this.activeTask = msg.task || this.activeTask;
        this.modelByteSize = msg.modelByteSize || 0;
        this.hasSegmentation = Boolean(msg.hasSegmentation);
        this.hasPose = Boolean(msg.hasPose);
        this._workerSupportsOffscreen = Boolean(msg.supportsOffscreen2d);
        if (typeof msg.workerHeapBytes === 'number') {
          this.lastWorkerHeapBytes = msg.workerHeapBytes;
        }
        if (this._onProgress) {
          this._onProgress(
            `${this.modelName} Ready (${this.backend.toUpperCase()} ${this.inputSize}px)`,
            100
          );
        }
        if (this._pendingInit) {
          this._pendingInit.resolve(true);
        }
        if (this.enabled) {
          this._needsRedraw = true;
        }
        return;
      }

      if (msg.type === 'result') {
        // Ignore stale results from a previous model during hot-switch
        if (this.loading || (msg.modelId && msg.modelId !== this.modelId)) {
          this.runningInference = false;
          return;
        }
        const now = performance.now();
        this.runningInference = false;
        this._consecutiveErrors = 0;
        this.lastLatencyMs = msg.latencyMs || 0;
        this.lastInferMs = msg.inferMs || this.lastLatencyMs;
        this.backend = msg.backend || this.backend;
        if (typeof msg.hasSegmentation === 'boolean') {
          this.hasSegmentation = msg.hasSegmentation;
        }
        if (typeof msg.hasPose === 'boolean') {
          this.hasPose = msg.hasPose;
        }
        if (typeof msg.modelByteSize === 'number' && msg.modelByteSize > 0) {
          this.modelByteSize = msg.modelByteSize;
        }
        if (typeof msg.workerHeapBytes === 'number') {
          this.lastWorkerHeapBytes = msg.workerHeapBytes;
        }
        this.lastMaxScore = msg.maxScore || 0;
        this.lastTopLabel = msg.topLabel || '';
        this.lastAvgLuma = typeof msg.avgLuma === 'number' ? msg.avgLuma : 0;
        this.lastResultAt = now;

        this._workerRuns.push({ at: now, ms: this.lastLatencyMs });

        // Adapt inference interval dynamically so background CPU never starves the 60 FPS AR loop
        const targetInterval = Math.round(this.lastLatencyMs * 1.45);
        this.intervalMs = Math.max(
          this.minIntervalMs,
          Math.min(this.maxIntervalMs, targetInterval)
        );

        if (!this.enabled) return;

        this.detections = Array.isArray(msg.detections) ? msg.detections : [];
        this.guidance = msg.guidance || createClearGuidance();
        this._syncDisplayBoxes(this.detections);
        this._needsRedraw = true;
        if (typeof this.onResult === 'function') {
          this.onResult({
            count: this.detections.length,
            latencyMs: this.lastLatencyMs,
            backend: this.backend,
            modelId: this.modelId,
          });
        }
        return;
      }

      if (msg.type === 'error') {
        if (msg.phase === 'init') {
          this._ready = false;
          this.terminateWorker();
          if (this._pendingInit) {
            this._pendingInit.reject(new Error(msg.message || 'YOLO init failed'));
          }
        } else {
          this.runningInference = false;
          this._consecutiveErrors += 1;
          console.warn('[YOLO] Worker inference error:', msg.message);
          if (this._consecutiveErrors >= 3 && typeof this.onError === 'function') {
            this.onError(msg.message || 'YOLO inference error');
            this._consecutiveErrors = 0;
          }
        }
      }
    };

    this.worker.onerror = (err) => {
      console.error('[YOLO] Worker error:', err);
      this.runningInference = false;
      if (this._pendingInit) {
        this._ready = false;
        this.terminateWorker();
        this._pendingInit.reject(new Error(err.message || 'YOLO worker crashed'));
      }
    };
  }

  terminateWorker() {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this._ready = false;
    this.runningInference = false;
    this.lastWorkerHeapBytes = 0;
    this.modelByteSize = 0;
    this._workerRuns = [];
  }

  dispose() {
    window.removeEventListener('resize', this._onResize);
    this.setEnabled(false);
    this.terminateWorker();
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    if (!this.enabled) {
      this.detections = [];
      this._displayBoxes = [];
      this._workerRuns = [];
      this.guidance = createClearGuidance();
      this._needsRedraw = false;
      this.clearOverlay();
    } else {
      this._needsRedraw = true;
    }
  }

  clearOverlay() {
    if (!this.ctx || !this._overlayDirty) return;
    this.ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    this._overlayDirty = false;
  }

  /**
   * Call once per 60 FPS animation frame.
   * Zero-copy async frame capture + worker inference keeps main-thread cost < 0.5 ms/frame.
   */
  tick(videoEl) {
    if (!this.enabled || !this._ready || this.loading || document.hidden) {
      this.clearOverlay();
      return this.guidance;
    }

    const now = performance.now();

    // Clear stale boxes if no fresh detections arrived for > 2.2s
    if (this.detections.length > 0 && now - this.lastResultAt > 2200) {
      this.detections = [];
      this._displayBoxes = [];
      this.guidance = createClearGuidance();
      this._needsRedraw = true;
    }

    // Only redraw the 2D canvas when new results arrive or boxes are actively interpolating
    if (this._needsRedraw) {
      this._drawOverlay(now);
    }

    if (
      this.runningInference ||
      now - this.lastInferenceTime < this.intervalMs ||
      !videoEl ||
      videoEl.readyState < 2 ||
      videoEl.videoWidth === 0 ||
      videoEl.videoHeight === 0
    ) {
      return this.guidance;
    }

    this.runningInference = true;
    this.lastInferenceTime = now;
    this._dispatchFrameToWorker(videoEl).catch((err) => {
      this.runningInference = false;
      console.warn('[YOLO] Frame dispatch error:', err);
    });

    return this.guidance;
  }

  async _dispatchFrameToWorker(videoEl) {
    if (!this.worker || !this._ready || this.loading) {
      this.runningInference = false;
      return;
    }

    const vw = videoEl.videoWidth;
    const vh = videoEl.videoHeight;
    const screenW = window.innerWidth;
    const screenH = window.innerHeight;
    const S = this.inputSize;

    // Fast path: plain async createImageBitmap + zero-copy transfer into Worker OffscreenCanvas
    if (this._workerSupportsOffscreen && typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(videoEl);

      if (!this.worker || !this.enabled || this.loading) {
        bitmap.close();
        this.runningInference = false;
        return;
      }

      this.worker.postMessage(
        {
          type: 'infer',
          bitmap,
          videoWidth: vw,
          videoHeight: vh,
          screenW,
          screenH,
        },
        [bitmap]
      );
      return;
    }

    // Fallback for older browsers lacking OffscreenCanvas 2D in Worker
    if (!this._fallbackCanvas || this._fallbackCanvas.width !== S) {
      this._fallbackCanvas = document.createElement('canvas');
      this._fallbackCanvas.width = S;
      this._fallbackCanvas.height = S;
      this._fallbackCtx = this._fallbackCanvas.getContext('2d', { willReadFrequently: true });
    }

    const scale = Math.min(S / vw, S / vh);
    const drawW = Math.round(vw * scale);
    const drawH = Math.round(vh * scale);
    const padX = Math.floor((S - drawW) / 2);
    const padY = Math.floor((S - drawH) / 2);

    this._fallbackCtx.fillStyle = '#727272';
    this._fallbackCtx.fillRect(0, 0, S, S);
    this._fallbackCtx.drawImage(videoEl, padX, padY, drawW, drawH);

    const imgData = this._fallbackCtx.getImageData(0, 0, S, S);
    const rgbaBuffer = imgData.data.buffer;

    this.worker.postMessage(
      {
        type: 'infer-rgba',
        rgbaBuffer,
        videoWidth: vw,
        videoHeight: vh,
        screenW,
        screenH,
        padX,
        padY,
        scale,
      },
      [rgbaBuffer]
    );
  }

  /**
   * Match newly inferred boxes to existing display boxes for buttery 60 FPS bracket interpolation.
   */
  _syncDisplayBoxes(nextDetections) {
    const prev = this._displayBoxes;
    const used = new Set();
    const updated = [];

    for (let i = 0; i < nextDetections.length; i++) {
      const d = nextDetections[i];
      const cx = (d.sx1 + d.sx2) * 0.5;
      const cy = (d.sy1 + d.sy2) * 0.5;

      let bestIdx = -1;
      let bestDistSq = 180 * 180;
      for (let j = 0; j < prev.length; j++) {
        if (used.has(j)) continue;
        const p = prev[j];
        if (p.label !== d.label) continue;
        const pcx = (p.sx1 + p.sx2) * 0.5;
        const pcy = (p.sy1 + p.sy2) * 0.5;
        const distSq = (cx - pcx) * (cx - pcx) + (cy - pcy) * (cy - pcy);
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          bestIdx = j;
        }
      }

      if (bestIdx >= 0) {
        used.add(bestIdx);
        const matched = prev[bestIdx];
        updated.push({
          ...d,
          sx1: matched.sx1,
          sy1: matched.sy1,
          sx2: matched.sx2,
          sy2: matched.sy2,
          tx1: d.sx1,
          ty1: d.sy1,
          tx2: d.sx2,
          ty2: d.sy2,
        });
      } else {
        updated.push({
          ...d,
          tx1: d.sx1,
          ty1: d.sy1,
          tx2: d.sx2,
          ty2: d.sy2,
        });
      }
    }

    this._displayBoxes = updated;
  }

  _traceSmoothContour(ctx, pts) {
    const n = pts.length >> 1;
    if (n < 3) return;
    const lastIdx = (n - 1) * 2;
    const startMidX = (pts[lastIdx] + pts[0]) * 0.5;
    const startMidY = (pts[lastIdx + 1] + pts[1]) * 0.5;
    ctx.moveTo(startMidX, startMidY);
    for (let p = 0; p < n; p++) {
      const idx = p * 2;
      const cx = pts[idx];
      const cy = pts[idx + 1];
      const nextIdx = p + 1 < n ? idx + 2 : 0;
      const midX = (cx + pts[nextIdx]) * 0.5;
      const midY = (cy + pts[nextIdx + 1]) * 0.5;
      ctx.quadraticCurveTo(cx, cy, midX, midY);
    }
    ctx.closePath();
  }

  _drawLabelWithSticker(ctx, d, anchorX, anchorY, color, isCloseObstacle, w, centerAnchor, customText = null) {
    const label = customText || `${d.label.toUpperCase()} ${Math.round(d.score * 100)}%`;
    const sticker = getYoloStickerIcon(d.classId, () => {
      if (this.enabled) this._needsRedraw = true;
    });

    const pillH = 22;
    const badgeR = 16;
    const iconSize = 26;
    const textW = ctx.measureText(label).width;
    const padLeft = sticker ? badgeR + 10 : 8;
    const pillW = textW + padLeft + 8;

    const minLeft = sticker ? badgeR + 4 : 4;
    const rawLx = centerAnchor ? anchorX - pillW * 0.5 : anchorX + (sticker ? badgeR * 0.55 : 0);
    const lx = Math.max(minLeft, Math.min(w - pillW - 4, rawLx));
    const ty = Math.max(badgeR * 2 + 4, anchorY - 4);
    const pillTop = ty - pillH;

    // Rounded ink-bordered label pill
    const r = 6;
    ctx.beginPath();
    ctx.moveTo(lx + r, pillTop);
    ctx.lineTo(lx + pillW - r, pillTop);
    ctx.quadraticCurveTo(lx + pillW, pillTop, lx + pillW, pillTop + r);
    ctx.lineTo(lx + pillW, pillTop + pillH - r);
    ctx.quadraticCurveTo(lx + pillW, pillTop + pillH, lx + pillW - r, pillTop + pillH);
    ctx.lineTo(lx + r, pillTop + pillH);
    ctx.quadraticCurveTo(lx, pillTop + pillH, lx, pillTop + pillH - r);
    ctx.lineTo(lx, pillTop + r);
    ctx.quadraticCurveTo(lx, pillTop, lx + r, pillTop);
    ctx.closePath();

    ctx.fillStyle = isCloseObstacle
      ? 'rgba(255, 77, 26, 0.95)'
      : d.isObstacle
        ? 'rgba(20, 25, 20, 0.90)'
        : 'rgba(11, 24, 28, 0.88)';
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = isCloseObstacle ? '#141914' : color;
    ctx.stroke();

    ctx.fillStyle = isCloseObstacle ? '#fff' : color;
    ctx.fillText(label, lx + padLeft, pillTop + 15);

    // Sunlit field-paper Bibo artwork sticker badge perched on the left of the pill!
    if (sticker) {
      const cx = lx + 2;
      const cy = pillTop + pillH * 0.5;
      ctx.beginPath();
      ctx.arc(cx, cy, badgeR, 0, Math.PI * 2);
      ctx.fillStyle = '#F4EEE2';
      ctx.fill();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = '#141914';
      ctx.stroke();

      ctx.drawImage(sticker, cx - iconSize * 0.5, cy - iconSize * 0.5, iconSize, iconSize);
    }
  }

  _drawPoseSkeleton(ctx, d, color, isCloseObstacle, w) {
    const kps = d.keypoints;
    const kpThresh = 0.3;

    // Draw anatomical bone connections with double-stroke neon glow
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let e = 0; e < POSE_EDGES.length; e++) {
      const [a, b] = POSE_EDGES[e];
      const ca = kps[a * 3 + 2];
      const cb = kps[b * 3 + 2];
      if (ca < kpThresh || cb < kpThresh) continue;
      ctx.moveTo(kps[a * 3], kps[a * 3 + 1]);
      ctx.lineTo(kps[b * 3], kps[b * 3 + 1]);
    }
    ctx.strokeStyle = isCloseObstacle ? 'rgba(255, 77, 26, 0.36)' : 'rgba(0, 229, 195, 0.34)';
    ctx.lineWidth = 6.5;
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.lineWidth = 2.8;
    ctx.stroke();

    // Draw glowing joint dots
    let topX = (d.sx1 + d.sx2) * 0.5;
    let topY = d.sy1;
    let foundTop = false;
    for (let k = 0; k < 17; k++) {
      const conf = kps[k * 3 + 2];
      if (conf < kpThresh) continue;
      const kx = kps[k * 3];
      const ky = kps[k * 3 + 1];
      if (!foundTop || ky < topY) {
        topX = kx;
        topY = ky;
        foundTop = true;
      }
      ctx.beginPath();
      ctx.arc(kx, ky, 4.0, 0, Math.PI * 2);
      ctx.fillStyle = '#141914';
      ctx.fill();
      ctx.lineWidth = 2.0;
      ctx.strokeStyle = color;
      ctx.stroke();
    }

    this._drawLabelWithSticker(
      ctx,
      d,
      topX,
      topY - 6,
      color,
      isCloseObstacle,
      w,
      true,
      `POSE ${Math.round(d.score * 100)}%`
    );
  }

  /**
   * Draw smooth silhouette outlines (Seg), human skeletons (Pose), or bounding boxes (Det),
   * plus a 3-lane clearance bar and a compact live inference telemetry tag.
   */
  _drawOverlay(now) {
    if (!this.ctx) return;

    const dt = Math.min(0.1, Math.max(0.001, (now - this._lastDrawAt) / 1000));
    this._lastDrawAt = now;

    const lanes = this.guidance.lanes || { left: 0, center: 0, right: 0 };
    const ctx = this.ctx;
    const w = window.innerWidth;
    const h = window.innerHeight;
    ctx.clearRect(0, 0, w, h);
    this._overlayDirty = true;

    const lerp = Math.min(1, dt * 14);
    let stillMoving = false;
    ctx.font = '700 11px "Space Mono", -apple-system, BlinkMacSystemFont, monospace';

    for (let i = 0; i < this._displayBoxes.length; i++) {
      const d = this._displayBoxes[i];
      const hasContours = Array.isArray(d.contours) && d.contours.length > 0;
      const hasKeypoints = Array.isArray(d.keypoints) && d.keypoints.length === 51;

      if (hasContours || hasKeypoints) {
        d.sx1 = d.tx1;
        d.sy1 = d.ty1;
        d.sx2 = d.tx2;
        d.sy2 = d.ty2;
      } else {
        const dx1 = d.tx1 - d.sx1;
        const dy1 = d.ty1 - d.sy1;
        const dx2 = d.tx2 - d.sx2;
        const dy2 = d.ty2 - d.sy2;
        if (Math.abs(dx1) > 0.6 || Math.abs(dy1) > 0.6 || Math.abs(dx2) > 0.6 || Math.abs(dy2) > 0.6) {
          d.sx1 += dx1 * lerp;
          d.sy1 += dy1 * lerp;
          d.sx2 += dx2 * lerp;
          d.sy2 += dy2 * lerp;
          stillMoving = true;
        } else {
          d.sx1 = d.tx1;
          d.sy1 = d.ty1;
          d.sx2 = d.tx2;
          d.sy2 = d.ty2;
        }
      }

      const bw = d.sx2 - d.sx1;
      const bh = d.sy2 - d.sy1;
      if (bw < 6 || bh < 6) continue;

      const isCloseObstacle = d.isObstacle && d.ny2 >= 0.42 && bh / Math.max(1, h) >= 0.14;
      const color = isCloseObstacle ? '#ff4d1a' : d.isObstacle ? '#f4b400' : '#00e5c3';

      if (hasKeypoints) {
        this._drawPoseSkeleton(ctx, d, color, isCloseObstacle, w);
      } else if (hasContours) {
        ctx.beginPath();
        for (let c = 0; c < d.contours.length; c++) {
          this._traceSmoothContour(ctx, d.contours[c]);
        }

        ctx.fillStyle = isCloseObstacle
          ? 'rgba(255, 77, 26, 0.22)'
          : d.isObstacle
            ? 'rgba(244, 180, 0, 0.14)'
            : 'rgba(0, 229, 195, 0.14)';
        ctx.fill('evenodd');

        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.strokeStyle = isCloseObstacle
          ? 'rgba(255, 77, 26, 0.36)'
          : d.isObstacle
            ? 'rgba(244, 180, 0, 0.30)'
            : 'rgba(0, 229, 195, 0.30)';
        ctx.lineWidth = isCloseObstacle ? 6.0 : 4.8;
        ctx.stroke();

        ctx.strokeStyle = color;
        ctx.lineWidth = isCloseObstacle ? 2.6 : 2.1;
        ctx.stroke();

        const ax = typeof d.anchorX === 'number' ? d.anchorX : (d.sx1 + d.sx2) * 0.5;
        const ay = typeof d.anchorY === 'number' ? d.anchorY : d.sy1;
        ctx.beginPath();
        ctx.arc(ax, ay, 3, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();

        this._drawLabelWithSticker(ctx, d, ax, ay - 4, color, isCloseObstacle, w, true);
      } else {
        ctx.fillStyle = isCloseObstacle
          ? 'rgba(255, 77, 26, 0.14)'
          : d.isObstacle
            ? 'rgba(244, 180, 0, 0.08)'
            : 'rgba(0, 229, 195, 0.08)';
        ctx.fillRect(d.sx1, d.sy1, bw, bh);

        ctx.strokeStyle = color;
        ctx.lineWidth = isCloseObstacle ? 2.6 : 2.0;
        ctx.strokeRect(d.sx1, d.sy1, bw, bh);

        const corner = Math.min(16, bw * 0.25, bh * 0.25);
        ctx.lineWidth = isCloseObstacle ? 3.4 : 2.8;
        ctx.beginPath();
        ctx.moveTo(d.sx1, d.sy1 + corner);
        ctx.lineTo(d.sx1, d.sy1);
        ctx.lineTo(d.sx1 + corner, d.sy1);
        ctx.moveTo(d.sx2 - corner, d.sy1);
        ctx.lineTo(d.sx2, d.sy1);
        ctx.lineTo(d.sx2, d.sy1 + corner);
        ctx.moveTo(d.sx1, d.sy2 - corner);
        ctx.lineTo(d.sx1, d.sy2);
        ctx.lineTo(d.sx1 + corner, d.sy2);
        ctx.moveTo(d.sx2 - corner, d.sy2);
        ctx.lineTo(d.sx2, d.sy2);
        ctx.lineTo(d.sx2, d.sy2 - corner);
        ctx.stroke();

        this._drawLabelWithSticker(ctx, d, d.sx1, d.sy1, color, isCloseObstacle, w, false);
      }
    }

    // Subtle 3-lane clearance bar + live YOLO telemetry above the bottom dock
    const barW = Math.min(220, w * 0.56);
    const segW = (barW - 8) / 3;
    const startX = (w - barW) * 0.5;
    const barY = h - 96;
    const laneKeys = ['left', 'center', 'right'];

    for (let idx = 0; idx < 3; idx++) {
      const val = lanes[laneKeys[idx]] || 0;
      const x = startX + idx * (segW + 4);
      ctx.fillStyle =
        val >= 0.45
          ? 'rgba(255, 77, 26, 0.9)'
          : val >= 0.25
            ? 'rgba(244, 180, 0, 0.88)'
            : 'rgba(0, 229, 195, 0.65)';
      ctx.fillRect(x, barY, segW, 5);
    }

    const maxPct = Math.round(this.lastMaxScore * 100);
    const diagExtra =
      this._displayBoxes.length === 0
        ? this.lastAvgLuma < 2 && this.lastResultAt > 0
          ? ' · CAM BLACK'
          : this.lastTopLabel
            ? ` · max:${this.lastTopLabel.toUpperCase()} ${maxPct}%`
            : ''
        : '';
    const statsTag = `${this.modelName.toUpperCase()} · ${this.lastLatencyMs || '…'}ms · ${this._displayBoxes.length} OBJ${diagExtra}`;
    ctx.font = '700 10px "Space Mono", -apple-system, BlinkMacSystemFont, monospace';
    const stW = ctx.measureText(statsTag).width + 14;
    const stX = (w - stW) * 0.5;
    const stY = barY - 8;
    ctx.fillStyle = 'rgba(20, 25, 20, 0.78)';
    ctx.fillRect(stX, stY - 14, stW, 16);
    ctx.fillStyle = '#00e5c3';
    ctx.fillText(statsTag, stX + 7, stY - 3);

    this._needsRedraw = stillMoving;
  }
}
