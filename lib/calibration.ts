import type { SideEvaluation } from "./posture";

export type CalibrationPose = "neutral" | "left" | "right";

export type CalibrationSample = {
  left: SideEvaluation;
  right: SideEvaluation;
};

export type CalibrationMetrics = {
  samples: number;
  score: number;
  confidence: number;
  handDistance: number | null;
  elbowAngle: number | null;
  elbowDrop: number | null;
};

export type CalibrationStepSummary = {
  left: CalibrationMetrics;
  right: CalibrationMetrics;
};

export type CalibrationSummary = Record<CalibrationPose, CalibrationStepSummary>;

const CALIBRATION_FORMAT_VERSION = 1;
const CALIBRATION_POSES: CalibrationPose[] = ["neutral", "left", "right"];
const CALIBRATION_SIDES = ["left", "right"] as const;

function median(values: number[]): number | null {
  const finite = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (finite.length === 0) return null;
  const middle = Math.floor(finite.length / 2);
  return finite.length % 2 === 0 ? (finite[middle - 1] + finite[middle]) / 2 : finite[middle];
}

function summariseSide(samples: CalibrationSample[], side: "left" | "right"): CalibrationMetrics {
  const results = samples.map((sample) => sample[side]);
  return {
    samples: results.length,
    score: median(results.map((result) => result.score)) ?? 0,
    confidence: median(results.map((result) => result.landmarkConfidence)) ?? 0,
    handDistance: median(results.flatMap((result) => result.handDistance === null ? [] : [result.handDistance])),
    elbowAngle: median(results.flatMap((result) => result.elbowAngle === null ? [] : [result.elbowAngle])),
    elbowDrop: median(results.flatMap((result) => result.elbowDrop === null ? [] : [result.elbowDrop])),
  };
}

export function summariseCalibration(samples: Record<CalibrationPose, CalibrationSample[]>): CalibrationSummary {
  return {
    neutral: { left: summariseSide(samples.neutral, "left"), right: summariseSide(samples.neutral, "right") },
    left: { left: summariseSide(samples.left, "left"), right: summariseSide(samples.left, "right") },
    right: { left: summariseSide(samples.right, "left"), right: summariseSide(samples.right, "right") },
  };
}

export function emptyCalibrationSummary(): CalibrationSummary {
  return summariseCalibration({ neutral: [], left: [], right: [] });
}

export function mergeCalibrationSummaries(
  previous: CalibrationSummary | null,
  captured: CalibrationSummary,
  replacedPoses: CalibrationPose[],
): CalibrationSummary {
  const base = previous ?? emptyCalibrationSummary();
  return {
    neutral: replacedPoses.includes("neutral") ? captured.neutral : base.neutral,
    left: replacedPoses.includes("left") ? captured.left : base.left,
    right: replacedPoses.includes("right") ? captured.right : base.right,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedNumber(value: unknown, minimum: number, maximum: number): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum
    ? value
    : null;
}

function parseNullableNumber(value: unknown, minimum: number, maximum: number): number | null | undefined {
  if (value === null) return null;
  const parsed = boundedNumber(value, minimum, maximum);
  return parsed === null ? undefined : parsed;
}

function parseMetrics(value: unknown): CalibrationMetrics | null {
  if (!isRecord(value)) return null;
  const samples = boundedNumber(value.samples, 0, 10_000);
  const score = boundedNumber(value.score, 0, 1);
  const confidence = boundedNumber(value.confidence, 0, 1);
  const handDistance = parseNullableNumber(value.handDistance, 0, 20);
  const elbowAngle = parseNullableNumber(value.elbowAngle, 0, 180);
  const elbowDrop = parseNullableNumber(value.elbowDrop, -20, 20);
  if (
    samples === null || !Number.isInteger(samples) || score === null || confidence === null ||
    handDistance === undefined || elbowAngle === undefined || elbowDrop === undefined
  ) return null;
  return { samples, score, confidence, handDistance, elbowAngle, elbowDrop };
}

export function serialiseCalibration(summary: CalibrationSummary): string {
  return JSON.stringify({ version: CALIBRATION_FORMAT_VERSION, summary });
}

export function parseCalibration(value: string | null): CalibrationSummary | null {
  if (!value) return null;
  try {
    const stored: unknown = JSON.parse(value);
    if (!isRecord(stored) || stored.version !== CALIBRATION_FORMAT_VERSION || !isRecord(stored.summary)) {
      return null;
    }
    const summary = stored.summary;
    const parsed = emptyCalibrationSummary();
    for (const pose of CALIBRATION_POSES) {
      const step = summary[pose];
      if (!isRecord(step)) return null;
      for (const side of CALIBRATION_SIDES) {
        const metrics = parseMetrics(step[side]);
        if (!metrics) return null;
        parsed[pose][side] = metrics;
      }
    }
    return parsed;
  } catch {
    return null;
  }
}
