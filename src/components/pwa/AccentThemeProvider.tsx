"use client";

import { useEffect } from "react";
import {
  ACCENT_STORAGE_KEY,
  APPEARANCE_UPDATED_EVENT,
  applyAppAccentToDocument,
  normalizeAppAccent,
  readStoredAppAccent,
} from "@/lib/theme/appearance";

export function AccentThemeProvider() {
  useEffect(() => {
    applyAppAccentToDocument(readStoredAppAccent());

    const handleAppearanceUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ accentColor?: unknown }>).detail;
      if (detail && detail.accentColor !== undefined) {
        applyAppAccentToDocument(normalizeAppAccent(detail.accentColor));
      }
    };

    const handleStorage = (event: StorageEvent) => {
      if (event.key === ACCENT_STORAGE_KEY) {
        applyAppAccentToDocument(normalizeAppAccent(event.newValue));
      }
    };

    window.addEventListener(APPEARANCE_UPDATED_EVENT, handleAppearanceUpdated);
    window.addEventListener("storage", handleStorage);

    const controller = new AbortController();
    void fetch("/api/auth/me", {
      cache: "no-store",
      credentials: "include",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return;
        const body = (await res.json().catch(() => null)) as {
          user?: { accentColor?: unknown } | null;
        } | null;
        if (body?.user?.accentColor !== undefined) {
          applyAppAccentToDocument(normalizeAppAccent(body.user.accentColor));
        }
      })
      .catch(() => {
        // Silently ignore unauthenticated or transient network errors
      });

    return () => {
      controller.abort();
      window.removeEventListener(
        APPEARANCE_UPDATED_EVENT,
        handleAppearanceUpdated
      );
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  return null;
}
