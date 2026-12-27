import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { getGoogleRedirectUri } from "@/lib/services/integrations/googleProvider";

describe("getGoogleRedirectUri", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("returns explicit GOOGLE_REDIRECT_URI when set", () => {
    process.env.GOOGLE_REDIRECT_URI = "http://localhost:3000/api/integrations/google-callback";
    expect(getGoogleRedirectUri()).toBe("http://localhost:3000/api/integrations/google-callback");
  });

  it("trims whitespace and removes trailing slashes from GOOGLE_REDIRECT_URI", () => {
    process.env.GOOGLE_REDIRECT_URI = "  https://briefly-ai-tau.vercel.app/api/integrations/google-callback/  ";
    expect(getGoogleRedirectUri()).toBe("https://briefly-ai-tau.vercel.app/api/integrations/google-callback");
  });

  it("uses production URL when GOOGLE_REDIRECT_URI is set to production", () => {
    process.env.GOOGLE_REDIRECT_URI = "https://briefly-ai-tau.vercel.app/api/integrations/google-callback";
    expect(getGoogleRedirectUri()).toBe("https://briefly-ai-tau.vercel.app/api/integrations/google-callback");
  });

  it("falls back to VERCEL_PROJECT_PRODUCTION_URL if GOOGLE_REDIRECT_URI is missing", () => {
    delete process.env.GOOGLE_REDIRECT_URI;
    process.env.VERCEL_PROJECT_PRODUCTION_URL = "briefly-ai-tau.vercel.app";
    expect(getGoogleRedirectUri()).toBe("https://briefly-ai-tau.vercel.app/api/integrations/google-callback");
  });

  it("falls back to VERCEL_URL if GOOGLE_REDIRECT_URI and VERCEL_PROJECT_PRODUCTION_URL are missing", () => {
    delete process.env.GOOGLE_REDIRECT_URI;
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    process.env.VERCEL_URL = "briefly-ai-tau-divy.vercel.app";
    expect(getGoogleRedirectUri()).toBe("https://briefly-ai-tau-divy.vercel.app/api/integrations/google-callback");
  });

  it("falls back to production canonical domain if NODE_ENV is production and env vars missing", () => {
    delete process.env.GOOGLE_REDIRECT_URI;
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    delete process.env.VERCEL_URL;
    process.env.NODE_ENV = "production";
    expect(getGoogleRedirectUri()).toBe("https://briefly-ai-tau.vercel.app/api/integrations/google-callback");
  });

  it("falls back to localhost:3000 in development if no env vars are present", () => {
    delete process.env.GOOGLE_REDIRECT_URI;
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    delete process.env.VERCEL_URL;
    process.env.NODE_ENV = "development";
    expect(getGoogleRedirectUri()).toBe("http://localhost:3000/api/integrations/google-callback");
  });
});
