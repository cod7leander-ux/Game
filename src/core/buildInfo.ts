import { GAME } from './config';

/**
 * Build metadata stamped in by the build environment (GitHub Actions writes
 * `VITE_BUILD_*` before `npm run build`). Nothing here is authored by hand, so
 * every APK can be traced back to an exact commit and build time. Local builds
 * fall back to readable placeholders instead of failing.
 */
const env = import.meta.env as unknown as Record<string, string | undefined>;

const clean = (value: string | undefined, fallback: string): string => {
  const trimmed = (value ?? '').trim();
  return trimmed.length > 0 ? trimmed : fallback;
};

const nativePlatform = (): string | null => {
  const capacitor = (globalThis as { Capacitor?: { getPlatform?: () => string; isNativePlatform?: () => boolean } })
    .Capacitor;
  if (!capacitor?.isNativePlatform?.()) return null;
  const platform = capacitor.getPlatform?.() ?? 'native';
  return platform === 'android' ? 'Android' : platform;
};

export interface BuildInfo {
  /** Game content version from central config. */
  version: string;
  /** Full or short git commit the bundle was built from. */
  commit: string;
  /** Build date in ISO form, empty for un-stamped local builds. */
  date: string;
  /** Where this bundle runs: "Web", "Android Preview", ... */
  channel: string;
}

/** `2026-11-30T20:50:12Z` → `2026-11-30 20:50 UTC`, so the line stays short on a phone. */
const shortDate = (iso: string): string => {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  return match ? `${match[1]} ${match[2]} UTC` : iso;
};

const platform = nativePlatform();
const commit = clean(env.VITE_BUILD_COMMIT, 'dev');

export const BUILD_INFO: BuildInfo = {
  version: GAME.version,
  commit: commit.length > 12 ? commit.slice(0, 7) : commit,
  date: shortDate(clean(env.VITE_BUILD_DATE, '')),
  channel: clean(env.VITE_BUILD_CHANNEL, platform ? `${platform} Preview` : 'Web'),
};

/** Single line shown in Settings → About, e.g. `Build c733bc8 · 2026-11-30T20:00Z · Android Preview`. */
export const buildStamp = (): string =>
  [BUILD_INFO.commit, BUILD_INFO.date, BUILD_INFO.channel].filter((part) => part.length > 0).join(' · ');
