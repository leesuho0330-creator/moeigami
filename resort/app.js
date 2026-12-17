/**
 * app.js — ReSort UI controller.
 *
 * Flow: pick image -> run on-device classifier -> map label to material rule ->
 * show bin + steps, with the evidence (top-5 predictions) and a manual
 * override whenever the model is not decisive.
 */
(function () {
  "use strict";

  const CONFIDENCE_THRESHOLD = 0.30;
  const STORE_KEY = "resort.log.v1";

  const $ = (id) => document.getElementById(id);

  const el = {
    drop: $("drop"),
    file: $("file"),
    pick: $("pick"),
    cam: $("cam"),
    stage: $("stage"),
    preview: $("preview"),
    result: $("result"),
    verdict: $("verdict"),
    status: $("status"),
    manual: $("manual"),
    manualChips: $("manualChips"),
    stats: $("stats"),
    loglist: $("loglist"),
    clearLog: $("clearLog")
  };

  let lastRecord = null; // { label, category, probability, source }

  /* ---------- history ---------- */

  function readLog() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function writeLog(entries) {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(entries.slice(0, 60)));
    } catch (_) {
      /* storage disabled — history is a convenience, not a requirement */
    }
  }

  function addEntry(entry) {
    const entries = readLog();
    entries.unshift(entry);
    writeLog(entries);
    renderLog();
  }

  function renderLog() {
    const entries = readLog();

    if (!entries.length) {
      el.loglist.innerHTML = '<li class="empty">아직 기록이 없습니다.</li>';
      el.stats.innerHTML = "";
      return;
    }

    const counts = {};
    entries.forEach((e) => { counts[e.bin] = (counts[e.bin] || 0) + 1; });
    el.stats.innerHTML = Object.keys(counts)
      .map((bin) => `<span class="stat">${counts[bin]}건 · <b>${escapeHtml(bin)}</b></span>`)
      .join("");

    el.loglist.innerHTML = entries
      .map((e) => {
        const when = new Date(e.at).toLocaleString("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
        return `<li><span>${escapeHtml(e.label)} → <b>${escapeHtml(e.bin)}</b></span><span class="when">${when}</span></li>`;
      })
      .join("");
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));
  }

  /* ---------- rendering ---------- */

  function renderStatus(text, busy) {
    el.status.textContent = text;
    el.status.classList.toggle("busy", Boolean(busy));
  }

  function renderVerdict({ category, bin, steps, label, note, confidence }) {
    const binInfo = window.ReSortRules.BINS[bin];
    const material = window.ReSortRules.MATERIALS[category];

    const conf = typeof confidence === "number"
      ? `<span class="verdict-material">신뢰도 ${(confidence * 100).toFixed(0)}% · ${escapeHtml(label)}</span>`
      : `<span class="verdict-material">직접 선택</span>`;

    el.verdict.innerHTML = `
      <div class="verdict" data-bin="${bin}">
        <span class="verdict-emoji" aria-hidden="true">${binInfo.emoji}</span>
        <div>
          <div class="verdict-bin">${escapeHtml(binInfo.label)}</div>
          <div class="verdict-material">${escapeHtml(material.label)} · ${escapeHtml(binInfo.hint)}</div>
          ${conf}
        </div>
      </div>
      ${note ? `<p class="manual-title">${escapeHtml(note)}</p>` : ""}
      <ul class="steps">${steps.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>
    `;
  }

  function renderPredictions(predictions) {
    if (!predictions || !predictions.length) return;
    const rows = predictions
      .map((p) => {
        const pct = Math.round(p.probability * 100);
        return `<tr>
          <td>${escapeHtml(p.className)}</td>
          <td style="width:52%"><div class="bar" style="width:${Math.max(2, pct)}%"></div></td>
          <td style="text-align:right">${pct}%</td>
        </tr>`;
      })
      .join("");
    el.verdict.insertAdjacentHTML(
      "beforeend",
      `<div class="preds"><table><thead><tr><th>상위 예측</th><th></th><th>확률</th></tr></thead><tbody>${rows}</tbody></table></div>`
    );
  }

  function renderManualChooser(suggested) {
    el.manualChips.innerHTML = window.ReSortRules.MANUAL_CHOICES
      .map((key) => {
        const label = window.ReSortRules.MATERIALS[key].label;
        const mark = key === suggested ? " ·추정" : "";
        return `<button type="button" class="chip" data-cat="${key}">${escapeHtml(label)}${mark}</button>`;
      })
      .join("");
    el.manual.hidden = false;
  }

  function hideManualChooser() {
    el.manual.hidden = true;
    el.manualChips.innerHTML = "";
  }

  /* ---------- decision ---------- */

  function decide(predictions) {
    const top = predictions[0];
    const { category, ambiguous } = window.ReSortRules.categoryFor(top.className);
    const confident = top.probability >= CONFIDENCE_THRESHOLD && !ambiguous;

    return { top, category, ambiguous, confident };
  }

  function applyVerdict(category, meta) {
    const material = window.ReSortRules.MATERIALS[category];
    renderVerdict({
      category,
      bin: material.bin,
      steps: material.steps,
      label: meta.label,
      note: meta.note,
      confidence: meta.confidence
    });

    lastRecord = {
      label: meta.label,
      category,
      bin: window.ReSortRules.BINS[material.bin].label,
      probability: meta.confidence
    };
  }

  async function handleImage(source, label) {
    el.stage.hidden = false;
    hideManualChooser();
    el.verdict.innerHTML = "";
    renderStatus("분석 중…", true);

    // Wait for decode so MobileNet sees real pixels.
    if (!source.complete) {
      await new Promise((resolve) => {
        source.onload = resolve;
        source.onerror = resolve;
      });
    }

    const outcome = await window.ReSortClassifier.classify(source);

    if (!outcome.ok) {
      renderStatus("모델을 불러오지 못했습니다. 재질을 직접 골라 주세요.");
      renderManualChooser("general");
      return;
    }

    const predictions = outcome.predictions.filter((p) => p.probability > 0.01);
    const { top, category, ambiguous, confident } = decide(predictions);

    renderStatus(confident ? "판정 완료" : "확신이 낮습니다 — 재질을 확인해 주세요");

    applyVerdict(category, {
      label: top.className,
      confidence: top.probability,
      note: ambiguous
        ? `'${top.className}'만으로는 재질을 확정할 수 없습니다. 아래에서 실제 재질을 골라 주세요.`
        : confident
          ? ""
          : `최상위 예측의 신뢰도가 ${(top.probability * 100).toFixed(0)}%로 낮습니다. 아래에서 재질을 확인해 주세요.`
    });

    renderPredictions(predictions);

    if (!confident) {
      renderManualChooser(category);
    } else {
      addEntry({
        label: top.className,
        bin: window.ReSortRules.BINS[window.ReSortRules.MATERIALS[category].bin].label,
        at: Date.now()
      });
    }
  }

  /* ---------- inputs ---------- */

  function loadFile(file) {
    if (!file || !file.type.startsWith("image/")) return;
    const url = URL.createObjectURL(file);
    el.preview.onload = () => URL.revokeObjectURL(url);
    el.preview.src = url;
    handleImage(el.preview, "파일");
  }

  el.pick.addEventListener("click", (event) => {
    event.stopPropagation();
    el.file.click();
  });

  el.drop.addEventListener("click", () => el.file.click());
  el.drop.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      el.file.click();
    }
  });
  el.file.addEventListener("change", () => loadFile(el.file.files && el.file.files[0]));

  ["dragenter", "dragover"].forEach((type) => {
    el.drop.addEventListener(type, (event) => {
      event.preventDefault();
      el.drop.classList.add("over");
    });
  });
  ["dragleave", "drop"].forEach((type) => {
    el.drop.addEventListener(type, (event) => {
      event.preventDefault();
      el.drop.classList.remove("over");
    });
  });
  el.drop.addEventListener("drop", (event) => {
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    loadFile(file);
  });

  el.cam.addEventListener("click", async (event) => {
    event.stopPropagation();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      const video = document.createElement("video");
      video.srcObject = stream;
      video.playsInline = true;
      await video.play();

      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth || 640;
      canvas.height = video.videoHeight || 480;
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      stream.getTracks().forEach((t) => t.stop());

      el.preview.src = canvas.toDataURL("image/jpeg", 0.9);
      handleImage(el.preview, "카메라");
    } catch (err) {
      renderStatus("카메라를 열 수 없습니다. 사진을 선택해 주세요.");
    }
  });

  el.manualChips.addEventListener("click", (event) => {
    const chip = event.target.closest(".chip");
    if (!chip) return;
    const category = chip.getAttribute("data-cat");
    applyVerdict(category, { label: "직접 선택", confidence: undefined, note: "" });
    renderStatus("직접 선택으로 판정했습니다.");
    hideManualChooser();
    addEntry({
      label: window.ReSortRules.MATERIALS[category].label,
      bin: window.ReSortRules.BINS[window.ReSortRules.MATERIALS[category].bin].label,
      at: Date.now()
    });
    if (lastRecord) lastRecord = null;
  });

  el.clearLog.addEventListener("click", () => {
    writeLog([]);
    renderLog();
  });

  /* ---------- boot ---------- */

  renderLog();
  renderStatus("모델 준비 중…", true);
  window.ReSortClassifier.load().then((ok) => {
    renderStatus(ok ? "준비 완료 — 사진을 넣어 주세요." : "모델을 불러오지 못했습니다. 직접 선택 모드로 동작합니다.");
    if (!ok) renderManualChooser("general");
  });
})();
