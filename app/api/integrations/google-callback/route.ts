import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { ensureAppUser, getAuthUserId } from "@/lib/auth";
import { registry } from "@/lib/services/integrations/registry";
import { logger } from "@/lib/logger";
import { db, integrations, oauthTokens } from "@/lib/db";
import { eq } from "drizzle-orm";
import { getUserIntegrationByPlatform, createIntegration, updateIntegrationStatus, logActivity } from "@/lib/db/queries";
import { fetchGoogleUserInfo } from "@/lib/services/google-userinfo";
import { getGoogleRedirectUri } from "@/lib/services/integrations/googleProvider";
import { getSafeNextPath } from "@/lib/services/integrations/redirectUri";
import { syncPlatformDocuments } from "@/lib/ai/rag";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  // Bootstrap providers
  registry.bootstrapProviders();

  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  // Retrieve and validate state cookie
  const cookieStore = await cookies();
  const raw = cookieStore.get("briefly_oauth_state")?.value;
  if (!raw) {
    logger.warn("Google callback: missing state cookie");
    return NextResponse.json({ message: "Invalid state" }, { status: 400 });
  }

  let parsed: any = null;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    logger.warn("Google callback: malformed state cookie", { err });
    return NextResponse.json({ message: "Invalid state" }, { status: 400 });
  }

  if (!state || parsed.state !== state) {
    logger.warn("Google callback: state mismatch", { state, cookieState: parsed.state });
    return NextResponse.json({ message: "Invalid state" }, { status: 400 });
  }

  if (!code) {
    logger.warn("Google callback: missing code");
    return NextResponse.json({ message: "Missing authorization code" }, { status: 400 });
  }

  const platform = parsed.platform ?? "google";

  // Resolve the application user from the authenticated session
  const authUserId = await getAuthUserId();
  if (!authUserId) {
    logger.warn("Google callback: not authenticated");
    return NextResponse.json({ message: "Not authenticated" }, { status: 401 });
  }

  const appUser = await ensureAppUser();
  if (!appUser) {
    logger.error("Google callback: application user not found", { authUserId });
    return NextResponse.json({ message: "Application user not found" }, { status: 404 });
  }

  const userId = appUser.id;

  // Exchange code for tokens
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim() ?? "";
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "";
  const redirectUri = getGoogleRedirectUri();

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });

  const tokenJson = await tokenRes.json();
  if (!tokenRes.ok) {
    logger.error("Google token exchange failed", { tokenJson, redirectUri });
    return NextResponse.json({ message: "Token exchange failed", details: tokenJson }, { status: 500 });
  }

  const { access_token, refresh_token, expires_in, scope } = tokenJson as any;

  // Upsert integration record for the provided platform (keep platform like 'gmail' so UI remains compatible)
  let integration = await getUserIntegrationByPlatform(userId, platform);
  if (!integration) {
    integration = await createIntegration({ userId, platform, permissions: "read", metadata: JSON.stringify({ provider: "google" }) });
  }

  // Fetch Google account info and store email/name
  const userInfo = await fetchGoogleUserInfo(access_token);
  if (userInfo) {
    await db
      .update(integrations)
      .set({
        accountEmail: userInfo.email,
        accountName: userInfo.name,
        metadata: JSON.stringify({
          provider: "google",
          accountEmail: userInfo.email,
          accountName: userInfo.name,
          avatarUrl: userInfo.picture,
        }),
        updatedAt: new Date(),
      })
      .where(eq(integrations.id, integration.id));
    logger.info("Google account info stored", {
      email: userInfo.email,
      platform,
      integrationId: integration.id,
    });
  }

  // Upsert oauth_tokens
  const expiresAt = expires_in ? new Date(Date.now() + Number(expires_in) * 1000) : null;
  const existing = await db.select().from(oauthTokens).where(eq(oauthTokens.integrationId, integration.id)).limit(1);
  if (existing.length > 0) {
    await db.update(oauthTokens).set({ accessToken: access_token, refreshToken: refresh_token, scope, expiresAt, updatedAt: new Date() }).where(eq(oauthTokens.integrationId, integration.id)).returning();
  } else {
    await db.insert(oauthTokens).values({ integrationId: integration.id, accessToken: access_token, refreshToken: refresh_token, scope, expiresAt }).returning();
  }

  // Update integration status to connected
  await updateIntegrationStatus(integration.id, "connected");

  // Clear state cookie
  try {
    cookieStore.delete("briefly_oauth_state");
  } catch (err) {
    logger.debug("Could not clear oauth_state cookie", { err });
  }

  // Log the connection activity
  try {
    await logActivity({
      userId,
      platform,
      action: `Connected ${platform.charAt(0).toUpperCase() + platform.slice(1)}`,
      details: `Successfully connected via Google OAuth`,
      integrationId: integration.id,
      metadata: { scopes: scope },
    });
  } catch (logErr) {
    logger.debug("Failed to log activity", { error: String(logErr) });
  }

  logger.info("Google OAuth connected", { userId, platform, integrationId: integration.id });

  // Trigger best-effort initial RAG sync for Google platforms without blocking redirect.
  void Promise.allSettled([
    syncPlatformDocuments(userId, "gmail"),
    syncPlatformDocuments(userId, "calendar"),
    syncPlatformDocuments(userId, "drive"),
  ]).catch(() => {});

  const redirectTarget = getSafeNextPath(parsed.next ?? url.searchParams.get("next"), "/dashboard");
  const redirectUrl = new URL(redirectTarget, request.url);
  return NextResponse.redirect(redirectUrl);
}
