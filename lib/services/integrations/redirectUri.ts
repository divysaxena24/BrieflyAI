/**
 * Shared OAuth redirect URI resolution and safe post-auth redirect validation.
 */

const PRODUCTION_FALLBACK_ORIGIN = "https://briefly-ai-tau.vercel.app";
const LOCAL_FALLBACK_ORIGIN = "http://localhost:3000";

/**
 * Resolves the canonical OAuth callback URL for a provider.
 *
 * Resolution order:
 * 1. Explicit env var value (trimmed, trailing slashes removed).
 * 2. Vercel production system env `VERCEL_PROJECT_PRODUCTION_URL`.
 * 3. Vercel deployment system env `VERCEL_URL`.
 * 4. Canonical production origin when `NODE_ENV === "production"`.
 * 5. Local development origin `http://localhost:3000`.
 */
export function resolveOAuthRedirectUri(envVarValue: string | undefined, callbackPath: string): string {
  const normalizedPath = callbackPath.startsWith("/") ? callbackPath : `/${callbackPath}`;

  const envUri = envVarValue?.trim();
  if (envUri) {
    return envUri.replace(/\/+$/, "");
  }

  const vercelProd = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (vercelProd) {
    const host = vercelProd.replace(/^https?:\/\//, "").replace(/\/+$/, "");
    return `https://${host}${normalizedPath}`;
  }

  const vercelUrl = process.env.VERCEL_URL?.trim();
  if (vercelUrl) {
    const host = vercelUrl.replace(/^https?:\/\//, "").replace(/\/+$/, "");
    return `https://${host}${normalizedPath}`;
  }

  if (process.env.NODE_ENV === "production") {
    return `${PRODUCTION_FALLBACK_ORIGIN}${normalizedPath}`;
  }

  return `${LOCAL_FALLBACK_ORIGIN}${normalizedPath}`;
}

/**
 * Ensures a `next` redirect target is a safe, same-origin relative path.
 * Rejects absolute URLs, protocol-relative URLs (`//evil.com`), backslashes,
 * and empty strings to prevent open redirects and `new URL()` errors.
 */
export function getSafeNextPath(candidate: string | null | undefined, fallback = "/dashboard"): string {
  const trimmed = candidate?.trim();
  if (!trimmed) return fallback;
  if (!trimmed.startsWith("/")) return fallback;
  if (trimmed.startsWith("//")) return fallback;
  if (trimmed.includes("\\")) return fallback;
  return trimmed;
}

