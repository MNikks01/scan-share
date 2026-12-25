"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { apiDelete, apiPost, Id, ShareMadeSchema, UploadStartedSchema } from "@/lib/api";

export type FormState = { error: string | null; done?: string; link?: string };
type Started = { ok: true; id: number; url: string } | { ok: false; error: string };

const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
};

/** Step 1 of an upload: records the scan and returns the signed URL the browser PUTs the file to. */
export async function startUpload(input: { name: string; filename: string; sizeBytes: number }): Promise<Started> {
  const res = await apiPost("/v1/scans", input);
  if (!res.ok) return res;
  const { scan, upload } = UploadStartedSchema.parse(res.data);
  return { ok: true, id: scan.id, url: upload.url };
}

/** Step 2: the PUT finished, so the API checks the file and queues it for conversion. */
export async function finishUpload(id: number): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await apiPost(`/v1/scans/${Id.parse(id)}/complete`, {});
  if (!res.ok) return res;
  revalidatePath("/");
  return { ok: true };
}

export async function createShare(_prev: FormState, form: FormData): Promise<FormState> {
  const id = Id.parse(form.get("scanId"));
  const days = field(form, "expiresInDays");
  const res = await apiPost(`/v1/scans/${id}/shares`, { label: field(form, "label") || null, expiresInDays: days ? Number(days) : null });
  if (!res.ok) return { error: res.error };
  const { token } = ShareMadeSchema.parse(res.data);
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "http"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
  revalidatePath(`/scans/${id}`);
  // The token is shown once: only its hash is kept.
  return { error: null, done: "Link made", link: `${origin}/s/${token}` };
}

export async function revokeShare(form: FormData): Promise<void> {
  await apiDelete(`/v1/shares/${Id.parse(form.get("id"))}`);
  revalidatePath(`/scans/${Id.parse(form.get("scanId"))}`);
}

export async function deleteScan(form: FormData): Promise<void> {
  await apiDelete(`/v1/scans/${Id.parse(form.get("id"))}`);
  revalidatePath("/");
  redirect("/");
}
