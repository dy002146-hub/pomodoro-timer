"use strict";

const STORAGE_KEY = "pomodoro-standalone:v1";
const PHASES = {
  focus: { label: "专注", icon: "🍅", color: "var(--focus)", settingKey: "focusMinutes" },
  short: { label: "短休息", icon: "☕", color: "var(--short)", settingKey: "shortMinutes" },
  long: { label: "长休息", icon: "🌿", color: "var(--long)", settingKey: "longMinutes" },
};
const PRESETS = {
  classic: { focusMinutes: 25, shortMinutes: 5, longMinutes: 15 },
  deep: { focusMinutes: 50, shortMinutes: 10, longMinutes: 20 },
  light: { focusMinutes: 15, shortMinutes: 3, longMinutes: 10 },
};
const DEFAULT_STATE = {
  settings: {
    focusMinutes: 25,
    shortMinutes: 5,
    longMinutes: 15,
    autoStart: false,
    soundEnabled: true,
    notificationsEnabled: false,
  },
  timer: {
    phase: "focus",
    status: "idle", // idle | running | paused
    endsAt: null,
    remainingMs: 25 * 60 * 1000,
    totalMs: 25 * 60 * 1000,
    cycle: 0,
    task: "",
  },
  history: [],
};

const elements = {
  taskInput: document.querySelector("#task-input"),
  phaseLabel: document.querySelector("#phase-label"),
  timeDisplay: document.querySelector("#time-display"),
  statusText: document.querySelector("#status-text"),
  cycleDots: document.querySelector("#cycle-dots"),
  ringProgress: document.querySelector("#ring-progress"),
  toggleButton: document.querySelector("#toggle-button"),
  resetButton: document.querySelector("#reset-button"),
  skipButton: document.querySelector("#skip-button"),
  presetButtons: [...document.querySelectorAll("[data-preset]")],
  phaseTabs: [...document.querySelectorAll("[data-phase-tab]")],
  focusMinutes: document.querySelector("#focus-minutes"),
  shortMinutes: document.querySelector("#short-minutes"),
  longMinutes: document.querySelector("#long-minutes"),
  autoStart: document.querySelector("#auto-start"),
  soundEnabled: document.querySelector("#sound-enabled"),
  notificationsEnabled: document.querySelector("#notifications-enabled"),
  notificationNote: document.querySelector("#notification-note"),
  settingsNote: document.querySelector("#settings-note"),
  todayCount: document.querySelector("#today-count"),
  todayMinutes: document.querySelector("#today-minutes"),
  totalCount: document.querySelector("#total-count"),
  weekChart: document.querySelector("#week-chart"),
  historyList: document.querySelector("#history-list"),
  historyEmpty: document.querySelector("#history-empty"),
  clearHistory: document.querySelector("#clear-history"),
};

const RING_RADIUS = 132;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
let state = loadState();
let audioContext = null;
let transientStatus = "";

function cloneDefaultState() {
  return JSON.parse(JSON.stringify(DEFAULT_STATE));
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function sanitizeState(raw) {
  const fallback = cloneDefaultState();
  if (!raw || typeof raw !== "object") return fallback;

  const settings = raw.settings && typeof raw.settings === "object" ? raw.settings : {};
  const timer = raw.timer && typeof raw.timer === "object" ? raw.timer : {};
  const phase = Object.prototype.hasOwnProperty.call(PHASES, timer.phase) ? timer.phase : "focus";
  const status = ["idle", "running", "paused"].includes(timer.status) ? timer.status : "idle";

  const clean = {
    settings: {
      focusMinutes: clampNumber(settings.focusMinutes, 1, 180, 25),
      shortMinutes: clampNumber(settings.shortMinutes, 1, 60, 5),
      longMinutes: clampNumber(settings.longMinutes, 1, 120, 15),
      autoStart: Boolean(settings.autoStart),
      soundEnabled: settings.soundEnabled !== false,
      notificationsEnabled: Boolean(settings.notificationsEnabled),
    },
    timer: {
      phase,
      status,
      endsAt: Number.isFinite(timer.endsAt) ? timer.endsAt : null,
      remainingMs: Number.isFinite(timer.remainingMs) ? Math.max(0, timer.remainingMs) : null,
      totalMs: Number.isFinite(timer.totalMs) && timer.totalMs > 0 ? timer.totalMs : null,
      cycle: clampNumber(timer.cycle, 0, 4, 0),
      task: typeof timer.task === "string" ? timer.task.slice(0, 80) : "",
    },
    history: Array.isArray(raw.history)
      ? raw.history.filter((item) => item && typeof item === "object" && PHASES[item.phase] && Number.isFinite(Date.parse(item.completedAt))).map((item) => ({
          id: typeof item.id === "string" ? item.id : createId(),
          phase: item.phase,
          task: typeof item.task === "string" ? item.task.slice(0, 80) : "",
          minutes: clampNumber(item.minutes, 1, 180, 1),
          completedAt: new Date(item.completedAt).toISOString(),
        }))
      : [],
  };

  const duration = phaseDurationMs(clean.settings, phase);
  if (!clean.timer.totalMs) clean.timer.totalMs = duration;
  if (clean.timer.remainingMs === null) clean.timer.remainingMs = clean.timer.totalMs;
  if (clean.timer.status === "running" && !clean.timer.endsAt) {
    clean.timer.status = "paused";
  }
  if (clean.timer.status !== "running") clean.timer.endsAt = null;
  return clean;
}

function loadState() {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return sanitizeState(saved ? JSON.parse(saved) : null);
  } catch (error) {
    console.warn("无法读取 localStorage，将使用默认设置。", error);
    return cloneDefaultState();
  }
}

function saveState() {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    console.warn("无法保存到 localStorage。", error);
    elements.settingsNote.textContent = "浏览器未能保存设置";
  }
}

function createId() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function phaseDurationMs(settings, phase) {
  return settings[PHASES[phase].settingKey] * 60 * 1000;
}

function currentRemainingMs(now = Date.now()) {
  if (state.timer.status === "running" && state.timer.endsAt) {
    return Math.max(0, state.timer.endsAt - now);
  }
  return Math.max(0, state.timer.remainingMs);
}

function formatTime(milliseconds) {
  const totalSeconds = Math.ceil(milliseconds / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

function localDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function setPhase(phase, status = "idle") {
  const duration = phaseDurationMs(state.settings, phase);
  state.timer.phase = phase;
  state.timer.status = status;
  state.timer.totalMs = duration;
  state.timer.remainingMs = duration;
  state.timer.endsAt = status === "running" ? Date.now() + duration : null;
}

function nextPhaseAfter(completedPhase) {
  if (completedPhase === "focus") {
    state.timer.cycle = Math.min(4, state.timer.cycle + 1);
    return state.timer.cycle >= 4 ? "long" : "short";
  }
  if (completedPhase === "long") {
    state.timer.cycle = 0;
  }
  return "focus";
}

function recordCompletion(phase, completedAt = new Date()) {
  state.history.push({
    id: createId(),
    phase,
    task: state.timer.task.trim(),
    minutes: state.settings[PHASES[phase].settingKey],
    completedAt: completedAt.toISOString(),
  });
}

function completeCurrentPhase({ restored = false, completedAt = new Date() } = {}) {
  const completedPhase = state.timer.phase;
  recordCompletion(completedPhase, completedAt);
  const nextPhase = nextPhaseAfter(completedPhase);
  const shouldAutoStart = !restored && state.settings.autoStart;
  setPhase(nextPhase, shouldAutoStart ? "running" : "idle");

  if (restored) {
    transientStatus = `上次的${PHASES[completedPhase].label}已完成，已切换到${PHASES[nextPhase].label}`;
  } else {
    transientStatus = shouldAutoStart
      ? `${PHASES[completedPhase].label}完成，自动开始${PHASES[nextPhase].label}`
      : `${PHASES[completedPhase].label}完成，接下来是${PHASES[nextPhase].label}`;
    announceCompletion(completedPhase, nextPhase);
  }

  saveState();
  renderAll();
}

function announceCompletion(completedPhase, nextPhase) {
  if (state.settings.soundEnabled) playChime(completedPhase);
  if ("vibrate" in navigator) navigator.vibrate([180, 90, 180]);

  if (
    state.settings.notificationsEnabled &&
    "Notification" in window &&
    Notification.permission === "granted"
  ) {
    const task = state.timer.task.trim();
    new Notification(`${PHASES[completedPhase].label}完成`, {
      body: task
        ? `「${task}」已完成，接下来是${PHASES[nextPhase].label}。`
        : `接下来是${PHASES[nextPhase].label}。`,
      icon: "favicon.svg",
      tag: "pomodoro-timer",
    });
  }
}

function ensureAudioContext() {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return null;
  if (!audioContext) audioContext = new AudioContextClass();
  if (audioContext.state === "suspended") {
    audioContext.resume().catch(() => {});
  }
  return audioContext;
}

function playChime(completedPhase) {
  const context = ensureAudioContext();
  if (!context) return;

  const notes = completedPhase === "focus" ? [880, 1174.66, 1567.98] : [659.25, 880];
  notes.forEach((frequency, index) => {
    const start = context.currentTime + index * 0.18;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(frequency, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.22, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.42);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + 0.45);
  });
}

function startOrResume() {
  ensureAudioContext();
  transientStatus = "";
  if (state.timer.remainingMs <= 0) {
    setPhase(state.timer.phase, "idle");
  }
  state.timer.status = "running";
  state.timer.endsAt = Date.now() + state.timer.remainingMs;
  saveState();
  renderAll();
}

function pauseTimer() {
  state.timer.remainingMs = currentRemainingMs();
  state.timer.status = "paused";
  state.timer.endsAt = null;
  transientStatus = "已暂停，休息一下再继续";
  saveState();
  renderAll();
}

function resetTimer() {
  transientStatus = "";
  setPhase(state.timer.phase, "idle");
  saveState();
  renderAll();
}

function skipPhase() {
  const wasRunning = state.timer.status === "running";
  const skippedPhase = state.timer.phase;
  const nextPhase = nextPhaseAfter(skippedPhase);
  transientStatus = `已跳过${PHASES[skippedPhase].label}，进入${PHASES[nextPhase].label}`;
  setPhase(nextPhase, wasRunning ? "running" : "idle");
  saveState();
  renderAll();
}

function tick() {
  if (state.timer.status !== "running") return;
  const remaining = currentRemainingMs();
  if (remaining <= 0) {
    completeCurrentPhase();
    return;
  }
  state.timer.remainingMs = remaining;
  renderTimer();
}

function renderTimer() {
  const phase = state.timer.phase;
  const phaseInfo = PHASES[phase];
  const remaining = currentRemainingMs();
  const total = Math.max(1, state.timer.totalMs);
  const elapsedRatio = Math.min(1, Math.max(0, 1 - remaining / total));

  document.documentElement.style.setProperty("--phase-color", phaseInfo.color);
  elements.phaseLabel.textContent = phaseInfo.label;
  elements.timeDisplay.textContent = formatTime(remaining);
  elements.ringProgress.style.strokeDasharray = String(RING_CIRCUMFERENCE);
  elements.ringProgress.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - elapsedRatio));

  elements.phaseTabs.forEach((tab) => {
    tab.setAttribute("aria-selected", String(tab.dataset.phaseTab === phase));
  });

  elements.cycleDots.replaceChildren(
    ...Array.from({ length: 4 }, (_, index) => {
      const dot = document.createElement("span");
      dot.className = `cycle-dot${index < state.timer.cycle ? " filled" : ""}`;
      return dot;
    }),
  );

  if (state.timer.status === "running") {
    elements.toggleButton.textContent = "暂停";
    elements.statusText.textContent = transientStatus || (phase === "focus" ? "专注中，手机先放一边" : "好好休息，活动一下肩颈");
  } else if (state.timer.status === "paused") {
    elements.toggleButton.textContent = "继续";
    elements.statusText.textContent = transientStatus || "已暂停";
  } else {
    elements.toggleButton.textContent = phase === "focus" ? "开始专注" : `开始${phaseInfo.label}`;
    elements.statusText.textContent = transientStatus || (phase === "focus" ? "准备好了就开始" : "休息时间到了");
  }

  document.title = state.timer.status === "running"
    ? `${formatTime(remaining)} · ${phaseInfo.label} | 番茄钟`
    : "番茄钟 · Pomodoro Timer";
}

function renderSettings() {
  elements.taskInput.value = state.timer.task;
  elements.focusMinutes.value = state.settings.focusMinutes;
  elements.shortMinutes.value = state.settings.shortMinutes;
  elements.longMinutes.value = state.settings.longMinutes;
  elements.autoStart.checked = state.settings.autoStart;
  elements.soundEnabled.checked = state.settings.soundEnabled;
  elements.notificationsEnabled.checked = state.settings.notificationsEnabled;

  elements.presetButtons.forEach((button) => {
    const preset = PRESETS[button.dataset.preset];
    const active = preset &&
      preset.focusMinutes === state.settings.focusMinutes &&
      preset.shortMinutes === state.settings.shortMinutes &&
      preset.longMinutes === state.settings.longMinutes;
    button.classList.toggle("active", Boolean(active));
    button.setAttribute("aria-pressed", String(Boolean(active)));
  });

  if (!("Notification" in window)) {
    elements.notificationNote.textContent = "当前浏览器不支持桌面通知";
    elements.notificationsEnabled.disabled = true;
  } else if (Notification.permission === "denied") {
    elements.notificationNote.textContent = "通知已被浏览器拒绝，可在浏览器站点设置中重新允许";
  } else if (Notification.permission === "granted") {
    elements.notificationNote.textContent = "已获得通知权限";
  } else {
    elements.notificationNote.textContent = "开启时浏览器会请求通知权限";
  }
}

function renderStatsAndHistory() {
  const todayKey = localDateKey(new Date());
  const focusHistory = state.history.filter((item) => item.phase === "focus");
  const todayFocus = focusHistory.filter((item) => localDateKey(new Date(item.completedAt)) === todayKey);

  elements.todayCount.textContent = String(todayFocus.length);
  elements.todayMinutes.textContent = String(todayFocus.reduce((sum, item) => sum + item.minutes, 0));
  elements.totalCount.textContent = String(focusHistory.length);

  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() - (6 - index));
    const key = localDateKey(date);
    return {
      date,
      count: focusHistory.filter((item) => localDateKey(new Date(item.completedAt)) === key).length,
    };
  });
  const maxCount = Math.max(1, ...days.map((day) => day.count));
  const weekday = new Intl.DateTimeFormat("zh-CN", { weekday: "short" });

  elements.weekChart.replaceChildren(
    ...days.map(({ date, count }) => {
      const wrapper = document.createElement("div");
      wrapper.className = "chart-day";
      wrapper.title = `${date.getMonth() + 1}月${date.getDate()}日：完成 ${count} 次专注`;

      const track = document.createElement("div");
      track.className = "chart-bar-track";
      const bar = document.createElement("div");
      bar.className = "chart-bar";
      bar.style.height = `${Math.max(4, (count / maxCount) * 100)}%`;
      track.append(bar);

      const countLabel = document.createElement("div");
      countLabel.className = "chart-count";
      countLabel.textContent = String(count);

      const dayLabel = document.createElement("div");
      dayLabel.className = "chart-label";
      dayLabel.textContent = localDateKey(date) === todayKey ? "今天" : weekday.format(date).replace("周", "");

      wrapper.append(track, countLabel, dayLabel);
      return wrapper;
    }),
  );

  const sortedHistory = [...state.history].sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt));
  elements.historyEmpty.hidden = sortedHistory.length > 0;
  elements.clearHistory.disabled = sortedHistory.length === 0;

  const dateTimeFormat = new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  elements.historyList.replaceChildren(
    ...sortedHistory.map((item) => {
      const row = document.createElement("article");
      row.className = "history-item";

      const icon = document.createElement("div");
      icon.className = "history-icon";
      icon.textContent = PHASES[item.phase].icon;
      icon.setAttribute("aria-hidden", "true");

      const main = document.createElement("div");
      main.className = "history-main";
      const title = document.createElement("div");
      title.className = "history-title";
      title.textContent = item.phase === "focus"
        ? (item.task || "未命名任务")
        : PHASES[item.phase].label;
      const meta = document.createElement("div");
      meta.className = "history-meta";
      meta.textContent = `${PHASES[item.phase].label} · ${item.minutes} 分钟 · ${dateTimeFormat.format(new Date(item.completedAt))}`;
      main.append(title, meta);

      const deleteButton = document.createElement("button");
      deleteButton.className = "delete-history";
      deleteButton.type = "button";
      deleteButton.textContent = "删除";
      deleteButton.setAttribute("aria-label", `删除这条${PHASES[item.phase].label}记录`);
      deleteButton.addEventListener("click", () => {
        state.history = state.history.filter((record) => record.id !== item.id);
        saveState();
        renderStatsAndHistory();
      });

      row.append(icon, main, deleteButton);
      return row;
    }),
  );
}

function renderAll() {
  renderSettings();
  renderTimer();
  renderStatsAndHistory();
}

function applyDurationSettings(nextSettings) {
  state.settings = { ...state.settings, ...nextSettings };
  if (state.timer.status === "idle") {
    setPhase(state.timer.phase, "idle");
    elements.settingsNote.textContent = "修改后自动保存";
  } else {
    elements.settingsNote.textContent = "新时长将在下一阶段生效";
  }
  saveState();
  renderAll();
}

function bindEvents() {
  elements.toggleButton.addEventListener("click", () => {
    if (state.timer.status === "running") pauseTimer();
    else startOrResume();
  });
  elements.resetButton.addEventListener("click", resetTimer);
  elements.skipButton.addEventListener("click", skipPhase);

  elements.taskInput.addEventListener("input", () => {
    state.timer.task = elements.taskInput.value.slice(0, 80);
    saveState();
  });

  elements.presetButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const preset = PRESETS[button.dataset.preset];
      if (preset) applyDurationSettings(preset);
    });
  });

  const durationInputs = [
    [elements.focusMinutes, "focusMinutes", 1, 180],
    [elements.shortMinutes, "shortMinutes", 1, 60],
    [elements.longMinutes, "longMinutes", 1, 120],
  ];
  durationInputs.forEach(([input, key, min, max]) => {
    input.addEventListener("change", () => {
      applyDurationSettings({ [key]: clampNumber(input.value, min, max, state.settings[key]) });
    });
  });

  elements.autoStart.addEventListener("change", () => {
    state.settings.autoStart = elements.autoStart.checked;
    saveState();
    renderSettings();
  });

  elements.soundEnabled.addEventListener("change", () => {
    state.settings.soundEnabled = elements.soundEnabled.checked;
    if (state.settings.soundEnabled) ensureAudioContext();
    saveState();
    renderSettings();
  });

  elements.notificationsEnabled.addEventListener("change", async () => {
    if (!elements.notificationsEnabled.checked) {
      state.settings.notificationsEnabled = false;
      saveState();
      renderSettings();
      return;
    }

    if (!("Notification" in window)) {
      state.settings.notificationsEnabled = false;
      saveState();
      renderSettings();
      return;
    }

    let permission = Notification.permission;
    if (permission === "default") {
      permission = await Notification.requestPermission();
    }
    state.settings.notificationsEnabled = permission === "granted";
    saveState();
    renderSettings();
  });

  elements.clearHistory.addEventListener("click", () => {
    if (state.history.length === 0) return;
    if (!window.confirm("确定要清空全部完成记录吗？此操作无法撤销。")) return;
    state.history = [];
    saveState();
    renderStatsAndHistory();
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) tick();
  });
  window.addEventListener("beforeunload", saveState);
}

function restoreTimer() {
  if (state.timer.status === "running" && state.timer.endsAt && state.timer.endsAt <= Date.now()) {
    completeCurrentPhase({ restored: true, completedAt: new Date(state.timer.endsAt) });
    return true;
  }
  if (state.timer.status === "running") {
    state.timer.remainingMs = currentRemainingMs();
    transientStatus = "已恢复上次的计时";
  }
  return false;
}

bindEvents();
if (!restoreTimer()) {
  renderAll();
}
window.setInterval(tick, 250);
