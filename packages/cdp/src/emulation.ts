import type { CdpSession } from "./client";

/** What a tab pretends to be. Every field is optional; an empty state is the real browser. */
export interface Emulation {
  /** Name of the preset the size came from, for display. */
  preset?: string;
  width?: number;
  height?: number;
  dpr?: number;
  mobile?: boolean;
  userAgent?: string;
  locale?: string;
  timezone?: string;
  /** Bypass the HTTP cache. */
  cacheDisabled?: boolean;
  /** Network throttling preset. */
  network?: "offline" | "slow3g" | "fast3g";
}

export interface DevicePreset {
  width: number;
  height: number;
  dpr: number;
  mobile: boolean;
  userAgent?: string;
}

const MOBILE_UA_IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const MOBILE_UA_ANDROID = "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
const MOBILE_UA_IPAD = "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

export const DEVICE_PRESETS: Record<string, DevicePreset> = {
  "iphone-14": { width: 390, height: 844, dpr: 3, mobile: true, userAgent: MOBILE_UA_IOS },
  "pixel-7": { width: 412, height: 915, dpr: 2.625, mobile: true, userAgent: MOBILE_UA_ANDROID },
  "ipad-air": { width: 820, height: 1180, dpr: 2, mobile: true, userAgent: MOBILE_UA_IPAD },
  laptop: { width: 1280, height: 800, dpr: 1, mobile: false },
};

export const SIZE_MIN = 1;
export const SIZE_MAX = 10000;
export const DPR_MIN = 1;
export const DPR_MAX = 10;

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
export const clampSize = (n: number): number => clamp(Math.round(n), SIZE_MIN, SIZE_MAX);
export const clampDpr = (n: number): number => clamp(n, DPR_MIN, DPR_MAX);

export interface EmulationInput extends Emulation {}

/** The tab's whole emulation from the tool arguments: the preset first, explicit fields override; sizes and dpr clamped. Unknown preset throws. */
export function resolveEmulation(input: EmulationInput): Emulation {
  const out: Emulation = {};
  if (input.preset !== undefined) {
    const p = DEVICE_PRESETS[input.preset];
    if (!p) throw new Error(`Unknown preset ${input.preset} (${Object.keys(DEVICE_PRESETS).join(", ")}).`);
    out.preset = input.preset;
    out.width = p.width;
    out.height = p.height;
    out.dpr = p.dpr;
    out.mobile = p.mobile;
    if (p.userAgent) out.userAgent = p.userAgent;
  }
  if (input.width !== undefined) out.width = input.width;
  if (input.height !== undefined) out.height = input.height;
  if (input.dpr !== undefined) out.dpr = input.dpr;
  if (input.mobile !== undefined) out.mobile = input.mobile;
  if (input.userAgent !== undefined) out.userAgent = input.userAgent;
  if (input.locale !== undefined) out.locale = input.locale;
  if (input.timezone !== undefined) out.timezone = input.timezone;
  if (input.cacheDisabled !== undefined) out.cacheDisabled = input.cacheDisabled;
  if (input.network !== undefined) out.network = input.network;
  if (out.width !== undefined) out.width = clampSize(out.width);
  if (out.height !== undefined) out.height = clampSize(out.height);
  if (out.width !== undefined || out.height !== undefined || out.dpr !== undefined) out.dpr = clampDpr(out.dpr ?? 1);
  return out;
}

/** Network.emulateNetworkConditions parameters per preset (throughput in bytes/s: kbit/s x 125; latency in ms). */
export const NETWORK_CONDITIONS: Record<NonNullable<Emulation["network"]>, { offline: boolean; latency: number; downloadThroughput: number; uploadThroughput: number }> = {
  offline: { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
  slow3g: { offline: false, latency: 2000, downloadThroughput: 50 * 125, uploadThroughput: 50 * 125 },
  fast3g: { offline: false, latency: 562, downloadThroughput: Math.round(1600 * 125 * 0.9), uploadThroughput: Math.round(750 * 125 * 0.9) },
};

/** Applies the user agent, locale and timezone parts (the size is applied with the screencast); empty values reset. */
export async function applyEmulation(session: CdpSession, e: Emulation): Promise<void> {
  const quiet = (m: string, p: object) => session.send(m, p).catch(() => undefined);
  await Promise.all([
    quiet("Emulation.setUserAgentOverride", { userAgent: e.userAgent ?? "" }),
    quiet("Emulation.setLocaleOverride", e.locale ? { locale: e.locale } : {}),
    quiet("Emulation.setTimezoneOverride", { timezoneId: e.timezone ?? "" }),
    quiet("Network.setCacheDisabled", { cacheDisabled: !!e.cacheDisabled }),
    quiet("Network.emulateNetworkConditions", e.network ? NETWORK_CONDITIONS[e.network] : { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }),
  ]);
}
