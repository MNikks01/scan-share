"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState, type ReactNode } from "react";
import { box, button, input, quiet } from "@/lib/styles";
import { createShare, finishUpload, startUpload, type FormState } from "./actions";

const wide = `${input} w-full`;
const Field = ({ name, children }: { name: string; children: ReactNode }) => (
  <label className="flex min-w-0 flex-col gap-1 text-sm">
    {name}
    {children}
  </label>
);

/** Reloads the server-rendered page on an interval while something is still changing. */
export function AutoRefresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds]);
  return null;
}

/** PUTs the file to the signed URL with progress; XHR, because fetch reports no upload progress. */
function put(url: string, file: File, onProgress: (fraction: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`storage answered ${xhr.status}`)));
    xhr.onerror = () => reject(new Error("the connection to storage failed"));
    xhr.send(file);
  });
}

/** The file goes from the browser straight to object storage; only its name and size pass through the app. */
export function UploadForm() {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    setError(null);
    setProgress(0);
    try {
      const started = await startUpload({
        name: name.trim() || file.name.replace(/\.[^.]+$/, ""),
        filename: file.name,
        sizeBytes: file.size,
      });
      if (!started.ok) throw new Error(started.error);
      await put(started.url, file, setProgress);
      const done = await finishUpload(started.id);
      if (!done.ok) throw new Error(done.error);
      router.push(`/scans/${started.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "the upload failed");
      setProgress(null);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className={box}>
      <div className="grid gap-3 sm:grid-cols-[2fr_3fr]">
        <Field name="Point cloud (.las or .xyz)">
          <input
            type="file"
            accept=".las,.xyz,.txt,.pts"
            required
            className="text-sm"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        </Field>
        <Field name="Name">
          <input
            className={wide}
            maxLength={120}
            placeholder="e.g. Warehouse, level 2"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button disabled={!file || progress !== null} className={button}>
          {progress === null ? "Upload" : `Uploading ${Math.round(progress * 100)}%`}
        </button>
        <p role="status" className="min-w-0 text-sm break-words text-red-700 dark:text-red-400">
          {error}
        </p>
      </div>
    </form>
  );
}

export function ShareForm({ scanId }: { scanId: number }) {
  const [state, action, pending] = useActionState(createShare, { error: null } satisfies FormState);
  const [copied, setCopied] = useState(false);
  return (
    <form action={action} className={box}>
      <input type="hidden" name="scanId" value={scanId} />
      <div className="grid gap-3 sm:grid-cols-[3fr_2fr]">
        <Field name="Who is it for">
          <input name="label" className={wide} maxLength={80} placeholder="e.g. Client: site manager" />
        </Field>
        <Field name="Link works for">
          <select name="expiresInDays" className={input} defaultValue="30">
            <option value="7">7 days</option>
            <option value="30">30 days</option>
            <option value="90">90 days</option>
            <option value="">Until turned off</option>
          </select>
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button disabled={pending} className={button}>
          {pending ? "Working…" : "Make a link"}
        </button>
        <p role="status" className="min-w-0 text-sm break-words text-red-700 dark:text-red-400">
          {state.error}
        </p>
      </div>
      {state.link ? (
        <div className="space-y-2 rounded-md bg-emerald-50 p-3 text-sm dark:bg-emerald-950">
          <p>Anyone with this link can view the scan. Copy it now: it is not shown again.</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 break-all">{state.link}</code>
            <button
              type="button"
              className={quiet}
              onClick={() => void navigator.clipboard.writeText(state.link!).then(() => setCopied(true))}
            >
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      ) : null}
    </form>
  );
}
