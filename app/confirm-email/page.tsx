import type { Metadata } from "next";
import Link from "next/link";
import { AccountButton } from "@/components/AccountButton";

export const metadata: Metadata = { title: "Confirm your email address", robots: { index: false } };

/** Shown for every confirmation link that can't be used, so it never reveals whether an account exists. */
export default function ConfirmEmailPage() {
  return <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-6">
    <h1 className="text-xl font-semibold">Your email address isn’t confirmed yet</h1>
    <p className="text-sm leading-relaxed text-neutral-300">Sign in to the account you’re confirming in this browser, then open the link in the email again.</p>
    <p className="text-sm leading-relaxed text-neutral-400">Links work for one hour. If yours is older, open your room’s invite panel and send a new one. If you didn’t ask for this email, you can ignore it.</p>
    <div className="flex flex-wrap items-center gap-3"><AccountButton /><Link href="/" className="text-sm underline underline-offset-2">Go to Knotleaf Desk</Link></div>
  </main>;
}
