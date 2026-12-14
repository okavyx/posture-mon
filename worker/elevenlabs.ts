const ELEVENLABS_API_ORIGIN = "https://api.elevenlabs.io";
const MAX_TEXT_LENGTH = 240;
const REQUEST_WINDOW_MS = 10 * 60 * 1_000;
const REQUEST_LIMIT = 10;

interface VoiceRecord {
  voice_id?: unknown;
  name?: unknown;
  category?: unknown;
  labels?: unknown;
}

export interface ElevenLabsEnv {
  ELEVENLABS_API_KEY?: string;
  ELEVENLABS_API?: {
    fetch(request: Request): Promise<Response>;
  };
}

interface SpeechInput {
  voiceId: string;
  text: string;
}

const requestHistory = new Map<string, number[]>();

function json(body: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      ...headers,
    },
  });
}

function isLocalHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  return !origin || origin === new URL(request.url).origin;
}

function apiRequest(env: ElevenLabsEnv, path: string, init?: RequestInit): Promise<Response> {
  const request = new Request(`${ELEVENLABS_API_ORIGIN}${path}`, init);
  return env.ELEVENLABS_API?.fetch(request) ?? fetch(request);
}

function cleanLabelMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter((entry): entry is [string, string] => typeof entry[1] === "string")
      .slice(0, 8)
      .map(([key, label]) => [key.slice(0, 40), label.slice(0, 80)]),
  );
}

function parseSpeechInput(value: unknown): SpeechInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { voiceId, text } = value as Record<string, unknown>;
  if (typeof voiceId !== "string" || !/^[A-Za-z0-9_-]{10,64}$/.test(voiceId)) return null;
  if (typeof text !== "string") return null;
  const trimmedText = text.trim();
  if (!trimmedText || trimmedText.length > MAX_TEXT_LENGTH) return null;
  return { voiceId, text: trimmedText };
}

function clientKey(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? "local";
}

function exceedsRateLimit(request: Request): boolean {
  const now = Date.now();
  const key = clientKey(request);
  const recent = (requestHistory.get(key) ?? []).filter((timestamp) => now - timestamp < REQUEST_WINDOW_MS);
  if (recent.length >= REQUEST_LIMIT) {
    requestHistory.set(key, recent);
    return true;
  }
  recent.push(now);
  requestHistory.set(key, recent);
  return false;
}

function upstreamError(status: number): Response {
  if (status === 401 || status === 403) {
    return json({ error: "ElevenLabs rejected the configured API key or its permissions." }, 502);
  }
  if (status === 429) {
    return json({ error: "ElevenLabs is rate limiting this account. Try again shortly." }, 503, { "Retry-After": "60" });
  }
  return json({ error: "ElevenLabs is temporarily unavailable." }, 502);
}

export async function handleElevenLabs(request: Request, env: ElevenLabsEnv): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/api/elevenlabs/")) return null;

  // This integration deliberately remains local-only until a deployed version
  // has authentication and a durable rate limiter to protect paid API credits.
  if (!isLocalHostname(url.hostname)) {
    return json({ error: "ElevenLabs alerts are available only in the local app." }, 403);
  }

  if (url.pathname === "/api/elevenlabs/status" && request.method === "GET") {
    return json({ configured: Boolean(env.ELEVENLABS_API_KEY) });
  }

  if (!env.ELEVENLABS_API_KEY) {
    return json({ error: "ElevenLabs is not configured on this Mac." }, 503);
  }

  if (url.pathname === "/api/elevenlabs/voices" && request.method === "GET") {
    let response: Response;
    try {
      response = await apiRequest(
        env,
        "/v2/voices?page_size=100&sort=name&sort_direction=asc&include_total_count=false",
        { headers: { Accept: "application/json", "xi-api-key": env.ELEVENLABS_API_KEY } },
      );
    } catch {
      return json({ error: "ElevenLabs could not be reached." }, 502);
    }
    if (!response.ok) return upstreamError(response.status);

    let payload: { voices?: VoiceRecord[] };
    try {
      payload = await response.json() as { voices?: VoiceRecord[] };
    } catch {
      return json({ error: "ElevenLabs returned an unreadable voice list." }, 502);
    }

    const voices = (Array.isArray(payload.voices) ? payload.voices : [])
      .flatMap((voice) => {
        if (typeof voice.voice_id !== "string" || typeof voice.name !== "string") return [];
        return [{
          id: voice.voice_id.slice(0, 64),
          name: voice.name.slice(0, 100),
          category: typeof voice.category === "string" ? voice.category.slice(0, 40) : "voice",
          labels: cleanLabelMap(voice.labels),
        }];
      })
      .slice(0, 100);

    return json({ voices });
  }

  if (url.pathname === "/api/elevenlabs/speech" && request.method === "POST") {
    if (!isSameOrigin(request)) return json({ error: "Cross-origin requests are not allowed." }, 403);
    if (Number(request.headers.get("Content-Length") ?? 0) > 2_048) {
      return json({ error: "The request is too large." }, 413);
    }
    if (exceedsRateLimit(request)) {
      return json({ error: "Too many voice generations. Try again in a few minutes." }, 429, { "Retry-After": "600" });
    }

    let input: SpeechInput | null;
    try {
      input = parseSpeechInput(await request.json());
    } catch {
      input = null;
    }
    if (!input) {
      return json({ error: `Choose a valid voice and enter between 1 and ${MAX_TEXT_LENGTH} characters.` }, 400);
    }

    let response: Response;
    try {
      response = await apiRequest(
        env,
        `/v1/text-to-speech/${encodeURIComponent(input.voiceId)}?output_format=mp3_44100_128`,
        {
          method: "POST",
          headers: {
            Accept: "audio/mpeg",
            "Content-Type": "application/json",
            "xi-api-key": env.ELEVENLABS_API_KEY,
          },
          body: JSON.stringify({ text: input.text, model_id: "eleven_flash_v2_5" }),
        },
      );
    } catch {
      return json({ error: "ElevenLabs could not be reached." }, 502);
    }
    if (!response.ok) return upstreamError(response.status);

    return new Response(response.body, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "audio/mpeg",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  return json({ error: "Not found." }, 404);
}
