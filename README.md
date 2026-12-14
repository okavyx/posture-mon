# Posture Monitor

![Okavyx Posture Monitor says “Get off your elbow!” as a person rests their chin on one hand](docs/images/banner.png)

*AI-generated illustration of an optional voice reminder. You can customise the wording in ElevenLabs mode. The [dashboard screenshot](#dashboard) below shows the actual interface.*

Posture Monitor is a private browser app that watches for the posture where a hand supports the lower face while the same-side arm is folded and the elbow is lowered. When that pose persists, it gives a configurable audible and visual reminder to reset.

All camera processing happens locally in the browser. The app does not record video, upload frames or landmarks, identify the person, use telemetry, or require an app account. ElevenLabs mode sends only the selected voice ID and reminder text to ElevenLabs when an audio clip is prepared.

## Dashboard

![Posture Monitor with the camera off, showing alert options, sensitivity, tracking and calibration controls](docs/images/dashboard.png)

The camera stays off until you select **Start monitoring** and grant permission. You can use **Test alert** to check the sound first.

## Run locally

Requirements: Node.js 22.13 or newer and a current Chrome or Edge browser. If the active macOS shell has an older Node version, the project launchers automatically use Codex's bundled Node 22 runtime or a Homebrew Node 22 installation when one is available.

```bash
npm ci
npm run dev
```

The automatic runtime selection applies to development, build, lint and test commands. If no compatible Node 22 runtime can be found, the launcher stops with a direct installation message rather than a Vinext stack trace.

Open `http://localhost:3000`, select **Start monitoring**, and allow camera access. Localhost is treated as a secure browser context; any non-local deployment must use HTTPS.

The monitor works best when:

- the camera can see the face, shoulders, elbows and hands;
- the upper body occupies most of the frame;
- the tab remains visible; and
- lighting is reasonably even.

Controls adjust detection sensitivity, the required hold duration, and alert volume. Set volume to zero for visual-only alerts.

Detection preferences, alert preferences and accepted aggregate calibration profiles are saved in local browser storage. An uploaded MP3 is kept only in the current browser tab and must be chosen again after a reload.

On a 1920 × 1080 desktop display, the application uses a single-screen control-surface layout: the full camera, audio configuration, tuning controls, live tracking diagnostics and calibration remain visible without page scrolling. The layout also fits a 1920 × 900 browser viewport to allow for browser tabs and toolbars. Narrower screens use the stacked scrolling layout so controls remain readable and touch-friendly.

## Tune detection for a camera

The **What it sees** card reports separate scores and tracking quality for your anatomical left and right sides. The preview is mirrored, so the screen position appears reversed.

For a structured measurement session:

1. Start monitoring and make sure the camera can see the face, both shoulders, both wrists and both elbows.
2. Select **Run all** for the complete guide, or **Middle**, **Left** or **Right** to replace only that position while keeping the other accepted captures.
3. Follow the instruction overlay on the webcam for neutral posture, anatomical left-hand support, then anatomical right-hand support.
4. Settle into each requested pose and select **I’m in position**. Remain still during the four-second capture; the guide will then pause before asking for the next pose.

The guide temporarily collects continuous pose measurements only after each confirmation. It reduces them to median scores and tracking quality, validates those aggregates, and saves the accepted profile in this browser. An accepted left or right capture replaces only that anatomical side; a failed or cancelled recapture keeps the last accepted calibration. The profile loads automatically on later visits and remains active until a successful replacement calibration. It does not store frames or landmark coordinates.

## Record sensor diagnostics

The **What it sees** panel exposes each side's live tracking confidence, hand-to-face distance, elbow angle and elbow drop. For controlled testing, start monitoring and select **Record log**. The opt-in recorder samples those derived metrics four times per second, keeps at most ten minutes in tab memory, and stops automatically when monitoring stops. **Download JSON** creates a local diagnostic file only when selected; **Clear** discards the in-memory samples.

Diagnostic logs contain timestamps relative to the start of recording, calibration-pose labels when recording overlaps a guided capture, scores, confidence, geometry and classifier flags. They never contain images, video frames or raw landmark coordinates, and they are not sent to a server or stored in browser preferences.

## Alert modes

- **Built-in** is the original two-tone alert. It requires no account or network connection and remains the automatic fallback.
- **ElevenLabs** lets you choose a voice and enter up to 240 characters. The app prepares one MP3 for the chosen voice/message and reuses it for the browser session, avoiding a paid API call on every posture alert.
- **MP3** plays a local MP3 up to 30 MB. The file is not uploaded. Use audio you have the right to play.

The visual alert always remains active. The **Test alert** and **Stop sound** controls make it possible to check or interrupt any audible alert without waiting for posture detection.

## Connect ElevenLabs on macOS

Create a restricted ElevenLabs API key with only the voice-reading and text-to-speech access the integration needs, and set a conservative credit quota. Then run:

```bash
npm run secret:set
```

The command accepts the key through hidden terminal input and stores it in macOS Keychain under the exact service name:

```text
posture-mon/elevenlabs/api-key
```

Restart `npm run dev` after adding or replacing the key. The development launcher reads the key directly from Keychain and supplies it only to the server-side Worker. It is never included in browser JavaScript, browser storage, source code or logs.

For non-macOS local development, use an ignored `.dev.vars` file based on `.dev.vars.example`. Do not commit that file.

## How detection works

Google MediaPipe Pose Landmarker Full and Hand Landmarker run together in a Web Worker so their machine-learning inference does not block the interface. Both models and the WebAssembly runtime are packaged with the app and fetched only from the same origin. The hand tracker is configured for two simultaneous hands; the live preview draws both arms and all 21 landmarks for every detected hand.

For each side of the body, the classifier combines:

1. dedicated hand landmarks close to the mouth/lower-face area;
2. a folded elbow angle; and
3. the elbow sitting below the hand.

The strongest side must exceed the selected sensitivity threshold for the configured hold time. A 400 ms loss-grace window bridges isolated tracking dropouts instead of erasing a nearly complete hold, while a sustained loss still resets it. An eight-second cooldown prevents repeated alerts.

Scoring is continuous rather than hard-gated: dedicated hand-to-face distance, elbow fold and elbow drop contribute to the combined score. The full-body tracker supplies shoulder and elbow geometry, while the dedicated hand tracker prevents a coarse pose wrist estimate from being mistaken for the hand. Supporting wrists with high model presence but low visibility are tolerated because the hand naturally occludes the wrist and lower face in the target pose.

This detects the characteristic body pose, not physical contact between the elbow and desk. A single webcam cannot reliably prove contact with the desk surface.

## Verification

```bash
npm run lint
npm test
npm audit
```

`npm test` covers left/right classifier symmetry, dedicated-hand fusion, simultaneous two-hand reporting, occluded-wrist handling, interrupted and briefly dropped holds, calibration aggregation, versioned calibration persistence and hostile stored-value rejection, bounded privacy-preserving sensor logs, alert timing, cooldown behaviour, ElevenLabs configuration and input boundaries, voice-list sanitisation, the local-only paid API boundary, a production build, server-rendered content, and security headers. Camera permission, live model startup, posture response, diagnostic recording, camera shutdown, audio playback and local file selection also require direct browser exercise.

## Security and privacy

- Camera access starts only after an explicit button press and has a visible live indicator and Stop control.
- Audio is initialised by the same user action to comply with browser autoplay rules.
- Camera permission is limited to this origin; microphone and location access are disabled by Permissions Policy.
- Content Security Policy allows only same-origin resources, the packaged worker and WebAssembly execution required by MediaPipe.
- No frames or derived landmarks are persisted or logged.
- The ElevenLabs API key is used only by same-origin server endpoints and never returned to the browser.
- The ElevenLabs proxy accepts only local-host requests until a deployed version has authentication and a durable rate limiter. Speech generation is also bounded to ten requests per ten minutes in the local Worker.
- Reminder text is trimmed, limited to 240 characters and sent only to the official ElevenLabs API using the low-latency `eleven_flash_v2_5` model.
- Production dependencies have no known findings in the npm audit performed for this version.

## Packaged models

- Google AI Edge Pose Landmarker Full, float16: `public/models/pose_landmarker_full.task`; SHA-256 `5134a3aad27a58b93da0088d431f366da362b44e3ccfbe3462b3827a839011b1`.
- Google AI Edge Hand Landmarker, float16: `public/models/hand_landmarker.task`; SHA-256 `fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1`.
- The previous Pose Landmarker Lite asset remains in the repository as a documented fallback but is not loaded by the current worker.
- Runtime: `@mediapipe/tasks-vision` 1.0.1.

## Current limitations

- Default geometry weights remain an informed starting point. Accepted left and right calibration captures tune the final per-side detection threshold and persist it in the current browser until replaced.
- Brief face touching should be filtered by the hold timer, but sustained scratching or phone poses near the face can still resemble the target posture.
- Browser background throttling makes detection less reliable in a hidden tab.
- ElevenLabs speech depends on network availability, account quota and API availability. The built-in alert takes over when prepared custom audio is unavailable.
- MP3 playback may continue after the posture changes; use **Stop sound** when desired.
- The app is a posture reminder, not a medical device or ergonomic diagnosis.

## Licence

MIT. See [LICENSE](LICENSE).

The packaged Google MediaPipe Pose Landmarker and Hand Landmarker models (`public/models/`) and WebAssembly runtime (`lib/vendor/`, `@mediapipe/tasks-vision`) are distributed by Google under the [Apache License 2.0](MEDIAPIPE-LICENSE.txt). See [contributing](CONTRIBUTING.md) and [security reporting](SECURITY.md).
