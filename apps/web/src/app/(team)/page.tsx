import Link from "next/link";
import { apiGet, configured, ScanListSchema } from "@/lib/api";
import { bytes, points, STATUS_TEXT, STATUS_TONE, when } from "@/lib/format";
import { AutoRefresh, UploadForm } from "../forms";
import { Badge, Empty, NeedsKey, Table, Td } from "../ui";

export default async function Scans() {
  if (!configured()) return <NeedsKey />;
  const list = (await apiGet("/v1/scans?limit=50", ScanListSchema))!;
  const busy = list.scans.some((s) => s.status === "queued" || s.status === "converting");
  return (
    <div className="space-y-8">
      {busy ? <AutoRefresh seconds={3} /> : null}
      <div>
        <h1 className="text-2xl font-semibold">Scans</h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Upload a point cloud, then share it as a link your client opens in any browser. Nothing to install.
        </p>
      </div>
      <UploadForm />
      <Table
        head={["Scan", "Status", "Points", "File", "Uploaded"]}
        empty={list.scans.length ? undefined : <Empty cols={5}>No scans yet.</Empty>}
      >
        {list.scans.map((s) => (
          <tr key={s.id}>
            <Td>
              <Link href={`/scans/${s.id}`} className="font-medium underline-offset-2 hover:underline">
                {s.name}
              </Link>
            </Td>
            <Td>
              <Badge tone={STATUS_TONE[s.status]}>{STATUS_TEXT[s.status]}</Badge>
            </Td>
            <Td className="tabular-nums">{s.pointsIn === null ? "–" : points(s.pointsIn)}</Td>
            <Td className="text-zinc-600 dark:text-zinc-400">
              {s.filename}, {bytes(s.sizeBytes)}
            </Td>
            <Td className="text-zinc-600 dark:text-zinc-400">{when(s.createdAt)}</Td>
          </tr>
        ))}
      </Table>
    </div>
  );
}
