/**
 * classify.js — thin wrapper around TensorFlow.js MobileNet.
 *
 * Responsibilities:
 *  - load the model once, lazily, and report load state
 *  - classify an <img> element and return a normalised prediction list
 *  - never throw for a recoverable problem: the caller gets { ok, reason }
 *    so the UI can fall back to the manual chooser instead of dying.
 */
(function (global) {
  "use strict";

  const MODEL_URL = "https://storage.googleapis.com/tfjs-models/tfjs/mobilenet_v2_1.0_224/model.json";

  let model = null;
  let modelPromise = null;
  let state = "idle"; // idle | loading | ready | failed
  let failedReason = "";

  async function load() {
    if (state === "ready") return true;
    if (modelPromise) return modelPromise;

    state = "loading";
    modelPromise = (async () => {
      try {
        if (!global.tf || !global.mobilenet) {
          throw new Error("TensorFlow.js 또는 MobileNet 스크립트를 불러오지 못했습니다.");
        }
        await global.tf.ready();
        // Prefer the bundled weight source; fall back to the model URL.
        try {
          model = await global.mobilenet.load({ version: 2, alpha: 1.0 });
        } catch (err) {
          model = await global.mobilenet.load({ version: 2, alpha: 1.0, modelUrl: MODEL_URL });
        }
        if (!model || typeof model.classify !== "function") {
          throw new Error("분류기 인스턴스를 만들지 못했습니다.");
        }
        state = "ready";
        return true;
      } catch (err) {
        state = "failed";
        failedReason = err && err.message ? err.message : String(err);
        return false;
      }
    })();

    return modelPromise;
  }

  /**
   * @param {HTMLImageElement} img must be decoded (naturalWidth > 0)
   * @returns {Promise<{ok: boolean, predictions?: Array<{className: string, probability: number}>, reason?: string}>}
   */
  async function classify(img) {
    const ready = await load();
    if (!ready) return { ok: false, reason: failedReason || "모델을 불러오지 못했습니다." };

    try {
      const raw = await model.classify(img, 5);
      const predictions = raw.map((p) => ({
        className: String(p.className || "").split(",")[0].trim(),
        probability: Number(p.probability) || 0
      }));
      return { ok: true, predictions };
    } catch (err) {
      return { ok: false, reason: err && err.message ? err.message : String(err) };
    }
  }

  global.ReSortClassifier = {
    load,
    classify,
    get state() { return state; },
    get reason() { return failedReason; }
  };
})(window);
