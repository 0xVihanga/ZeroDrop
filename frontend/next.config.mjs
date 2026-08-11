validatePublicEnvironment();

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), browsing-topics=(), payment=(), usb=()" },
        ],
      },
    ];
  },
};

export default nextConfig;

function validatePublicEnvironment() {
  const signaling = process.env.NEXT_PUBLIC_SIGNALING_URL;
  if (signaling) {
    let url;
    try {
      url = new URL(signaling);
    } catch {
      throw new Error("NEXT_PUBLIC_SIGNALING_URL must be a valid ws:// or wss:// URL.");
    }
    if (url.protocol !== "ws:" && url.protocol !== "wss:") {
      throw new Error("NEXT_PUBLIC_SIGNALING_URL must use ws:// or wss://.");
    }
    if (url.username || url.password || url.hash) {
      throw new Error("NEXT_PUBLIC_SIGNALING_URL must not contain credentials or a URL fragment.");
    }
  }

  validateUrlList("NEXT_PUBLIC_STUN_URLS", ["stun:", "stuns:"]);
  validateUrlList("NEXT_PUBLIC_TURN_URLS", ["turn:", "turns:"]);
  const turnUsername = process.env.NEXT_PUBLIC_TURN_USERNAME?.trim();
  const turnCredential = process.env.NEXT_PUBLIC_TURN_CREDENTIAL?.trim();
  if (Boolean(turnUsername) !== Boolean(turnCredential)) {
    throw new Error("NEXT_PUBLIC_TURN_USERNAME and NEXT_PUBLIC_TURN_CREDENTIAL must be set together.");
  }

  for (const name of [
    "NEXT_PUBLIC_RTC_CONNECTION_TIMEOUT_MS",
    "NEXT_PUBLIC_DATA_CHANNEL_HIGH_WATER_BYTES",
    "NEXT_PUBLIC_DATA_CHANNEL_LOW_WATER_BYTES",
    "NEXT_PUBLIC_CHUNK_ACK_TIMEOUT_MS",
    "NEXT_PUBLIC_MAX_FILES",
    "NEXT_PUBLIC_MAX_FILE_BYTES",
    "NEXT_PUBLIC_MAX_TOTAL_TRANSFER_BYTES",
    "NEXT_PUBLIC_MAX_FOLDER_ENTRIES",
    "NEXT_PUBLIC_STREAMING_THRESHOLD_BYTES",
  ]) {
    validateInteger(name, 1);
  }
  validateInteger("NEXT_PUBLIC_MAX_CHUNK_RETRIES", 0);

  const debugLogging = process.env.NEXT_PUBLIC_DEBUG_LOGGING;
  if (debugLogging && debugLogging !== "true" && debugLogging !== "false") {
    throw new Error("NEXT_PUBLIC_DEBUG_LOGGING must be true or false.");
  }
}

function validateUrlList(name, protocols) {
  const value = process.env[name];
  if (!value) return;
  for (const item of value.split(",").map((entry) => entry.trim()).filter(Boolean)) {
    if (!protocols.some((protocol) => item.toLowerCase().startsWith(protocol))) {
      throw new Error(`${name} contains an unsupported URL scheme.`);
    }
  }
}

function validateInteger(name, minimum) {
  const value = process.env[name];
  if (!value) return;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new Error(`${name} must be an integer greater than or equal to ${minimum}.`);
  }
}
