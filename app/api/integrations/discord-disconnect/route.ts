import { NextResponse } from "next/server";
import { ensureAppUser, getAuthUserId } from "@/lib/auth";
import { registry } from "@/lib/services/integrations/registry";
import { logger } from "@/lib/logger";
import { getUserIntegrationByPlatform, logActivity } from "@/lib/db/queries";
import discordTokenManager from "@/lib/services/integrations/discordTokenManager";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  registry.bootstrapProviders();

  const authUserId = await getAuthUserId();
  if (!authUserId) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

  // Convert Clerk auth ID → application user UUID (integrations.user_id references users.id)
  const appUser = await ensureAppUser();
  if (!appUser) return NextResponse.json({ message: "Application user not found" }, { status: 404 });
  const userId = appUser.id;

  const url = new URL(request.url);
  const platform = url.searchParams.get("platform") ?? "discord";

  const integration = await getUserIntegrationByPlatform(userId, platform);
  if (!integration) return NextResponse.json({ message: "No integration found" }, { status: 404 });

  // Delegate to provider disconnect (marks integration not-connected)
  const provider = registry.getProvider("discord");
  await provider.disconnect({ integrationId: integration.id, userId });

  // Invalidate the stored OAuth token (best-effort revoke + clears tokens + marks not-connected)
  await discordTokenManager.invalidate(integration.id);

  // Log the disconnection activity
  try {
    await logActivity({
      userId,
      platform,
      action: `Disconnected ${platform.charAt(0).toUpperCase() + platform.slice(1)}`,
      details: `Integration disconnected by user`,
      integrationId: integration.id,
      metadata: {},
    });
  } catch (logErr) {
    logger.debug("Failed to log activity", { error: String(logErr) });
  }

  logger.info("Discord disconnected", { userId, integrationId: integration.id, platform });

  return NextResponse.json({ message: "Disconnected" });
}
