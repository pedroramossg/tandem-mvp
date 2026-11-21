"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

type VitalName = "CLS" | "FCP" | "FID" | "INP" | "LCP" | "TTFB";

function sendVital(name: VitalName, value: number, path: string, id: string) {
  if (!Number.isFinite(value) || value < 0 || value > 300_000) return;

  const payload = JSON.stringify({
    name,
    value: Math.round(value * 100) / 100,
    id,
    path: path.startsWith("/") ? path.slice(0, 256) : "/",
  });

  try {
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      const blob = new Blob([payload], { type: "application/json" });
      navigator.sendBeacon("/api/telemetry/vitals", blob);
      return;
    }
    void fetch("/api/telemetry/vitals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: true,
    });
  } catch {
    // Non-fatal telemetry
  }
}

export function WebVitalsReporter(): null {
  const pathname = usePathname() || "/";
  const sentRef = useRef(new Set<string>());

  useEffect(() => {
    if (typeof window === "undefined" || typeof PerformanceObserver === "undefined") {
      return;
    }

    const reportOnce = (name: VitalName, value: number) => {
      const key = `${pathname}:${name}`;
      if (sentRef.current.has(key)) return;
      sentRef.current.add(key);
      sendVital(name, value, pathname, `${name}-${Date.now()}`);
    };

    const observers: PerformanceObserver[] = [];

    try {
      const paintObs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.name === "first-contentful-paint") {
            reportOnce("FCP", entry.startTime);
          }
        }
      });
      paintObs.observe({ type: "paint", buffered: true });
      observers.push(paintObs);
    } catch {
      // Unsupported observer type
    }

    try {
      let latestLcp = 0;
      const lcpObs = new PerformanceObserver((list) => {
        const entries = list.getEntries();
        const last = entries[entries.length - 1];
        if (last) {
          latestLcp = last.startTime;
        }
      });
      lcpObs.observe({ type: "largest-contentful-paint", buffered: true });
      observers.push(lcpObs);

      const flushLcp = () => {
        if (latestLcp > 0) {
          reportOnce("LCP", latestLcp);
        }
      };
      const onVisibility = () => {
        if (document.visibilityState === "hidden") {
          flushLcp();
        }
      };
      document.addEventListener("visibilitychange", onVisibility, { once: true });

      return () => {
        flushLcp();
        document.removeEventListener("visibilitychange", onVisibility);
        for (const obs of observers) obs.disconnect();
      };
    } catch {
      return () => {
        for (const obs of observers) obs.disconnect();
      };
    }
  }, [pathname]);

  return null;
}

