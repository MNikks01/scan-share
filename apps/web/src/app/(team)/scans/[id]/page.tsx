import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { apiGet, Id, ScanOneSchema, ShareListSchema, ViewOneSchema } from "@/lib/api";
import { bytes, extent, points, STATUS_TEXT, STATUS_TONE, when } from "@/lib/format";
import { quiet } from "@/lib/styles";
import { deleteScan, revokeShare } from "../../../actions";
import { AutoRefresh, ShareForm } from "../../../forms";
import { Badge, Empty, Table, Td, Tile } from "../../../ui";
import { Viewer } from "../../../viewer";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const id = Id.safeParse((await params).id);
  const s = id.success ? await apiGet(`/v1/scans/${id.data}`, ScanOneSchema) : null;
  return { title: s?.scan.name ?? "Scan" };
}

export default async function ScanPage({ params }: Props) {
  const id = Id.safeParse((await params).id);
  if (!id.success) notFound();
  const one = await apiGet(`/v1/scans/${id.data}`, ScanOneSchema);
  if (!one) notFound();
  const { scan } = one;
  const [view, shares] = await Promise.all([
    scan.status === "ready" ? apiGet(`/v1/scans/${scan.id}/view`, ViewOneSchema) : null,
    apiGet(`/v1/scans/${scan.id}/shares`, ShareListSchema),
  ]);
  return (
    <div className="space-y-8">
      {scan.status === "queued" || scan.status === "converting" ? <AutoRefresh seconds={2} /> : null}
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">{scan.name}</h1>
        <Badge tone={STATUS_TONE[scan.status]}>{STATUS_TEXT[scan.status]}</Badge>
        <span className="text-sm text-zinc-600 dark:text-zinc-400">
          {scan.filename}, {bytes(scan.sizeBytes)}, uploaded {when(scan.createdAt)}
        </span>
      </div>
      {scan.status === "failed" ? (
        <p className="rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-300">
          This file could not be read: {scan.error}
        </p>
      ) : null}
      {view ? (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <Tile
              label="Points"
              value={points(view.view.pointsIn)}
              note={view.view.pointsKept < view.view.pointsIn ? `${points(view.view.pointsKept)} shown, evenly spread` : "all shown"}
            />
            <Tile label="Size" value={extent(view.view.bounds)} note="width × depth × height" />
            <Tile label="Colour" value={view.view.hasColor ? "From the scan" : "By height"} />
          </div>
          <Viewer view={view.view} />
        </>
      ) : scan.status !== "failed" ? (
        <p className="text-sm text-zinc-600 dark:text-zinc-400">Converting the scan for the browser. This page updates by itself.</p>
      ) : null}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Share links</h2>
        {scan.status === "ready" ? (
          <ShareForm scanId={scan.id} />
        ) : (
          <p className="text-sm text-zinc-600">Links can be made once the scan is ready.</p>
        )}
        <Table
          head={["For", "Expires", "Views", "Last opened", ""]}
          empty={shares?.shares.length ? undefined : <Empty cols={5}>No links yet.</Empty>}
        >
          {shares?.shares.map((s) => (
            <tr key={s.id}>
              <Td>{s.label ?? <span className="text-zinc-500">No label</span>}</Td>
              <Td>{s.revokedAt ? <Badge tone="neutral">Turned off</Badge> : s.expiresAt ? when(s.expiresAt) : "Never"}</Td>
              <Td className="tabular-nums">{s.views}</Td>
              <Td className="text-zinc-600 dark:text-zinc-400">{s.lastViewedAt ? when(s.lastViewedAt) : "–"}</Td>
              <Td>
                {s.revokedAt ? null : (
                  <form action={revokeShare}>
                    <input type="hidden" name="id" value={s.id} />
                    <input type="hidden" name="scanId" value={scan.id} />
                    <button className={quiet}>Turn off</button>
                  </form>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      </section>

      <form action={deleteScan}>
        <input type="hidden" name="id" value={scan.id} />
        <button className={`${quiet} text-red-700 dark:text-red-400`}>Delete this scan and its links</button>
      </form>
    </div>
  );
}
