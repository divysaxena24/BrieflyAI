import type { Metadata } from "next";
import { ClerkProvider } from "@clerk/nextjs";
import { getCurrentUser } from "@/lib/auth";
import Link from "next/link";
import { ConfirmationProvider } from "@/components/ConfirmationDialog";
import "./globals.css";

export const metadata: Metadata = {
  title: "BrieflyAI - Your AI Personal Agent",
  description:
    "Connect your Gmail, Telegram, and more accounts. BrieflyAI generates smart summaries, sets reminders, and keeps you organized across all your platforms.",
  keywords: [
    "AI personal agent",
    "email summarizer",
    "smart reminders",
    "Gmail",
    "Telegram",
    "GitHub",
    "Discord",
    "productivity",
  ],
  openGraph: {
    title: "BrieflyAI — Your AI Personal Agent",
    description:
      "Connect all your messaging platforms and let AI handle the summaries, reminders, and organization.",
    type: "website",
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const currentUser = await getCurrentUser();

  return (
    <ClerkProvider
      signInFallbackRedirectUrl="/dashboard"
      signUpFallbackRedirectUrl="/dashboard"
      signInForceRedirectUrl="/dashboard"
      signUpForceRedirectUrl="/dashboard"
    >
      <html
        lang="en"
        className="h-full scroll-smooth antialiased"
        suppressHydrationWarning
      >
        <head />
        <body className="min-h-full flex flex-col">
          {/* Global confirmation dialog for all destructive actions */}
          <ConfirmationProvider>
            {/* Top banner when authenticated */}
            {currentUser && (
              <div className="border-b border-brand-200 bg-brand-50 dark:border-brand-900 dark:bg-brand-950/30">
                <div className="mx-auto flex h-9 max-w-7xl items-center justify-between px-4 sm:px-6">
                  <span className="min-w-0 flex-1 truncate text-xs text-brand-700 dark:text-brand-300">
                    Signed in as {currentUser.fullName ?? currentUser.email ?? "User"}
                  </span>
                  <Link
                    href="/dashboard"
                    className="ml-4 shrink-0 text-xs font-medium text-brand-600 hover:text-brand-500 dark:text-brand-400"
                  >
                    Dashboard &rarr;
                  </Link>
                </div>
              </div>
            )}
            {children}
          </ConfirmationProvider>
        </body>
      </html>
    </ClerkProvider>
  );
}
