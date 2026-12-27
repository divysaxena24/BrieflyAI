import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getAuthUserId } from "@/lib/auth";
import { registry } from "@/lib/services/integrations/registry";
import { logger } from "@/lib/logger";
import { getGoogleRedirectUri } from "@/lib/services/integrations/googleProvider";
import { getSafeNextPath } from "@/lib/services/integrations/redirectUri";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  // Bootstrap providers explicitly
  registry.bootstrapProviders();

  const cookieStore = await cookies();

  // Ensure user is signed in
  const userId = await getAuthUserId();
  if (!userId) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const platform = url.searchParams.get("platform") ?? "google";
  const next = getSafeNextPath(url.searchParams.get("next"), "/dashboard");

  const provider = registry.getProvider("google");
  const res = await provider.connect({ userId, platform });
  const payload = res.payload ?? {};
  const authUrl = (payload as any).authUrl;
  const state = (payload as any).state;

  if (!authUrl || !state) {
    logger.error("Google connect: missing authUrl or state");
    return NextResponse.json({ message: "Could not initiate OAuth" }, { status: 500 });
  }

  logger.info("Google connect initiated", {
    userId,
    platform,
    redirectUri: getGoogleRedirectUri(),
  });

  try {
    const cookieVal = JSON.stringify({ state, platform, next });
    cookieStore.set("briefly_oauth_state", cookieVal, { httpOnly: true, path: "/", sameSite: "lax" });
  } catch (err) {
    logger.debug("Could not set oauth_state cookie", { error: err });
  }

  return NextResponse.redirect(authUrl);
}
