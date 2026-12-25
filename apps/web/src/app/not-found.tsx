import Link from "next/link";

export default function NotFound() {
  return (
    <div className="space-y-4 py-16 text-center">
      <h1 className="text-xl font-semibold">Not found</h1>
      <p className="text-zinc-600 dark:text-zinc-400">If you opened a shared link, it may have expired or been turned off.</p>
      <Link href="/" className="text-sm underline">
        Back to your scans
      </Link>
    </div>
  );
}
