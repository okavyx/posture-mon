import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(
  `data:text/javascript,${encodeURIComponent(
    `export async function resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("cloudflare:")) {
        return { shortCircuit: true, url: "data:text/javascript,export default {};" };
      }
      return nextResolve(specifier, context);
    }`,
  )}`,
);

async function loadWorker() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker;
}

async function render() {
  const worker = await loadWorker();

  return worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

test("server-renders the Posture Monitor shell and security policy", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  const contentSecurityPolicy = response.headers.get("content-security-policy") ?? "";
  assert.match(contentSecurityPolicy, /default-src 'self'/);
  assert.match(contentSecurityPolicy, /connect-src 'self'/);
  assert.doesNotMatch(contentSecurityPolicy, /https?:|wss?:/);
  assert.equal(response.headers.get("permissions-policy"), "camera=(self), microphone=(), geolocation=()");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");

  const html = await response.text();
  assert.match(html, /<title>Posture Monitor<\/title>/i);
  assert.match(html, /Catch the slump/);
  assert.match(html, /Start monitoring/);
  assert.match(html, /Choose the consequence/);
  assert.match(html, /Calibrate this camera/);
  assert.match(html, /Live score by anatomical side/);
  assert.match(html, /ElevenLabs/);
  assert.match(html, /Built-in/);
  assert.match(html, /MP3/);
  assert.match(html, /No recording/);
  assert.doesNotMatch(html, /codex-preview|react-loading-skeleton|Your site is taking shape/i);
});

test("reports ElevenLabs as unconfigured without exposing configuration details", async () => {
  const worker = await loadWorker();
  const response = await worker.fetch(
    new Request("http://localhost/api/elevenlabs/status"),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { configured: false });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("keeps the paid ElevenLabs proxy local-only", async () => {
  const worker = await loadWorker();
  const response = await worker.fetch(
    new Request("https://posture.example/api/elevenlabs/status"),
    { ELEVENLABS_API_KEY: "test-secret" },
    { waitUntil() {}, passThroughOnException() {} },
  );

  assert.equal(response.status, 403);
  assert.match((await response.json()).error, /local app/i);
});

test("sanitises the ElevenLabs voice list returned to the browser", async () => {
  const worker = await loadWorker();
  const upstreamRequests = [];
  const response = await worker.fetch(
    new Request("http://localhost/api/elevenlabs/voices"),
    {
      ELEVENLABS_API_KEY: "test-secret",
      ELEVENLABS_API: {
        async fetch(request) {
          upstreamRequests.push(request);
          return Response.json({
            voices: [{ voice_id: "JBFqnCBsd6RMkjVDRZzb", name: "George", category: "premade", labels: { accent: "British" }, preview_url: "https://example.invalid/audio.mp3" }],
          });
        },
      },
    },
    { waitUntil() {}, passThroughOnException() {} },
  );

  assert.equal(response.status, 200);
  assert.equal(upstreamRequests.length, 1);
  assert.equal(upstreamRequests[0].headers.get("xi-api-key"), "test-secret");
  assert.deepEqual(await response.json(), {
    voices: [{ id: "JBFqnCBsd6RMkjVDRZzb", name: "George", category: "premade", labels: { accent: "British" } }],
  });
});

test("validates speech input and proxies only bounded text", async () => {
  const worker = await loadWorker();
  let upstreamBody = null;
  const env = {
    ELEVENLABS_API_KEY: "test-secret",
    ELEVENLABS_API: {
      async fetch(request) {
        upstreamBody = await request.json();
        return new Response(new Uint8Array([73, 68, 51]), { headers: { "Content-Type": "audio/mpeg" } });
      },
    },
  };
  const context = { waitUntil() {}, passThroughOnException() {} };

  const invalid = await worker.fetch(
    new Request("http://localhost/api/elevenlabs/speech", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://localhost" },
      body: JSON.stringify({ voiceId: "bad", text: "" }),
    }),
    env,
    context,
  );
  assert.equal(invalid.status, 400);

  const valid = await worker.fetch(
    new Request("http://localhost/api/elevenlabs/speech", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://localhost" },
      body: JSON.stringify({ voiceId: "JBFqnCBsd6RMkjVDRZzb", text: "  Get off your elbow.  " }),
    }),
    env,
    context,
  );
  assert.equal(valid.status, 200);
  assert.equal(valid.headers.get("content-type"), "audio/mpeg");
  assert.deepEqual(upstreamBody, { text: "Get off your elbow.", model_id: "eleven_flash_v2_5" });
});
