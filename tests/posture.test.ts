import assert from "node:assert/strict";
import test from "node:test";
import { validateMp3File } from "../lib/alert-audio.ts";
import {
  mergeCalibrationSummaries,
  parseCalibration,
  serialiseCalibration,
  summariseCalibration,
} from "../lib/calibration.ts";
import { advanceTracker, createTrackerState, evaluatePosture, type DetectedHand, type Landmark, type SideEvaluation } from "../lib/posture.ts";
import { appendSensorLogEntry, createSensorLogEntry, createSensorLogExport } from "../lib/sensor-log.ts";

function landmark(x = 0, y = 0, confidence = 1): Landmark {
  return { x, y, visibility: confidence, presence: confidence };
}

function detectedHand(x = 0.5, y = 0.3, handedness: "Left" | "Right" = "Left"): DetectedHand {
  return {
    confidence: 0.95,
    handedness,
    landmarks: Array.from({ length: 21 }, (_, index) => landmark(x + (index % 4) * 0.004, y + Math.floor(index / 4) * 0.003)),
  };
}

function calibrationSide(side: "left" | "right", score: number): SideEvaluation {
  return {
    side,
    score,
    handNearFace: score > 0.5,
    armFolded: score > 0.5,
    elbowBelowHand: score > 0.5,
    handDistance: 0.2,
    elbowAngle: 80,
    elbowDrop: 0.8,
    landmarkConfidence: 0.9,
  };
}

function supportingPose(): Landmark[] {
  const points = Array.from({ length: 33 }, () => landmark(0.5, 0.8, 0));
  points[9] = landmark(0.48, 0.29);
  points[10] = landmark(0.52, 0.29);
  points[11] = landmark(0.4, 0.46);
  points[12] = landmark(0.64, 0.46);
  points[13] = landmark(0.28, 0.67);
  points[15] = landmark(0.42, 0.36);
  points[17] = landmark(0.46, 0.32);
  points[19] = landmark(0.49, 0.3);
  points[21] = landmark(0.45, 0.34);
  return points;
}

function rightSupportingPose(): Landmark[] {
  const points = Array.from({ length: 33 }, () => landmark(0.5, 0.8, 0));
  points[9] = landmark(0.48, 0.29);
  points[10] = landmark(0.52, 0.29);
  points[11] = landmark(0.4, 0.46);
  points[12] = landmark(0.64, 0.46);
  points[14] = landmark(0.76, 0.67);
  points[16] = landmark(0.62, 0.36);
  points[18] = landmark(0.58, 0.32);
  points[20] = landmark(0.55, 0.3);
  points[22] = landmark(0.59, 0.34);
  return points;
}

test("detects a folded arm supporting the lower face", () => {
  const result = evaluatePosture(supportingPose(), 3, [detectedHand()]);
  assert.equal(result.detected, true);
  assert.equal(result.side, "left");
  assert.equal(result.handNearFace, true);
  assert.equal(result.armFolded, true);
  assert.equal(result.elbowBelowHand, true);
  assert.ok(result.score > 0.7);
});

test("detects the mirrored pose on the right side", () => {
  const result = evaluatePosture(rightSupportingPose(), 3, [detectedHand(0.54, 0.3, "Right")]);
  assert.equal(result.detected, true);
  assert.equal(result.side, "right");
  assert.equal(result.sides.right.handNearFace, true);
  assert.equal(result.sides.right.armFolded, true);
  assert.equal(result.sides.right.elbowBelowHand, true);
  assert.ok(result.sides.right.score > 0.7);
});

test("tolerates a present wrist with low visibility in the target pose", () => {
  const points = rightSupportingPose();
  points[16] = { x: 0.62, y: 0.36, visibility: 0.05, presence: 1 };
  const result = evaluatePosture(points, 3, [detectedHand(0.54, 0.3, "Right")]);
  assert.equal(result.detected, true);
  assert.equal(result.side, "right");
});

test("does not flag an arm whose hand is away from the face", () => {
  const points = supportingPose();
  points[15] = landmark(0.2, 0.7);
  points[17] = landmark(0.18, 0.72);
  points[19] = landmark(0.16, 0.72);
  points[21] = landmark(0.19, 0.69);
  const result = evaluatePosture(points, 5);
  assert.equal(result.detected, false);
  assert.equal(result.handNearFace, false);
});

test("uses the dedicated tracker instead of a coarse pose hand estimate", () => {
  const points = supportingPose();
  points[15] = landmark(0.2, 0.55);
  points[17] = landmark(0.18, 0.58);
  points[19] = landmark(0.16, 0.6);
  points[21] = landmark(0.19, 0.57);
  const result = evaluatePosture(points, 3, [detectedHand()]);
  assert.equal(result.detected, true);
  assert.equal(result.handsTracked, 1);
  assert.equal(result.handNearFace, true);
});

test("reports both dedicated hands when they are visible together", () => {
  const result = evaluatePosture(supportingPose(), 3, [
    detectedHand(0.45, 0.3, "Left"),
    detectedHand(0.55, 0.3, "Right"),
  ]);
  assert.equal(result.handsTracked, 2);
});

test("rejects low-confidence or incomplete landmark sets", () => {
  assert.equal(evaluatePosture(null).detected, false);
  const points = supportingPose();
  points[13] = landmark(0.28, 0.67, 0.1);
  assert.equal(evaluatePosture(points).detected, false);
});

test("alerts only after the configured sustained hold", () => {
  let state = createTrackerState();
  state = advanceTracker(state, true, 1_000, 2_000, 8_000);
  assert.equal(state.phase, "holding");
  state = advanceTracker(state, true, 2_900, 2_000, 8_000);
  assert.equal(state.phase, "holding");
  state = advanceTracker(state, true, 3_000, 2_000, 8_000);
  assert.equal(state.phase, "alert");
  assert.equal(state.alertCount, 1);
});

test("clears an interrupted hold and enforces the cooldown", () => {
  let state = advanceTracker(createTrackerState(), true, 1_000, 1_000, 8_000);
  state = advanceTracker(state, false, 1_401, 1_000, 8_000);
  assert.equal(state.phase, "watching");
  assert.equal(state.progress, 0);

  state = advanceTracker(state, true, 2_000, 1_000, 8_000);
  state = advanceTracker(state, true, 3_000, 1_000, 8_000);
  assert.equal(state.phase, "alert");
  state = advanceTracker(state, false, 5_000, 1_000, 8_000);
  assert.equal(state.phase, "cooldown");
  state = advanceTracker(state, false, 11_001, 1_000, 8_000);
  assert.equal(state.phase, "watching");
});

test("bridges a brief tracking dropout without losing hold progress", () => {
  let state = advanceTracker(createTrackerState(), true, 1_000, 2_000, 8_000);
  state = advanceTracker(state, true, 1_800, 2_000, 8_000);
  const progressBeforeDropout = state.progress;
  state = advanceTracker(state, false, 2_050, 2_000, 8_000);
  assert.equal(state.phase, "holding");
  assert.ok(state.progress >= progressBeforeDropout);
  state = advanceTracker(state, true, 2_200, 2_000, 8_000);
  assert.equal(state.phase, "holding");
  state = advanceTracker(state, true, 3_000, 2_000, 8_000);
  assert.equal(state.phase, "alert");
});

test("resets a hold after a sustained tracking loss", () => {
  let state = advanceTracker(createTrackerState(), true, 1_000, 2_000, 8_000);
  state = advanceTracker(state, true, 1_800, 2_000, 8_000);
  state = advanceTracker(state, false, 2_250, 2_000, 8_000);
  assert.equal(state.phase, "watching");
  assert.equal(state.progress, 0);
});

test("accepts bounded MP3 files and rejects invalid local alert files", () => {
  assert.equal(validateMp3File({ name: "alert.mp3", type: "audio/mpeg", size: 1_024 }), null);
  assert.equal(validateMp3File({ name: "alert.txt", type: "text/plain", size: 100 }), "Choose an MP3 audio file.");
  assert.equal(validateMp3File({ name: "empty.mp3", type: "audio/mpeg", size: 0 }), "The selected MP3 is empty.");
  assert.equal(validateMp3File({ name: "huge.mp3", type: "audio/mpeg", size: 31 * 1024 * 1024 }), "Choose an MP3 smaller than 30 MB.");
});

test("summarises calibration frames without retaining raw landmarks", () => {
  const summary = summariseCalibration({
    neutral: [{ left: calibrationSide("left", 0.1), right: calibrationSide("right", 0.2) }],
    left: [{ left: calibrationSide("left", 0.8), right: calibrationSide("right", 0.1) }, { left: calibrationSide("left", 1), right: calibrationSide("right", 0.2) }],
    right: [{ left: calibrationSide("left", 0.2), right: calibrationSide("right", 0.7) }],
  });
  assert.equal(summary.left.left.score, 0.9);
  assert.equal(summary.right.right.score, 0.7);
  assert.equal(summary.neutral.left.samples, 1);
  assert.equal("landmarks" in summary.left.left, false);
});

test("round-trips a versioned aggregate calibration and rejects hostile stored values", () => {
  const summary = summariseCalibration({
    neutral: [{ left: calibrationSide("left", 0.1), right: calibrationSide("right", 0.15) }],
    left: [{ left: calibrationSide("left", 0.9), right: calibrationSide("right", 0.2) }],
    right: [{ left: calibrationSide("left", 0.2), right: calibrationSide("right", 0.85) }],
  });
  assert.deepEqual(parseCalibration(serialiseCalibration(summary)), summary);
  assert.equal(parseCalibration("not-json"), null);
  assert.equal(parseCalibration(JSON.stringify({ version: 2, summary })), null);
  assert.equal(parseCalibration(JSON.stringify({
    version: 1,
    summary: { ...summary, left: { ...summary.left, left: { ...summary.left.left, score: 99 } } },
  })), null);
});

test("replaces one persisted calibration pose without clearing the others", () => {
  const previous = summariseCalibration({
    neutral: [{ left: calibrationSide("left", 0.1), right: calibrationSide("right", 0.15) }],
    left: [{ left: calibrationSide("left", 0.75), right: calibrationSide("right", 0.2) }],
    right: [{ left: calibrationSide("left", 0.2), right: calibrationSide("right", 0.8) }],
  });
  const captured = summariseCalibration({
    neutral: [],
    left: [{ left: calibrationSide("left", 0.95), right: calibrationSide("right", 0.1) }],
    right: [],
  });
  const merged = mergeCalibrationSummaries(previous, captured, ["left"]);
  assert.equal(merged.left.left.score, 0.95);
  assert.deepEqual(merged.neutral, previous.neutral);
  assert.deepEqual(merged.right, previous.right);
});

test("records bounded derived sensor metrics without frames or raw landmarks", () => {
  const evaluation = evaluatePosture(rightSupportingPose(), 3);
  const entry = createSensorLogEntry(123.6, evaluation, "calibration-right");
  const bounded = appendSensorLogEntry([
    createSensorLogEntry(0, evaluation),
    createSensorLogEntry(50, evaluation),
  ], entry, 2);
  const exported = createSensorLogExport("2026-08-05T00:00:00.000Z", bounded, "2026-08-05T00:00:01.000Z");

  assert.equal(entry.elapsedMs, 124);
  assert.equal(entry.context, "calibration-right");
  assert.equal(bounded.length, 2);
  assert.equal(bounded[0].elapsedMs, 50);
  assert.equal(exported.samples.length, 2);
  assert.equal("landmarks" in entry, false);
  assert.equal("frame" in entry, false);
  assert.equal(JSON.stringify(exported).includes("Derived posture metrics only"), true);
});
