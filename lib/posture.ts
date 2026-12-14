export type Landmark = {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
  presence?: number;
};

export type DetectedHand = {
  landmarks: Landmark[];
  confidence: number;
  handedness: "Left" | "Right" | null;
};

export type SupportingSide = "left" | "right" | null;

export type PostureEvaluation = {
  detected: boolean;
  score: number;
  side: SupportingSide;
  handNearFace: boolean;
  armFolded: boolean;
  elbowBelowHand: boolean;
  handsTracked: number;
  sides: Record<Exclude<SupportingSide, null>, SideEvaluation>;
};

export type SideEvaluation = {
  side: Exclude<SupportingSide, null>;
  score: number;
  handNearFace: boolean;
  armFolded: boolean;
  elbowBelowHand: boolean;
  handDistance: number | null;
  elbowAngle: number | null;
  elbowDrop: number | null;
  landmarkConfidence: number;
};

export type TrackerPhase = "watching" | "holding" | "alert" | "cooldown";

export type TrackerState = {
  phase: TrackerPhase;
  holdStartedAt: number | null;
  alertUntil: number;
  cooldownUntil: number;
  progress: number;
  alertCount: number;
  lastDetectedAt: number | null;
};

type SideIndexes = {
  side: Exclude<SupportingSide, null>;
  shoulder: number;
  elbow: number;
  wrist: number;
  pinky: number;
  index: number;
  thumb: number;
};

const SIDES: SideIndexes[] = [
  { side: "left", shoulder: 11, elbow: 13, wrist: 15, pinky: 17, index: 19, thumb: 21 },
  { side: "right", shoulder: 12, elbow: 14, wrist: 16, pinky: 18, index: 20, thumb: 22 },
];

const MIN_LANDMARK_CONFIDENCE = 0.35;
const ALERT_DISPLAY_MS = 1_200;
const DETECTION_LOSS_GRACE_MS = 400;

function clamp(value: number, minimum = 0, maximum = 1): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function distance(a: Landmark, b: Landmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function average(a: Landmark, b: Landmark): Landmark {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function averageMany(points: Landmark[]): Landmark {
  return {
    x: points.reduce((sum, point) => sum + point.x, 0) / points.length,
    y: points.reduce((sum, point) => sum + point.y, 0) / points.length,
  };
}

function confidence(landmark: Landmark | undefined): number {
  if (!landmark) return 0;
  const presence = landmark.presence ?? 1;
  const visibility = landmark.visibility ?? 1;
  // A supporting hand naturally occludes its wrist and part of the face. Keep
  // presence authoritative while still discounting genuinely uncertain points.
  return Math.min(presence, Math.max(visibility, presence * 0.55));
}

function angleAt(vertex: Landmark, a: Landmark, b: Landmark): number {
  const first = { x: a.x - vertex.x, y: a.y - vertex.y };
  const second = { x: b.x - vertex.x, y: b.y - vertex.y };
  const denominator = Math.hypot(first.x, first.y) * Math.hypot(second.x, second.y);
  if (denominator === 0) return 180;
  const cosine = clamp((first.x * second.x + first.y * second.y) / denominator, -1, 1);
  return (Math.acos(cosine) * 180) / Math.PI;
}

function sensitivityThreshold(sensitivity: number): number {
  const safeSensitivity = clamp(Math.round(sensitivity), 1, 5);
  return 0.81 - safeSensitivity * 0.055;
}

function evaluateSide(
  landmarks: Landmark[],
  indexes: SideIndexes,
  faceCentre: Landmark,
  shoulderWidth: number,
  hands: DetectedHand[],
): SideEvaluation {
  const shoulder = landmarks[indexes.shoulder];
  const elbow = landmarks[indexes.elbow];
  const wrist = landmarks[indexes.wrist];
  const handPoints = hands.flatMap((hand) => hand.landmarks);
  const handConfidence = hands.reduce((highest, hand) => Math.max(highest, hand.confidence), 0);

  if (
    confidence(shoulder) < MIN_LANDMARK_CONFIDENCE ||
    confidence(elbow) < MIN_LANDMARK_CONFIDENCE ||
    confidence(wrist) < MIN_LANDMARK_CONFIDENCE
  ) {
    return {
      score: 0,
      side: indexes.side,
      handNearFace: false,
      armFolded: false,
      elbowBelowHand: false,
      handDistance: null,
      elbowAngle: null,
      elbowDrop: null,
      landmarkConfidence: Math.min(confidence(shoulder), confidence(elbow), confidence(wrist)),
    };
  }

  const handDistance = handPoints.length > 0
    ? Math.min(...handPoints.map((point) => distance(point, faceCentre))) / shoulderWidth
    : null;
  const elbowAngle = angleAt(elbow, shoulder, wrist);
  const elbowDrop = (elbow.y - wrist.y) / shoulderWidth;

  const handScore = handDistance === null ? 0 : clamp((0.62 - handDistance) / 0.42);
  const foldScore = clamp((150 - elbowAngle) / 100);
  const dropScore = clamp((elbowDrop - 0.05) / 0.75);

  const handNearFace = handDistance !== null && handDistance < 0.48;
  const armFolded = elbowAngle < 112;
  const elbowBelowHand = elbowDrop > 0.2;
  const score = handScore * 0.54 + foldScore * 0.29 + dropScore * 0.17;
  const landmarkConfidence = Math.min(
    confidence(shoulder),
    confidence(elbow),
    confidence(wrist),
    handPoints.length > 0 ? handConfidence : 1,
  );

  return {
    score,
    side: indexes.side,
    handNearFace,
    armFolded,
    elbowBelowHand,
    handDistance,
    elbowAngle,
    elbowDrop,
    landmarkConfidence,
  };
}

function emptySide(side: Exclude<SupportingSide, null>): SideEvaluation {
  return {
    score: 0,
    side,
    handNearFace: false,
    armFolded: false,
    elbowBelowHand: false,
    handDistance: null,
    elbowAngle: null,
    elbowDrop: null,
    landmarkConfidence: 0,
  };
}

function emptyEvaluation(): PostureEvaluation {
  return {
    detected: false,
    score: 0,
    side: null,
    handNearFace: false,
    armFolded: false,
    elbowBelowHand: false,
    handsTracked: 0,
    sides: { left: emptySide("left"), right: emptySide("right") },
  };
}

export function evaluatePosture(
  landmarks: Landmark[] | null | undefined,
  sensitivity = 3,
  hands: DetectedHand[] = [],
  calibratedThresholds: Partial<Record<"left" | "right", number>> = {},
): PostureEvaluation {
  if (!landmarks || landmarks.length < 23) {
    return emptyEvaluation();
  }

  const mouthLeft = landmarks[9];
  const mouthRight = landmarks[10];
  const nose = landmarks[0];
  const leftShoulder = landmarks[11];
  const rightShoulder = landmarks[12];
  const facePoints = [mouthLeft, mouthRight, nose]
    .filter((point): point is Landmark => confidence(point) >= MIN_LANDMARK_CONFIDENCE);
  if (
    facePoints.length === 0 ||
    confidence(leftShoulder) < MIN_LANDMARK_CONFIDENCE ||
    confidence(rightShoulder) < MIN_LANDMARK_CONFIDENCE
  ) {
    return emptyEvaluation();
  }

  const shoulderWidth = distance(leftShoulder, rightShoulder);
  if (shoulderWidth < 0.06) {
    return emptyEvaluation();
  }

  const faceCentre = facePoints.length === 2 ? average(facePoints[0], facePoints[1]) : averageMany(facePoints);
  const sideResults = SIDES.map((side) => evaluateSide(landmarks, side, faceCentre, shoulderWidth, hands));
  const sides = Object.fromEntries(sideResults.map((result) => [result.side, result])) as PostureEvaluation["sides"];
  const thresholdFor = (side: "left" | "right") => {
    const calibrated = calibratedThresholds[side];
    if (calibrated === undefined) return sensitivityThreshold(sensitivity);
    return clamp(calibrated + (3 - clamp(Math.round(sensitivity), 1, 5)) * 0.055, 0.36, 0.86);
  };
  const best = [...sideResults].sort(
    (a, b) => (b.score - thresholdFor(b.side)) - (a.score - thresholdFor(a.side)),
  )[0];
  const detected =
    best.score >= thresholdFor(best.side) &&
    best.handDistance !== null &&
    best.handDistance < 0.62;

  return { ...best, detected, handsTracked: hands.length, sides };
}

export function createTrackerState(): TrackerState {
  return {
    phase: "watching",
    holdStartedAt: null,
    alertUntil: 0,
    cooldownUntil: 0,
    progress: 0,
    alertCount: 0,
    lastDetectedAt: null,
  };
}

export function advanceTracker(
  state: TrackerState,
  detected: boolean,
  timestamp: number,
  holdMs: number,
  cooldownMs: number,
): TrackerState {
  const safeHoldMs = Math.max(500, holdMs);
  const safeCooldownMs = Math.max(ALERT_DISPLAY_MS, cooldownMs);

  if (timestamp < state.alertUntil) {
    return { ...state, phase: "alert", progress: 1, lastDetectedAt: detected ? timestamp : state.lastDetectedAt };
  }

  if (timestamp < state.cooldownUntil) {
    return { ...state, phase: "cooldown", progress: 0, lastDetectedAt: detected ? timestamp : state.lastDetectedAt };
  }

  if (!detected) {
    if (
      state.phase === "holding" &&
      state.holdStartedAt !== null &&
      state.lastDetectedAt !== null &&
      timestamp - state.lastDetectedAt <= DETECTION_LOSS_GRACE_MS
    ) {
      return {
        ...state,
        progress: clamp((timestamp - state.holdStartedAt) / safeHoldMs),
      };
    }
    return {
      ...state,
      phase: "watching",
      holdStartedAt: null,
      alertUntil: 0,
      cooldownUntil: 0,
      progress: 0,
      lastDetectedAt: null,
    };
  }

  const holdStartedAt = state.holdStartedAt ?? timestamp;
  const progress = clamp((timestamp - holdStartedAt) / safeHoldMs);
  if (progress < 1) {
    return { ...state, phase: "holding", holdStartedAt, progress, lastDetectedAt: timestamp };
  }

  return {
    phase: "alert",
    holdStartedAt: null,
    alertUntil: timestamp + ALERT_DISPLAY_MS,
    cooldownUntil: timestamp + safeCooldownMs,
    progress: 1,
    alertCount: state.alertCount + 1,
    lastDetectedAt: timestamp,
  };
}
