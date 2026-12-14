import type { PostureEvaluation, SideEvaluation } from "./posture";

export const SENSOR_LOG_SAMPLE_INTERVAL_MS = 250;
export const SENSOR_LOG_MAX_ENTRIES = 2_400;

export type SensorSideMetrics = Pick<
  SideEvaluation,
  | "score"
  | "landmarkConfidence"
  | "handDistance"
  | "elbowAngle"
  | "elbowDrop"
  | "handNearFace"
  | "armFolded"
  | "elbowBelowHand"
>;

export type SensorLogEntry = {
  elapsedMs: number;
  context: "monitoring" | "calibration-neutral" | "calibration-left" | "calibration-right";
  detected: boolean;
  leadingSide: PostureEvaluation["side"];
  left: SensorSideMetrics;
  right: SensorSideMetrics;
};

export type SensorLogExport = {
  schemaVersion: 1;
  startedAt: string;
  exportedAt: string;
  sampleIntervalMs: number;
  privacy: string;
  samples: SensorLogEntry[];
};

function sideMetrics(side: SideEvaluation): SensorSideMetrics {
  return {
    score: side.score,
    landmarkConfidence: side.landmarkConfidence,
    handDistance: side.handDistance,
    elbowAngle: side.elbowAngle,
    elbowDrop: side.elbowDrop,
    handNearFace: side.handNearFace,
    armFolded: side.armFolded,
    elbowBelowHand: side.elbowBelowHand,
  };
}

export function createSensorLogEntry(
  elapsedMs: number,
  evaluation: PostureEvaluation,
  context: SensorLogEntry["context"] = "monitoring",
): SensorLogEntry {
  return {
    elapsedMs: Math.max(0, Math.round(elapsedMs)),
    context,
    detected: evaluation.detected,
    leadingSide: evaluation.side,
    left: sideMetrics(evaluation.sides.left),
    right: sideMetrics(evaluation.sides.right),
  };
}

export function appendSensorLogEntry(
  entries: SensorLogEntry[],
  entry: SensorLogEntry,
  maximumEntries = SENSOR_LOG_MAX_ENTRIES,
): SensorLogEntry[] {
  const safeMaximum = Math.max(1, Math.floor(maximumEntries));
  const next = [...entries, entry];
  return next.length > safeMaximum ? next.slice(next.length - safeMaximum) : next;
}

export function createSensorLogExport(
  startedAt: string,
  samples: SensorLogEntry[],
  exportedAt = new Date().toISOString(),
): SensorLogExport {
  return {
    schemaVersion: 1,
    startedAt,
    exportedAt,
    sampleIntervalMs: SENSOR_LOG_SAMPLE_INTERVAL_MS,
    privacy: "Derived posture metrics only. No images, video frames or raw landmark coordinates.",
    samples,
  };
}
