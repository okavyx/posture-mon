/// <reference lib="webworker" />
/// <reference types="vite/client" />

import { HandLandmarker, PoseLandmarker } from "@mediapipe/tasks-vision";
import wasmLoaderPath from "./vendor/vision_wasm_module_internal.js?url";
import wasmBinaryPath from "./vendor/vision_wasm_module_internal.wasm?url";

type WorkerScopeWithImporter = DedicatedWorkerGlobalScope & {
  import?: (url: string) => Promise<unknown>;
};

const workerScope = self as WorkerScopeWithImporter;
let wasmImportCount = 0;
workerScope.import = (url: string) => {
  const separator = url.includes("?") ? "&" : "?";
  return import(/* @vite-ignore */ `${url}${separator}task=${wasmImportCount++}`);
};

type WorkerRequest =
  | { type: "initialise" }
  | { type: "frame"; frame: ImageBitmap; timestamp: number }
  | { type: "close" };

let poseLandmarker: PoseLandmarker | null = null;
let handLandmarker: HandLandmarker | null = null;

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const message = event.data;

  try {
    if (message.type === "initialise") {
      const vision = { wasmLoaderPath, wasmBinaryPath };
      poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: "/models/pose_landmarker_full.task",
          delegate: "CPU",
        },
        runningMode: "VIDEO",
        numPoses: 1,
        minPoseDetectionConfidence: 0.55,
        minPosePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
        outputSegmentationMasks: false,
      });
      handLandmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: "/models/hand_landmarker.task",
          delegate: "CPU",
        },
        runningMode: "VIDEO",
        numHands: 2,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
      self.postMessage({ type: "ready" });
      return;
    }

    if (message.type === "close") {
      handLandmarker?.close();
      poseLandmarker?.close();
      handLandmarker = null;
      poseLandmarker = null;
      self.close();
      return;
    }

    if (!poseLandmarker || !handLandmarker) {
      message.frame.close();
      self.postMessage({ type: "error", code: "not-ready" });
      return;
    }

    const poseResult = poseLandmarker.detectForVideo(message.frame, message.timestamp);
    const handResult = handLandmarker.detectForVideo(message.frame, message.timestamp);
    message.frame.close();
    self.postMessage({
      type: "result",
      landmarks: poseResult.landmarks[0] ?? null,
      hands: handResult.landmarks.map((landmarks, index) => ({
        landmarks,
        confidence: handResult.handedness[index]?.[0]?.score ?? 0,
        handedness: handResult.handedness[index]?.[0]?.categoryName === "Left" ||
          handResult.handedness[index]?.[0]?.categoryName === "Right"
          ? handResult.handedness[index][0].categoryName
          : null,
      })),
      timestamp: message.timestamp,
    });
  } catch (error) {
    if (message.type === "frame") message.frame.close();
    self.postMessage({
      type: "error",
      code: message.type === "initialise" ? "model-failed" : "inference-failed",
      detail: error instanceof Error ? error.message.slice(0, 300) : "unknown",
    });
  }
};

export {};
