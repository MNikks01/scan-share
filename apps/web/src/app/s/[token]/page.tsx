import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { apiGet, SharedSchema } from "@/lib/api";
import { extent, points, when } from "@/lib/format";
import { Viewer } from "../../viewer";

type Props = { params: Promise<{ token: string }> };

export const metadata: Metadata = { title: "Shared scan" };

/** The page a client opens from a link: the scan and nothing else, no sign-in. */
export default async function SharedScan({ params }: Props) {
  const { token } = await params;
  if (!/^[\w-]{43}$/.test(token)) notFound();
  // The API limits link opens per address, so it needs the viewer's, not this server's.
  const ip = (await headers()).get("x-forwarded-for");
  const shared = await apiGet(`/v1/shared/${token}`, SharedSchema, fetch, ip ? { "x-forwarded-for": ip } : {});
  if (!shared) notFound();
  const { view, expiresAt } = shared;
  return (
    <main className="mx-auto max-w-6xl space-y-4 px-4 py-6">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h1 className="text-2xl font-semibold">{view.name}</h1>
        <span className="text-sm text-zinc-600 dark:text-zinc-400">
          {points(view.pointsIn)}, {extent(view.bounds)}
          {expiresAt ? `. This link works until ${when(expiresAt)}.` : "."}
        </span>
      </div>
      <Viewer view={view} />
      <p className="text-xs text-zinc-500">Shared with Scan Share. Measurements are in the scan&apos;s own units.</p>
    </main>
  );
}
