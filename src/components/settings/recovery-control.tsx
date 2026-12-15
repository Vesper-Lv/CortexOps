"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { requestRecoveryControl } from "@/server/actions/recoveryActions";
import type { ControlInput } from "@/server/services/dailyRecovery";

export function RecoveryControl({ input, label }: { input: ControlInput; label: string }) {
  const [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const router = useRouter();
  return <span className="inline-flex flex-col gap-1"><button disabled={busy} className="rounded border border-border px-3 py-1 text-sm disabled:opacity-50" onClick={async () => {
    setBusy(true);
    try { setMessage((await requestRecoveryControl(input)).message); router.refresh(); }
    catch (e) { setMessage(e instanceof Error ? e.message : "操作失败"); }
    finally { setBusy(false); }
  }}>{busy ? "提交中…" : label}</button>{message && <span role="status" className="max-w-64 text-xs text-muted-foreground">{message}</span>}</span>;
}
