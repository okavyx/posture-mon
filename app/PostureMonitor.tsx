"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import PoseWorker from "../lib/pose-worker?worker";
import { validateMp3File } from "../lib/alert-audio";
import {
  emptyCalibrationSummary,
  mergeCalibrationSummaries,
  parseCalibration,
  serialiseCalibration,
  summariseCalibration,
  type CalibrationPose,
  type CalibrationSample,
  type CalibrationSummary,
} from "../lib/calibration";
import {
  advanceTracker,
  createTrackerState,
  evaluatePosture,
  type DetectedHand,
  type Landmark,
  type PostureEvaluation,
  type TrackerPhase,
} from "../lib/posture";
import {
  appendSensorLogEntry,
  createSensorLogEntry,
  createSensorLogExport,
  SENSOR_LOG_SAMPLE_INTERVAL_MS,
  type SensorLogEntry,
} from "../lib/sensor-log";

type MonitorMode = "idle" | "loading" | "active" | "error";
type AlertMode = "beep" | "voice" | "mp3";
type VoiceStatus = "checking" | "unconfigured" | "ready" | "loading" | "error";
type CalibrationPhase = "idle" | "positioning" | "capture";

interface VoiceOption {
  id: string;
  name: string;
  category: string;
  labels: Record<string, string>;
}

type WorkerResponse =
  | { type: "ready" }
  | { type: "result"; landmarks: Landmark[] | null; hands: DetectedHand[]; timestamp: number }
  | { type: "error"; code: string; detail?: string };

const FRAME_INTERVAL_MS = 125;
const CAMERA_REQUEST_TIMEOUT_MS = 30_000;
const WORKER_START_TIMEOUT_MS = 30_000;
const PREFERENCES_KEY = "posture-monitor.preferences.v2";
const CALIBRATION_KEY = "posture-monitor.calibration.v1";
const CALIBRATION_CAPTURE_MS = 4_000;
const CALIBRATION_SEQUENCE: Array<{ pose: CalibrationPose; title: string; instruction: string }> = [
  { pose: "neutral", title: "Neutral posture", instruction: "Sit normally with both hands away from your face." },
  { pose: "left", title: "Left hand supporting chin", instruction: "Use your anatomical left hand and keep the whole elbow in frame." },
  { pose: "right", title: "Right hand supporting chin", instruction: "Use your anatomical right hand and keep the whole elbow in frame." },
];
const DEFAULT_MESSAGE = "Get off your elbow.";
const DEFAULT_EVALUATION: PostureEvaluation = {
  detected: false,
  score: 0,
  side: null,
  handNearFace: false,
  armFolded: false,
  elbowBelowHand: false,
  handsTracked: 0,
  sides: {
    left: { side: "left", score: 0, handNearFace: false, armFolded: false, elbowBelowHand: false, handDistance: null, elbowAngle: null, elbowDrop: null, landmarkConfidence: 0 },
    right: { side: "right", score: 0, handNearFace: false, armFolded: false, elbowBelowHand: false, handDistance: null, elbowAngle: null, elbowDrop: null, landmarkConfidence: 0 },
  },
};

function emptyCalibrationSamples(): Record<CalibrationPose, CalibrationSample[]> {
  return { neutral: [], left: [], right: [] };
}

function cloneCalibrationSamples(
  samples: Record<CalibrationPose, CalibrationSample[]>,
): Record<CalibrationPose, CalibrationSample[]> {
  return { neutral: [...samples.neutral], left: [...samples.left], right: [...samples.right] };
}

function calibrationPoseIsValid(summary: CalibrationSummary, pose: CalibrationPose): boolean {
  if (pose === "neutral") {
    return summary.neutral.left.samples >= 4 &&
      Math.max(summary.neutral.left.confidence, summary.neutral.right.confidence) >= 0.4;
  }
  const target = summary[pose][pose];
  const neutral = summary.neutral[pose];
  const hasNeutral = neutral.samples >= 4;
  const scoreLift = target.score - neutral.score;
  return target.samples >= 4 && target.confidence >= 0.45 && target.score >= 0.55 &&
    (!hasNeutral || scoreLift >= 0.16);
}

function deriveCalibrationThresholds(
  summary: CalibrationSummary,
): Partial<Record<"left" | "right", number>> {
  return Object.fromEntries((["left", "right"] as const).flatMap((side) => {
    if (!calibrationPoseIsValid(summary, side)) return [];
    const targetScore = summary[side][side].score;
    const neutralScore = summary.neutral[side].score;
    const threshold = Math.min(0.8, Math.max(0.42, neutralScore + (targetScore - neutralScore) * 0.55));
    return [[side, threshold]];
  }));
}

function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function formatDiagnostic(value: number | null, suffix = ""): string {
  return value === null ? "—" : `${value.toFixed(2)}${suffix}`;
}

function drawOverlay(
  canvas: HTMLCanvasElement | null,
  landmarks: Landmark[] | null,
  hands: DetectedHand[],
  evaluation: PostureEvaluation,
) {
  if (!canvas) return;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.clearRect(0, 0, canvas.width, canvas.height);
  if (!landmarks || landmarks.length < 23) return;

  const active = evaluation.detected;
  const activeColour = "#E5B103";
  const idleColour = "#F8F9FB";
  const face = {
    x: ((landmarks[9]?.x ?? 0) + (landmarks[10]?.x ?? 0)) / 2,
    y: ((landmarks[9]?.y ?? 0) + (landmarks[10]?.y ?? 0)) / 2,
  };
  const arms: Array<{ side: "left" | "right"; indexes: number[] }> = [
    { side: "left", indexes: [11, 13, 15] },
    { side: "right", indexes: [12, 14, 16] },
  ];
  const handConnections = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16],
    [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
  ];

  context.lineCap = "round";
  context.lineJoin = "round";
  context.lineWidth = Math.max(4, canvas.width / 180);
  arms.forEach(({ side, indexes }) => {
    const colour = active && evaluation.side === side ? activeColour : idleColour;
    const points = indexes.map((index) => landmarks[index]).filter(Boolean);
    context.globalAlpha = evaluation.sides[side].landmarkConfidence >= 0.35 ? 0.9 : 0.28;
    context.strokeStyle = colour;
    context.fillStyle = colour;
    context.shadowColor = colour;
    context.shadowBlur = active && evaluation.side === side ? 12 : 5;
    context.beginPath();
    points.forEach((point, index) => {
      const x = point.x * canvas.width;
      const y = point.y * canvas.height;
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });
    context.stroke();
    points.forEach((point) => {
      context.beginPath();
      context.arc(point.x * canvas.width, point.y * canvas.height, 5, 0, Math.PI * 2);
      context.fill();
    });
  });

  context.globalAlpha = 1;
  context.strokeStyle = active ? activeColour : idleColour;
  context.fillStyle = active ? activeColour : idleColour;
  context.shadowColor = active ? activeColour : idleColour;
  context.shadowBlur = active ? 10 : 5;
  hands.forEach((hand) => {
    handConnections.forEach(([from, to]) => {
      const first = hand.landmarks[from];
      const second = hand.landmarks[to];
      if (!first || !second) return;
      context.beginPath();
      context.moveTo(first.x * canvas.width, first.y * canvas.height);
      context.lineTo(second.x * canvas.width, second.y * canvas.height);
      context.stroke();
    });
    hand.landmarks.forEach((point) => {
      context.beginPath();
      context.arc(point.x * canvas.width, point.y * canvas.height, 3.2, 0, Math.PI * 2);
      context.fill();
    });
  });

  context.beginPath();
  context.arc(face.x * canvas.width, face.y * canvas.height, 6, 0, Math.PI * 2);
  context.fill();
  context.shadowBlur = 0;
  context.globalAlpha = 1;
}

async function requestCamera(): Promise<MediaStream> {
  let timedOut = false;
  let timeoutId: number | null = null;
  const mediaPromise = navigator.mediaDevices
    .getUserMedia({
      audio: false,
      video: {
        facingMode: "user",
        width: { ideal: 960 },
        height: { ideal: 540 },
        frameRate: { ideal: 15, max: 24 },
      },
    })
    .then((stream) => {
      if (timedOut) {
        stream.getTracks().forEach((track) => track.stop());
        throw new Error("camera-timeout");
      }
      return stream;
    });

  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = window.setTimeout(() => {
      timedOut = true;
      reject(new Error("camera-timeout"));
    }, CAMERA_REQUEST_TIMEOUT_MS);
  });

  try {
    return await Promise.race([mediaPromise, timeoutPromise]);
  } finally {
    if (timeoutId !== null) window.clearTimeout(timeoutId);
  }
}

function describeCameraError(error: unknown): string {
  if (!navigator.mediaDevices?.getUserMedia) {
    return "This browser cannot access a webcam here. Open the app on localhost or over HTTPS in a current browser.";
  }
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    return "Camera access was blocked. Allow camera access in the browser, then try again.";
  }
  if (error instanceof DOMException && error.name === "NotFoundError") {
    return "No available webcam was found. Connect one or close another app that is using it.";
  }
  if (error instanceof DOMException && error.name === "NotReadableError") {
    return "The webcam is unavailable or already in use. Close any other camera app, then try again.";
  }
  if (error instanceof Error && error.message === "camera-timeout") {
    return "The camera request timed out. Check the browser permission prompt, then try again.";
  }
  return "The monitor could not start. Stop any other app using the camera, then try again.";
}

function describeStartError(error: unknown): string {
  if (
    error instanceof Error &&
    ["model-timeout", "model-failed", "inference-failed", "not-ready"].includes(error.message)
  ) {
    return "The on-device pose model could not start. Reload the page or try a current version of Chrome or Edge.";
  }
  return describeCameraError(error);
}

function safeErrorCode(error: unknown): string {
  if (error instanceof DOMException) return error.name;
  if (!(error instanceof Error)) return "unknown";
  const allowedCodes = [
    "camera-timeout",
    "camera-unavailable",
    "video-unavailable",
    "model-timeout",
    "model-failed",
    "inference-failed",
    "not-ready",
  ];
  return allowedCodes.includes(error.message) ? error.message : "unknown";
}

function statusCopy(mode: MonitorMode, phase: TrackerPhase) {
  if (mode === "idle") return { eyebrow: "Camera off", title: "Ready when you are", detail: "Nothing is recorded or sent anywhere." };
  if (mode === "loading") return { eyebrow: "Starting privately", title: "Loading the on-device model", detail: "Your first start may take a few seconds." };
  if (mode === "error") return { eyebrow: "Needs attention", title: "Monitoring stopped", detail: "Review the message below and try again." };
  if (phase === "alert") return { eyebrow: "Posture detected", title: "Head up!", detail: "Drop your hand, roll your shoulders, and reset." };
  if (phase === "holding") return { eyebrow: "Checking posture", title: "Is your chin in your hand?", detail: "Move naturally and the timer will clear." };
  if (phase === "cooldown") return { eyebrow: "Alert cooldown", title: "Giving you a moment", detail: "Monitoring will resume shortly without repeating the alert." };
  return { eyebrow: "Monitoring locally", title: "Posture looks good", detail: "The camera feed stays on this device." };
}

async function responseError(response: Response): Promise<string> {
  try {
    const payload = await response.json() as { error?: unknown };
    if (typeof payload.error === "string") return payload.error;
  } catch {
    // The caller receives a stable fallback message.
  }
  return "The alert audio could not be prepared.";
}

export function PostureMonitor() {
  const [mode, setMode] = useState<MonitorMode>("idle");
  const [phase, setPhase] = useState<TrackerPhase>("watching");
  const [progress, setProgress] = useState(0);
  const [evaluation, setEvaluation] = useState(DEFAULT_EVALUATION);
  const [errorMessage, setErrorMessage] = useState("");
  const [sensitivity, setSensitivity] = useState(3);
  const [holdSeconds, setHoldSeconds] = useState(2);
  const [volume, setVolume] = useState(65);
  const [alertCount, setAlertCount] = useState(0);
  const [alertMode, setAlertMode] = useState<AlertMode>("beep");
  const [message, setMessage] = useState(DEFAULT_MESSAGE);
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [selectedVoiceId, setSelectedVoiceId] = useState("");
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus>("checking");
  const [voiceClipStatus, setVoiceClipStatus] = useState<"idle" | "generating" | "ready">("idle");
  const [alertMessage, setAlertMessage] = useState("");
  const [mp3Name, setMp3Name] = useState("");
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);
  const [calibrationPhase, setCalibrationPhase] = useState<CalibrationPhase>("idle");
  const [calibrationPlan, setCalibrationPlan] = useState<CalibrationPose[]>(CALIBRATION_SEQUENCE.map(({ pose }) => pose));
  const [calibrationStepIndex, setCalibrationStepIndex] = useState(0);
  const [calibrationCaptureStartedAt, setCalibrationCaptureStartedAt] = useState(0);
  const [calibrationNow, setCalibrationNow] = useState(0);
  const [calibrationSummary, setCalibrationSummary] = useState<CalibrationSummary | null>(null);
  const [calibrationMessage, setCalibrationMessage] = useState("");
  const [sensorLogging, setSensorLogging] = useState(false);
  const [sensorLogCount, setSensorLogCount] = useState(0);
  const [sensorLogMessage, setSensorLogMessage] = useState("Derived metrics only · memory only");

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const audioRef = useRef<AudioContext | null>(null);
  const mediaAudioRef = useRef<HTMLAudioElement | null>(null);
  const mp3UrlRef = useRef("");
  const voiceUrlRef = useRef("");
  const voiceCacheKeyRef = useRef("");
  const timerRef = useRef<number | null>(null);
  const runningRef = useRef(false);
  const busyRef = useRef(false);
  const startAttemptRef = useRef(0);
  const trackerRef = useRef(createTrackerState());
  const settingsRef = useRef({ sensitivity, holdSeconds, volume });
  const alertSettingsRef = useRef({ alertMode, message, selectedVoiceId });
  const calibrationSamplesRef = useRef<Record<CalibrationPose, CalibrationSample[]>>(emptyCalibrationSamples());
  const calibrationBackupRef = useRef<Record<CalibrationPose, CalibrationSample[]>>(emptyCalibrationSamples());
  const calibrationSummaryRef = useRef<CalibrationSummary | null>(null);
  const calibrationBackupSummaryRef = useRef<CalibrationSummary | null>(null);
  const calibrationThresholdsRef = useRef<Partial<Record<"left" | "right", number>>>({});
  const calibrationCaptureRef = useRef<CalibrationPose | null>(null);
  const calibrationActiveRef = useRef(false);
  const sensorLoggingRef = useRef(false);
  const sensorLogRef = useRef<SensorLogEntry[]>([]);
  const sensorLogStartedAtRef = useRef("");
  const sensorLogStartedTimestampRef = useRef(0);
  const sensorLogLastSampleAtRef = useRef(-Infinity);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      try {
        const saved = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? "{}") as Record<string, unknown>;
        if (typeof saved.sensitivity === "number" && saved.sensitivity >= 1 && saved.sensitivity <= 5) setSensitivity(saved.sensitivity);
        if (typeof saved.holdSeconds === "number" && saved.holdSeconds >= 1 && saved.holdSeconds <= 5) setHoldSeconds(saved.holdSeconds);
        if (typeof saved.volume === "number" && saved.volume >= 0 && saved.volume <= 100) setVolume(saved.volume);
        if (["beep", "voice", "mp3"].includes(String(saved.alertMode))) setAlertMode(saved.alertMode as AlertMode);
        if (typeof saved.message === "string" && saved.message.trim() && saved.message.length <= 240) setMessage(saved.message);
        if (typeof saved.selectedVoiceId === "string") setSelectedVoiceId(saved.selectedVoiceId);
      } catch {
        localStorage.removeItem(PREFERENCES_KEY);
      }
      try {
        const storedCalibration = localStorage.getItem(CALIBRATION_KEY);
        const savedCalibration = parseCalibration(storedCalibration);
        if (savedCalibration) {
          calibrationSummaryRef.current = savedCalibration;
          calibrationThresholdsRef.current = deriveCalibrationThresholds(savedCalibration);
          setCalibrationSummary(savedCalibration);
          setCalibrationMessage("Saved calibration loaded from this browser.");
        } else if (storedCalibration !== null) {
          localStorage.removeItem(CALIBRATION_KEY);
        }
      } catch {
        // Calibration remains available for this tab if browser storage is unavailable.
      }
      setPreferencesLoaded(true);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!preferencesLoaded) return;
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify({
      sensitivity,
      holdSeconds,
      volume,
      alertMode,
      message,
      selectedVoiceId,
    }));
  }, [alertMode, holdSeconds, message, preferencesLoaded, selectedVoiceId, sensitivity, volume]);

  useEffect(() => {
    if (!calibrationSummary) return;
    try {
      localStorage.setItem(CALIBRATION_KEY, serialiseCalibration(calibrationSummary));
    } catch {
      // The accepted profile remains active for this tab if storage is unavailable.
    }
  }, [calibrationSummary]);

  useEffect(() => {
    settingsRef.current = { sensitivity, holdSeconds, volume };
    if (mediaAudioRef.current) mediaAudioRef.current.volume = volume / 100;
  }, [sensitivity, holdSeconds, volume]);

  useEffect(() => {
    alertSettingsRef.current = { alertMode, message, selectedVoiceId };
  }, [alertMode, message, selectedVoiceId]);

  const calibrationStepPose = calibrationPlan[calibrationStepIndex] ?? "neutral";
  const calibrationStep = CALIBRATION_SEQUENCE.find(({ pose }) => pose === calibrationStepPose) ?? CALIBRATION_SEQUENCE[0];
  const calibrationActive = calibrationPhase !== "idle";
  const calibrationCaptureElapsed = calibrationPhase === "capture"
    ? Math.max(0, calibrationNow - calibrationCaptureStartedAt)
    : 0;
  const calibrationRemainingMs = Math.max(0, CALIBRATION_CAPTURE_MS - calibrationCaptureElapsed);
  const calibrationProgress = (
    calibrationStepIndex + (calibrationPhase === "capture" ? Math.min(1, calibrationCaptureElapsed / CALIBRATION_CAPTURE_MS) : 0)
  ) / Math.max(1, calibrationPlan.length);

  useEffect(() => {
    if (calibrationPhase !== "capture" || !calibrationCaptureStartedAt) return;
    const interval = window.setInterval(() => {
      const now = Date.now();
      setCalibrationNow(now);
      if (now - calibrationCaptureStartedAt < CALIBRATION_CAPTURE_MS) return;
      window.clearInterval(interval);
      calibrationCaptureRef.current = null;
      if (calibrationStepIndex < calibrationPlan.length - 1) {
        const capturedTitle = calibrationStep.title;
        setCalibrationStepIndex((current) => current + 1);
        setCalibrationCaptureStartedAt(0);
        setCalibrationPhase("positioning");
        setCalibrationMessage(`${capturedTitle} captured. Get into the next position, then confirm when ready.`);
        return;
      }

      calibrationActiveRef.current = false;
      const capturedSummary = summariseCalibration(calibrationSamplesRef.current);
      const summary = mergeCalibrationSummaries(
        calibrationBackupSummaryRef.current,
        capturedSummary,
        calibrationPlan,
      );
      const valid = calibrationPlan.every((pose) => calibrationPoseIsValid(summary, pose));
      if (valid) {
        calibrationSummaryRef.current = summary;
        calibrationThresholdsRef.current = deriveCalibrationThresholds(summary);
        setCalibrationSummary(summary);
        let savedLocally = true;
        try {
          localStorage.setItem(CALIBRATION_KEY, serialiseCalibration(summary));
        } catch {
          savedLocally = false;
        }
        const label = calibrationPlan.length === 1
          ? `${calibrationStep.title} updated`
          : "Neutral, left and right calibration updated";
        setCalibrationMessage(
          savedLocally
            ? `${label} and saved in this browser. No frames or landmarks were saved.`
            : `${label} for this tab, but browser storage was unavailable. No frames or landmarks were saved.`,
        );
      } else {
        calibrationSamplesRef.current = cloneCalibrationSamples(calibrationBackupRef.current);
        const previousSummary = calibrationBackupSummaryRef.current;
        calibrationSummaryRef.current = previousSummary;
        calibrationThresholdsRef.current = deriveCalibrationThresholds(previousSummary ?? emptyCalibrationSummary());
        setCalibrationSummary(previousSummary);
        setCalibrationMessage(
          `${calibrationStep.title} was not captured clearly enough. The previous calibration was kept. Keep the elbow and hand visible, then retry that position.`,
        );
      }
      setCalibrationCaptureStartedAt(0);
      setCalibrationPhase("idle");
    }, 200);
    return () => window.clearInterval(interval);
  }, [calibrationCaptureStartedAt, calibrationPhase, calibrationPlan, calibrationStep, calibrationStepIndex]);

  useEffect(() => {
    calibrationActiveRef.current = calibrationActive;
    calibrationCaptureRef.current = calibrationActive && calibrationPhase === "capture" ? calibrationStep.pose : null;
  }, [calibrationActive, calibrationPhase, calibrationStep.pose]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/elevenlabs/status", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("status-failed");
        return response.json() as Promise<{ configured?: boolean }>;
      })
      .then((payload) => setVoiceStatus(payload.configured ? "ready" : "unconfigured"))
      .catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) setVoiceStatus("error");
      });
    return () => controller.abort();
  }, []);

  const stopAlertAudio = useCallback(() => {
    const media = mediaAudioRef.current;
    if (!media) return;
    media.pause();
    media.currentTime = 0;
  }, []);

  const ensureAudioContext = useCallback(async () => {
    if (!audioRef.current || audioRef.current.state === "closed") audioRef.current = new AudioContext();
    if (audioRef.current.state === "suspended") await audioRef.current.resume();
    return audioRef.current;
  }, []);

  const playBeep = useCallback(async () => {
    const selectedVolume = settingsRef.current.volume / 100;
    if (selectedVolume === 0) return;
    const audio = await ensureAudioContext();
    const now = audio.currentTime;
    [0, 0.15].forEach((offset, index) => {
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(index === 0 ? 620 : 820, now + offset);
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, selectedVolume * 0.22), now + offset + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.2);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(now + offset);
      oscillator.stop(now + offset + 0.22);
    });
  }, [ensureAudioContext]);

  const playMedia = useCallback(async (url: string) => {
    if (!url || settingsRef.current.volume === 0) return;
    stopAlertAudio();
    const media = mediaAudioRef.current;
    if (!media) return;
    media.src = url;
    media.volume = settingsRef.current.volume / 100;
    await media.play();
  }, [stopAlertAudio]);

  useEffect(() => () => {
    stopAlertAudio();
    if (voiceUrlRef.current) URL.revokeObjectURL(voiceUrlRef.current);
    if (mp3UrlRef.current) URL.revokeObjectURL(mp3UrlRef.current);
  }, [stopAlertAudio]);

  const loadVoices = useCallback(async () => {
    if (voiceStatus === "unconfigured") return;
    setVoiceStatus("loading");
    setAlertMessage("");
    try {
      const response = await fetch("/api/elevenlabs/voices");
      if (!response.ok) throw new Error(await responseError(response));
      const payload = await response.json() as { voices?: VoiceOption[] };
      const nextVoices = Array.isArray(payload.voices) ? payload.voices : [];
      setVoices(nextVoices);
      setSelectedVoiceId((current) => nextVoices.some((voice) => voice.id === current) ? current : (nextVoices[0]?.id ?? ""));
      setVoiceStatus("ready");
      if (nextVoices.length === 0) setAlertMessage("No voices are available to this ElevenLabs account.");
    } catch (error) {
      setVoiceStatus("error");
      setAlertMessage(error instanceof Error ? error.message : "The ElevenLabs voice list could not be loaded.");
    }
  }, [voiceStatus]);

  const selectAlertMode = useCallback((nextMode: AlertMode) => {
    setAlertMode(nextMode);
    setAlertMessage("");
    if (nextMode === "voice" && voices.length === 0 && voiceStatus !== "unconfigured") void loadVoices();
  }, [loadVoices, voiceStatus, voices.length]);

  useEffect(() => {
    const cacheKey = `${selectedVoiceId}\n${message.trim()}`;
    if (!voiceCacheKeyRef.current || voiceCacheKeyRef.current === cacheKey) return;
    stopAlertAudio();
    if (voiceUrlRef.current) URL.revokeObjectURL(voiceUrlRef.current);
    voiceUrlRef.current = "";
    voiceCacheKeyRef.current = "";
    setVoiceClipStatus("idle");
  }, [message, selectedVoiceId, stopAlertAudio]);

  const prepareVoiceClip = useCallback(async (playAfter: boolean) => {
    const trimmedMessage = message.trim();
    const cacheKey = `${selectedVoiceId}\n${trimmedMessage}`;
    if (voiceUrlRef.current && voiceCacheKeyRef.current === cacheKey) {
      if (playAfter) await playMedia(voiceUrlRef.current);
      return true;
    }
    if (voiceStatus === "unconfigured") {
      setAlertMessage("ElevenLabs needs one-time secure setup on this Mac.");
      return false;
    }
    if (!selectedVoiceId || !trimmedMessage) {
      setAlertMessage("Choose a voice and enter what it should say.");
      return false;
    }

    setVoiceClipStatus("generating");
    setAlertMessage("");
    try {
      const response = await fetch("/api/elevenlabs/speech", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ voiceId: selectedVoiceId, text: trimmedMessage }),
      });
      if (!response.ok) throw new Error(await responseError(response));
      const blob = await response.blob();
      if (!blob.size) throw new Error("ElevenLabs returned an empty audio clip.");
      if (voiceUrlRef.current) URL.revokeObjectURL(voiceUrlRef.current);
      const url = URL.createObjectURL(blob);
      voiceUrlRef.current = url;
      voiceCacheKeyRef.current = cacheKey;
      setVoiceClipStatus("ready");
      setAlertMessage("Voice alert prepared for this browser session.");
      if (playAfter) await playMedia(url);
      return true;
    } catch (error) {
      setVoiceClipStatus("idle");
      setAlertMessage(error instanceof Error ? error.message : "The voice alert could not be prepared.");
      return false;
    }
  }, [message, playMedia, selectedVoiceId, voiceStatus]);

  const playAlert = useCallback(async () => {
    const selected = alertSettingsRef.current.alertMode;
    try {
      if (selected === "voice" && voiceUrlRef.current) {
        await playMedia(voiceUrlRef.current);
        return;
      }
      if (selected === "mp3" && mp3UrlRef.current) {
        await playMedia(mp3UrlRef.current);
        return;
      }
      if (selected !== "beep") setAlertMessage("Custom audio was not ready, so the built-in alert played instead.");
      await playBeep();
    } catch {
      setAlertMessage("The browser blocked audio playback. Use Test alert once, then try again.");
    }
  }, [playBeep, playMedia]);

  const testAlert = useCallback(async () => {
    setAlertMessage("");
    try {
      if (alertMode === "voice") {
        await ensureAudioContext();
        await prepareVoiceClip(true);
      } else if (alertMode === "mp3") {
        if (!mp3UrlRef.current) {
          setAlertMessage("Choose an MP3 file first.");
          return;
        }
        await playMedia(mp3UrlRef.current);
      } else {
        await playBeep();
      }
    } catch {
      setAlertMessage("The browser blocked audio playback. Check its sound permission and try again.");
    }
  }, [alertMode, ensureAudioContext, playBeep, playMedia, prepareVoiceClip]);

  const chooseMp3 = useCallback((file: File | undefined) => {
    setAlertMessage("");
    if (!file) return;
    const validationError = validateMp3File(file);
    if (validationError) {
      setAlertMessage(validationError);
      return;
    }
    stopAlertAudio();
    if (mp3UrlRef.current) URL.revokeObjectURL(mp3UrlRef.current);
    mp3UrlRef.current = URL.createObjectURL(file);
    setMp3Name(file.name.slice(0, 120));
    setAlertMessage("MP3 ready. It stays in this browser tab and is not uploaded.");
  }, [stopAlertAudio]);

  const beginCalibration = useCallback((pose?: CalibrationPose) => {
    if (mode !== "active") {
      setCalibrationMessage("Start monitoring first, then run calibration while both elbows are visible.");
      return;
    }
    const plan = pose ? [pose] : CALIBRATION_SEQUENCE.map(({ pose: sequencePose }) => sequencePose);
    calibrationBackupRef.current = cloneCalibrationSamples(calibrationSamplesRef.current);
    calibrationBackupSummaryRef.current = calibrationSummaryRef.current;
    const nextSamples = pose
      ? cloneCalibrationSamples(calibrationSamplesRef.current)
      : emptyCalibrationSamples();
    plan.forEach((plannedPose) => { nextSamples[plannedPose] = []; });
    calibrationSamplesRef.current = nextSamples;
    calibrationCaptureRef.current = null;
    calibrationActiveRef.current = true;
    trackerRef.current = createTrackerState();
    setCalibrationPlan(plan);
    const firstStep = CALIBRATION_SEQUENCE.find(({ pose: sequencePose }) => sequencePose === plan[0]) ?? CALIBRATION_SEQUENCE[0];
    setCalibrationMessage(`Get into the ${firstStep.title.toLowerCase()} position, then confirm when you are ready.`);
    setCalibrationStepIndex(0);
    setCalibrationCaptureStartedAt(0);
    setCalibrationNow(0);
    setCalibrationPhase("positioning");
    setPhase("watching");
    setProgress(0);
  }, [mode]);

  const confirmCalibrationPosition = useCallback(() => {
    if (calibrationPhase !== "positioning") return;
    const now = Date.now();
    calibrationCaptureRef.current = calibrationStep.pose;
    setCalibrationMessage("");
    setCalibrationNow(now);
    setCalibrationCaptureStartedAt(now);
    setCalibrationPhase("capture");
  }, [calibrationPhase, calibrationStep.pose]);

  const cancelCalibration = useCallback(() => {
    calibrationCaptureRef.current = null;
    calibrationActiveRef.current = false;
    calibrationSamplesRef.current = cloneCalibrationSamples(calibrationBackupRef.current);
    setCalibrationCaptureStartedAt(0);
    setCalibrationPhase("idle");
    const restoredSummary = calibrationBackupSummaryRef.current;
    calibrationSummaryRef.current = restoredSummary;
    setCalibrationSummary(restoredSummary);
    calibrationThresholdsRef.current = deriveCalibrationThresholds(restoredSummary ?? emptyCalibrationSummary());
    setCalibrationMessage("Calibration cancelled. The previous saved calibration was kept.");
  }, []);

  const toggleSensorLogging = useCallback(() => {
    if (sensorLoggingRef.current) {
      sensorLoggingRef.current = false;
      setSensorLogging(false);
      setSensorLogMessage(`${sensorLogRef.current.length} samples retained in this tab.`);
      return;
    }
    if (mode !== "active") {
      setSensorLogMessage("Start monitoring before recording diagnostics.");
      return;
    }
    sensorLogRef.current = [];
    sensorLogStartedAtRef.current = new Date().toISOString();
    sensorLogStartedTimestampRef.current = performance.now();
    sensorLogLastSampleAtRef.current = -Infinity;
    sensorLoggingRef.current = true;
    setSensorLogCount(0);
    setSensorLogMessage("Recording derived metrics locally…");
    setSensorLogging(true);
  }, [mode]);

  const clearSensorLog = useCallback(() => {
    sensorLogRef.current = [];
    sensorLogStartedAtRef.current = "";
    sensorLogStartedTimestampRef.current = 0;
    sensorLogLastSampleAtRef.current = -Infinity;
    setSensorLogCount(0);
    setSensorLogMessage(sensorLoggingRef.current ? "Recording a fresh diagnostic log…" : "Diagnostic log cleared.");
  }, []);

  const downloadSensorLog = useCallback(() => {
    if (!sensorLogRef.current.length) {
      setSensorLogMessage("Record some diagnostic samples before downloading.");
      return;
    }
    const payload = createSensorLogExport(sensorLogStartedAtRef.current, sensorLogRef.current);
    const blobUrl = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = blobUrl;
    anchor.download = `posture-sensor-log-${new Date().toISOString().replaceAll(":", "-")}.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 0);
    setSensorLogMessage(`${sensorLogRef.current.length} derived samples downloaded.`);
  }, []);

  const releaseResources = useCallback(() => {
    startAttemptRef.current += 1;
    runningRef.current = false;
    busyRef.current = false;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    workerRef.current?.postMessage({ type: "close" });
    workerRef.current?.terminate();
    workerRef.current = null;
    if (audioRef.current) void audioRef.current.close();
    audioRef.current = null;
    stopAlertAudio();
    calibrationCaptureRef.current = null;
    calibrationActiveRef.current = false;
    if (sensorLoggingRef.current) {
      sensorLoggingRef.current = false;
      setSensorLogging(false);
      setSensorLogMessage(`${sensorLogRef.current.length} samples retained in this tab.`);
    }
    setCalibrationCaptureStartedAt(0);
    setCalibrationPhase("idle");
    trackerRef.current = createTrackerState();
    drawOverlay(canvasRef.current, null, [], DEFAULT_EVALUATION);
  }, [stopAlertAudio]);

  const stopMonitoring = useCallback(() => {
    releaseResources();
    setMode("idle");
    setPhase("watching");
    setProgress(0);
    setEvaluation(DEFAULT_EVALUATION);
    setErrorMessage("");
  }, [releaseResources]);

  useEffect(() => releaseResources, [releaseResources]);

  const scheduleFrame = useCallback(() => {
    const sendFrame = async () => {
      if (!runningRef.current) return;
      const video = videoRef.current;
      const worker = workerRef.current;
      if (!document.hidden && !busyRef.current && video && worker && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        busyRef.current = true;
        try {
          const frame = await createImageBitmap(video);
          if (!runningRef.current || workerRef.current !== worker) {
            frame.close();
            busyRef.current = false;
          } else {
            worker.postMessage({ type: "frame", frame, timestamp: performance.now() }, [frame]);
          }
        } catch {
          busyRef.current = false;
        }
      }
      timerRef.current = window.setTimeout(sendFrame, FRAME_INTERVAL_MS);
    };
    timerRef.current = window.setTimeout(sendFrame, FRAME_INTERVAL_MS);
  }, []);

  const startMonitoring = useCallback(async () => {
    if (mode === "loading" || mode === "active") return;
    const attempt = startAttemptRef.current + 1;
    startAttemptRef.current = attempt;
    setMode("loading");
    setErrorMessage("");
    setPhase("watching");
    setProgress(0);

    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("camera-unavailable");
      await ensureAudioContext();
      if (alertSettingsRef.current.alertMode === "voice") void prepareVoiceClip(false);
      if (startAttemptRef.current !== attempt) return;

      const worker = new PoseWorker();
      workerRef.current = worker;

      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => reject(new Error("model-timeout")), WORKER_START_TIMEOUT_MS);
        worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
          if (event.data.type === "ready") {
            window.clearTimeout(timeout);
            resolve();
          } else if (event.data.type === "error") {
            window.clearTimeout(timeout);
            console.warn(`[Posture Monitor] Model startup detail: ${event.data.detail ?? "unavailable"}`);
            reject(new Error(event.data.code));
          }
        };
        worker.onerror = () => {
          window.clearTimeout(timeout);
          reject(new Error("model-failed"));
        };
        worker.postMessage({ type: "initialise" });
      });
      if (startAttemptRef.current !== attempt) return;

      const stream = await requestCamera();
      if (startAttemptRef.current !== attempt) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) throw new Error("video-unavailable");
      video.srcObject = stream;
      await video.play();

      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = video.videoWidth || 960;
        canvas.height = video.videoHeight || 540;
      }

      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        if (event.data.type === "result") {
          busyRef.current = false;
          const nextEvaluation = evaluatePosture(
            event.data.landmarks,
            settingsRef.current.sensitivity,
            event.data.hands,
            calibrationThresholdsRef.current,
          );
          setEvaluation(nextEvaluation);
          drawOverlay(canvasRef.current, event.data.landmarks, event.data.hands, nextEvaluation);
          const calibrationPose = calibrationCaptureRef.current;

          if (
            sensorLoggingRef.current &&
            event.data.timestamp - sensorLogLastSampleAtRef.current >= SENSOR_LOG_SAMPLE_INTERVAL_MS
          ) {
            sensorLogLastSampleAtRef.current = event.data.timestamp;
            sensorLogRef.current = appendSensorLogEntry(
              sensorLogRef.current,
              createSensorLogEntry(
                event.data.timestamp - sensorLogStartedTimestampRef.current,
                nextEvaluation,
                calibrationPose ? `calibration-${calibrationPose}` : "monitoring",
              ),
            );
            setSensorLogCount(sensorLogRef.current.length);
          }

          if (calibrationPose) {
            calibrationSamplesRef.current[calibrationPose].push({
              left: nextEvaluation.sides.left,
              right: nextEvaluation.sides.right,
            });
          }

          if (calibrationActiveRef.current) {
            trackerRef.current = createTrackerState();
            setPhase("watching");
            setProgress(0);
          } else {
            const previousAlertCount = trackerRef.current.alertCount;
            const nextTracker = advanceTracker(
              trackerRef.current,
              nextEvaluation.detected,
              event.data.timestamp,
              settingsRef.current.holdSeconds * 1_000,
              8_000,
            );
            trackerRef.current = nextTracker;
            setPhase(nextTracker.phase);
            setProgress(nextTracker.progress);
            setAlertCount(nextTracker.alertCount);
            if (nextTracker.alertCount > previousAlertCount) void playAlert();
          }
        } else if (event.data.type === "error") {
          releaseResources();
          setMode("error");
          setErrorMessage("Pose detection stopped unexpectedly. Try starting the monitor again.");
        }
      };
      worker.onerror = () => {
        releaseResources();
        setMode("error");
        setErrorMessage("The on-device pose model could not run in this browser.");
      };

      trackerRef.current = createTrackerState();
      runningRef.current = true;
      stream.getVideoTracks()[0]?.addEventListener("ended", () => {
        if (!runningRef.current) return;
        releaseResources();
        setMode("error");
        setErrorMessage("The webcam disconnected or its permission was revoked. Reconnect it, then try again.");
      }, { once: true });
      setMode("active");
      scheduleFrame();
    } catch (error) {
      if (startAttemptRef.current !== attempt) return;
      console.warn(`[Posture Monitor] Startup failed (${safeErrorCode(error)})`);
      releaseResources();
      setMode("error");
      setErrorMessage(describeStartError(error));
    }
  }, [ensureAudioContext, mode, playAlert, prepareVoiceClip, releaseResources, scheduleFrame]);

  const copy = statusCopy(mode, phase);
  const isRunning = mode === "active";
  const meterValue = mode === "active" ? Math.round(evaluation.score * 100) : 0;
  const leftMeterValue = mode === "active" ? Math.round(evaluation.sides.left.score * 100) : 0;
  const rightMeterValue = mode === "active" ? Math.round(evaluation.sides.right.score * 100) : 0;
  const ringLabel = mode === "error" ? "×" : mode !== "active" ? "–" : phase === "holding" ? `${Math.round(progress * 100)}%` : phase === "alert" ? "!" : "✓";
  const voiceStatusLabel = voiceStatus === "unconfigured" ? "Not connected" : voiceStatus === "loading" ? "Loading voices…" : voiceStatus === "error" ? "Connection problem" : voiceClipStatus === "generating" ? "Generating…" : voiceClipStatus === "ready" ? "Prepared" : "Connected";

  return (
    <main className={`monitor-shell phase-${phase}`}>
      {/* Alert audio mirrors visible text and has no standalone media content. */}
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <audio ref={mediaAudioRef} className="alert-audio" preload="auto" />
      <header className="topbar">
        <a className="brand" href="#top" aria-label="Okavyx Posture Monitor home">
          <span className="brand-mark" aria-hidden="true" />
          <span className="brand-lockup"><strong>okav<span>y</span>x</strong><small>Posture Monitor</small></span>
        </a>
        <div className={`privacy-pill ${isRunning ? "is-live" : ""}`}>
          <span className="privacy-dot" aria-hidden="true" />
          {isRunning ? "Camera active · local only" : "Camera off"}
        </div>
      </header>

      <section className="workspace" id="top">
        <div className="intro">
          <p className="kicker">A quiet nudge for desk posture</p>
          <h1>Catch the slump<br /><span>before it settles in.</span></h1>
          <p className="lede">The monitor watches for a hand supporting your chin, waits to make sure it is not a passing movement, then gives you the cue you chose.</p>
        </div>

        <div className={`camera-card ${mode === "loading" ? "is-loading" : ""} ${phase === "alert" ? "is-alerting" : ""}`}>
          <div className="camera-stage">
            <video ref={videoRef} muted playsInline aria-label="Live webcam preview" />
            <canvas ref={canvasRef} aria-hidden="true" />
            {!isRunning && (
              <div className="camera-empty">
                <span className="empty-orbit" aria-hidden="true"><i /></span>
                <strong>{mode === "loading" ? "Preparing your private monitor" : "Your camera stays off until you start"}</strong>
                <span>{mode === "loading" ? "Loading the pose model on this device…" : "Video is processed in this browser and never uploaded."}</span>
              </div>
            )}
            {isRunning && <span className="live-tag"><i /> LIVE</span>}
            {phase === "alert" && <div className="alert-wash" aria-hidden="true" />}
            {calibrationActive && (
              <div className="calibration-camera-guide" role="status" aria-live="polite">
                <span>{calibrationPhase === "positioning" ? "Get into position" : "Hold still"}</span>
                <strong>{calibrationStep.title}</strong>
                <p>{calibrationStep.instruction}</p>
                {calibrationPhase === "positioning" ? (
                  <button className="calibration-confirm" type="button" onClick={confirmCalibrationPosition}>I’m in position</button>
                ) : (
                  <output>{Math.max(1, Math.ceil(calibrationRemainingMs / 1_000))}</output>
                )}
              </div>
            )}
          </div>

          <div className="status-panel" role="status" aria-live="polite" aria-atomic="true">
            <div className="status-copy">
              <span className="status-eyebrow">{copy.eyebrow}</span>
              <h2>{copy.title}</h2>
              <p>{copy.detail}</p>
            </div>
            <div className="hold-ring" style={{ "--progress": progress } as React.CSSProperties} aria-label={`${Math.round(progress * 100)}% of alert hold time`}>
              <span>{ringLabel}</span>
            </div>
          </div>

          {errorMessage && <p className="error-message" role="alert">{errorMessage}</p>}

          <div className="primary-actions">
            {isRunning || mode === "loading" ? (
              <button className="button button-stop" type="button" onClick={stopMonitoring}>Stop monitoring</button>
            ) : (
              <button className="button button-start" type="button" onClick={startMonitoring}>Start monitoring <span aria-hidden="true">→</span></button>
            )}
            <span className="shortcut-note">Keep this tab visible for the most reliable detection.</span>
          </div>
        </div>

        <section className="alert-card" aria-labelledby="alert-heading">
          <div className="controls-heading">
            <div><span className="section-number">01</span><h2 id="alert-heading">Choose the consequence</h2></div>
            <span className="saved-note">{alertMode === "beep" ? "Always ready" : alertMode === "voice" ? voiceStatusLabel : mp3Name ? "File ready" : "Choose a file"}</span>
          </div>

          <div className="mode-picker" role="group" aria-label="Alert sound">
            {(["beep", "voice", "mp3"] as AlertMode[]).map((item) => (
              <button key={item} type="button" className={alertMode === item ? "is-selected" : ""} aria-pressed={alertMode === item} onClick={() => selectAlertMode(item)}>
                {item === "beep" ? "Built-in" : item === "voice" ? "ElevenLabs" : "MP3"}
              </button>
            ))}
          </div>

          {alertMode === "beep" && (
            <div className="alert-option-copy">
              <strong>Original two-tone alert</strong>
              <p>No account, network or setup required. This remains the fallback if custom audio is unavailable.</p>
            </div>
          )}

          {alertMode === "voice" && (
            <div className="voice-controls">
              <label>
                <span>Voice</span>
                <select value={selectedVoiceId} disabled={voiceStatus === "unconfigured" || voiceStatus === "loading" || voices.length === 0} onChange={(event) => setSelectedVoiceId(event.target.value)}>
                  <option value="">{voiceStatus === "unconfigured" ? "ElevenLabs is not connected" : voices.length === 0 ? "No voices loaded" : "Choose a voice"}</option>
                  {voices.map((voice) => (
                    <option key={voice.id} value={voice.id}>{voice.name}{voice.labels.accent ? ` · ${voice.labels.accent}` : ""}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>What should it say?</span>
                <textarea rows={3} maxLength={240} value={message} onChange={(event) => setMessage(event.target.value)} placeholder="Get off your elbow." />
                <small>{message.length}/240 characters</small>
              </label>
              {voiceStatus === "unconfigured" && <p className="setup-note">One-time setup is required (macOS Keychain or .dev.vars). The API key is never sent to the browser.</p>}
              {voiceStatus === "error" && <button className="text-button" type="button" onClick={() => void loadVoices()}>Retry ElevenLabs connection</button>}
            </div>
          )}

          {alertMode === "mp3" && (
            <div className="mp3-controls">
              <label className="file-picker">
                <input type="file" accept="audio/mpeg,.mp3" onChange={(event) => chooseMp3(event.target.files?.[0])} />
                <span>{mp3Name || "Choose an MP3 up to 30 MB"}</span>
                <strong>Browse</strong>
              </label>
              <p>The file remains in this tab. Use audio you have the right to play.</p>
            </div>
          )}

          {alertMessage && <p className="alert-feedback" role="status">{alertMessage}</p>}

          <div className="alert-actions">
            <button className="button button-test" type="button" onClick={() => void testAlert()} disabled={voiceClipStatus === "generating"}>
              {voiceClipStatus === "generating" ? "Preparing…" : "Test alert"}
            </button>
            <button className="text-button" type="button" onClick={stopAlertAudio}>Stop sound</button>
          </div>

          <p className="privacy-note">Camera frames always stay local. Voice mode sends only your chosen text and voice ID to ElevenLabs when preparing audio.</p>
        </section>

        <aside className="controls-card" aria-labelledby="controls-heading">
          <div className="controls-heading">
            <div><span className="section-number">02</span><h2 id="controls-heading">Tune the nudge</h2></div>
            <span className="saved-note">Saved locally</span>
          </div>

          <label className="control-row">
            <span><strong>Sensitivity</strong><small>Higher catches looser versions of the pose.</small></span>
            <output>{sensitivity}/5</output>
            <input aria-label="Detection sensitivity" type="range" min="1" max="5" step="1" value={sensitivity} onChange={(event) => setSensitivity(Number(event.target.value))} />
          </label>

          <label className="control-row">
            <span><strong>Wait before alert</strong><small>Ignore brief touches to your face.</small></span>
            <output>{holdSeconds.toFixed(1)}s</output>
            <input aria-label="Wait before alert" type="range" min="1" max="5" step="0.5" value={holdSeconds} onChange={(event) => setHoldSeconds(Number(event.target.value))} />
          </label>

          <label className="control-row">
            <span><strong>Alert volume</strong><small>Set to zero for a visual-only reminder.</small></span>
            <output>{volume === 0 ? "Off" : `${volume}%`}</output>
            <input aria-label="Alert volume" type="range" min="0" max="100" step="5" value={volume} onChange={(event) => setVolume(Number(event.target.value))} />
          </label>

          <div className="session-line">
            <span>Session nudges</span>
            <strong>{alertCount.toString().padStart(2, "0")}</strong>
          </div>
        </aside>

        <section className="signal-card" aria-labelledby="signal-heading">
          <div className="signal-title">
            <span className="section-number">03</span>
            <h2 id="signal-heading">What it sees</h2>
            <span className={`hand-lock ${evaluation.handsTracked > 0 ? "is-locked" : ""}`}>{evaluation.handsTracked}/2 hands</span>
          </div>
          <div className="signal-meter"><span style={{ width: `${meterValue}%` }} /></div>
          <div className="side-readout" aria-label="Live score by anatomical side">
            <div className={evaluation.side === "left" ? "is-leading" : ""}>
              <span>Left side</span><strong>{leftMeterValue}%</strong>
              <small>{Math.round(evaluation.sides.left.landmarkConfidence * 100)}% tracking · hand {formatDiagnostic(evaluation.sides.left.handDistance)} · angle {formatDiagnostic(evaluation.sides.left.elbowAngle, "°")} · drop {formatDiagnostic(evaluation.sides.left.elbowDrop)}</small>
            </div>
            <div className={evaluation.side === "right" ? "is-leading" : ""}>
              <span>Right side</span><strong>{rightMeterValue}%</strong>
              <small>{Math.round(evaluation.sides.right.landmarkConfidence * 100)}% tracking · hand {formatDiagnostic(evaluation.sides.right.handDistance)} · angle {formatDiagnostic(evaluation.sides.right.elbowAngle, "°")} · drop {formatDiagnostic(evaluation.sides.right.elbowDrop)}</small>
            </div>
          </div>
          <div className="signal-grid">
            <span className={evaluation.handNearFace ? "matched" : ""}><i />Hand near face</span>
            <span className={evaluation.armFolded ? "matched" : ""}><i />Arm folded</span>
            <span className={evaluation.elbowBelowHand ? "matched" : ""}><i />Elbow lowered</span>
          </div>
          <p>The signal uses body landmarks, not facial recognition. It does not identify who you are.</p>
          <div className="diagnostic-tools" aria-label="Sensor diagnostic log controls">
            <span className={sensorLogging ? "is-recording" : ""}>{sensorLogging ? `${sensorLogCount} samples · recording` : sensorLogMessage}</span>
            <button className="text-button" type="button" onClick={toggleSensorLogging}>{sensorLogging ? "Stop log" : "Record log"}</button>
            <button className="text-button" type="button" disabled={sensorLogCount === 0} onClick={downloadSensorLog}>Download JSON</button>
            <button className="text-button" type="button" disabled={sensorLogCount === 0} onClick={clearSensorLog}>Clear</button>
          </div>
        </section>

        <section className="calibration-card" aria-labelledby="calibration-heading">
          <div className="controls-heading">
            <div><span className="section-number">04</span><h2 id="calibration-heading">Calibrate this camera</h2></div>
            <span className="saved-note">Saved locally</span>
          </div>

          {calibrationActive ? (
            <div className="calibration-active" role="status" aria-live="polite">
              <div className="calibration-progress"><span style={{ width: `${calibrationProgress * 100}%` }} /></div>
              <span className={`calibration-phase is-${calibrationPhase}`}>{calibrationPhase === "positioning" ? "Waiting for you" : "Capturing"}</span>
              <strong>{calibrationStep.title}</strong>
              <p>{calibrationStep.instruction}</p>
              {calibrationPhase === "positioning" ? (
                <button className="button button-test calibration-card-confirm" type="button" onClick={confirmCalibrationPosition}>I’m in position</button>
              ) : (
                <output>{Math.max(1, Math.ceil(calibrationRemainingMs / 1_000))}</output>
              )}
              <button className="text-button" type="button" onClick={cancelCalibration}>Cancel calibration</button>
            </div>
          ) : (
            <>
              <p className="calibration-intro">Run all three positions, or replace only middle, left or right. Accepted aggregate scores stay in this browser until you replace them.</p>
              {calibrationSummary && (
                <div className="calibration-results" aria-label="Calibration results">
                  <div><span>Neutral</span><strong>L {formatPercent(calibrationSummary.neutral.left.score)} · R {formatPercent(calibrationSummary.neutral.right.score)}</strong></div>
                  <div><span>Left pose</span><strong>{formatPercent(calibrationSummary.left.left.score)} score · {formatPercent(calibrationSummary.left.left.confidence)} tracking</strong></div>
                  <div><span>Right pose</span><strong>{formatPercent(calibrationSummary.right.right.score)} score · {formatPercent(calibrationSummary.right.right.confidence)} tracking</strong></div>
                </div>
              )}
              {calibrationMessage && <p className="calibration-message" role="status">{calibrationMessage}</p>}
              <div className="calibration-actions" aria-label="Calibration choices">
                <button className="button button-test" type="button" onClick={() => beginCalibration()}>Run all</button>
                <button className="button button-test button-compact" type="button" onClick={() => beginCalibration("neutral")}>Middle</button>
                <button className="button button-test button-compact" type="button" onClick={() => beginCalibration("left")}>Left</button>
                <button className="button button-test button-compact" type="button" onClick={() => beginCalibration("right")}>Right</button>
              </div>
            </>
          )}
          <p className="privacy-note">The preview is mirrored. “Left” and “right” mean your anatomical sides. Only aggregate calibration scores are saved locally; raw frames and landmark coordinates are never stored.</p>
        </section>
      </section>

      <footer><span>Private by design</span><span>No camera uploads · No recording · No account</span></footer>
    </main>
  );
}
