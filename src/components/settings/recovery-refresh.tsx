"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
export function RecoveryRefresh() {
  const router = useRouter();
  useEffect(() => { const timer = setInterval(() => router.refresh(), 15000); return () => clearInterval(timer); }, [router]);
  return null;
}
