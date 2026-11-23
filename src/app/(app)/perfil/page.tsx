"use client";

import { motion, useReducedMotion } from "motion/react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import {
  SAMPLE_DIET_TEXT,
  SAMPLE_WORKOUT_TEXT,
  arrayBufferToBase64,
  consumeParseSseStream,
  urlBase64ToUint8Array,
  waitForServiceWorkerReady,
} from "@/app/(auth)/onboarding/onboarding-helpers";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { AppIcon, IconSwap } from "@/components/ui/AppIcon";
import { AvatarCropSheet } from "@/components/ui/AvatarCropSheet";
import { GroupedRow, GroupedSection } from "@/components/ui/GroupedSection";
import { SkeletonCard } from "@/components/ui/Skeleton";
import { SpringSheet } from "@/components/ui/SpringSheet";
import { StickyHeader } from "@/components/ui/StickyHeader";
import { UserAvatar } from "@/components/ui/UserAvatar";
import {
  parsedDietPlanSchema,
  parsedWorkoutRoutineSchema,
  type ParsedDietPlan,
  type ParsedWorkoutRoutine,
} from "@/lib/ai/schemas";
import { uploadAvatarPhoto } from "@/lib/client/upload-photo";
import {
  showApolloError,
  showApolloSuccess,
  showApolloThinking,
} from "@/lib/feedback-hud";
import { triggerHaptic } from "@/lib/haptics";
import {
  APP_ACCENT_SWATCHES,
  AVATAR_RING_SWATCHES,
  emitAppearanceUpdated,
  normalizeAppAccent,
  normalizeAvatarRingColor,
  readStoredAppAccent,
  type AppAccentId,
  type AvatarRingColorId,
} from "@/lib/theme/appearance";
import type {
  DietDayResponse,
  HabitDayRecord,
  MeProfileResponse,
  WorkoutRoutineResponse,
} from "@/lib/types/app";

const DEFAULT_MEAL_REMINDERS = ["09:00", "12:30", "16:00", "20:00"];
const HH_MM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const CALENDAR_WEEKDAYS = ["D", "S", "T", "Q", "Q", "S", "S"] as const;

function buildFallbackMonthHabitDays(): HabitDayRecord[] {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  const todayDay = now.getDate();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  return Array.from({ length: daysInMonth }, (_, idx) => {
    const dayNumber = idx + 1;
    const mm = String(month + 1).padStart(2, "0");
    const dd = String(dayNumber).padStart(2, "0");
    return {
      date: `${year}-${mm}-${dd}`,
      label: dd,
      dayNumber,
      completed: false,
      isToday: dayNumber === todayDay,
    };
  });
}

function getMonthHeaderAndOffset(days: HabitDayRecord[], tz: string) {
  const firstDate = days[0]?.date;
  if (!firstDate) {
    return { monthLabel: "Mês atual", leadingEmptyCount: 0 };
  }
  try {
    const parsed = new Date(`${firstDate}T12:00:00Z`);
    const leadingEmptyCount = parsed.getUTCDay();
    const formatted = new Intl.DateTimeFormat("pt-BR", {
      month: "long",
      year: "numeric",
      timeZone: tz || "UTC",
    }).format(parsed);
    const monthLabel = formatted.charAt(0).toUpperCase() + formatted.slice(1);
    return { monthLabel, leadingEmptyCount };
  } catch {
    return { monthLabel: "Mês atual", leadingEmptyCount: 0 };
  }
}

export default function PerfilPage() {
  const router = useRouter();
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<MeProfileResponse | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  // Profile photo state
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [pendingAvatarFile, setPendingAvatarFile] = useState<File | null>(null);

  // Pairing state
  const [generatedCode, setGeneratedCode] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [joinCodeInput, setJoinCodeInput] = useState("");
  const [pairingBusy, setPairingBusy] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  // Editable preferences
  const [timezone, setTimezone] = useState("America/Sao_Paulo");
  const [waterGoalMl, setWaterGoalMl] = useState("2000");
  const [kcalTarget, setKcalTarget] = useState("");
  const [mealReminders, setMealReminders] = useState<string[]>(
    DEFAULT_MEAL_REMINDERS
  );
  const [newReminderTime, setNewReminderTime] = useState("10:30");
  const [streakWarningHour, setStreakWarningHour] = useState(20);
  const [pushPartnerEvents, setPushPartnerEvents] = useState(true);
  const [savingPrefs, setSavingPrefs] = useState(false);

  // Appearance & colors
  const [accentColor, setAccentColor] = useState<AppAccentId>("mint");
  const [avatarRingColor, setAvatarRingColor] =
    useState<AvatarRingColorId>("mint");

  // Web Push state
  const [pushConfigured, setPushConfigured] = useState(false);
  const [pushVapidKey, setPushVapidKey] = useState<string | null>(null);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);

  // Plan re-import sheet
  const [importSheetMode, setImportSheetMode] = useState<
    "diet" | "workout" | null
  >(null);
  const [dietRawText, setDietRawText] = useState("");
  const [workoutRawText, setWorkoutRawText] = useState("");
  const [streamBuffer, setStreamBuffer] = useState("");
  const [parsingPlan, setParsingPlan] = useState(false);
  const [parsedDiet, setParsedDiet] = useState<ParsedDietPlan | null>(null);
  const [parsedWorkout, setParsedWorkout] =
    useState<ParsedWorkoutRoutine | null>(null);
  const [committingPlan, setCommittingPlan] = useState(false);
  const committingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  const [loggingOut, setLoggingOut] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [meRes, pushRes, dietRes, routineRes] = await Promise.all([
        fetch("/api/auth/me", { cache: "no-store" }),
        fetch("/api/push/subscribe", { cache: "no-store" }),
        fetch("/api/diet/logs", { cache: "no-store" }),
        fetch("/api/workouts/routine", { cache: "no-store" }),
      ]);

      if (meRes.status === 401) {
        router.replace("/login");
        return;
      }
      if (!meRes.ok) {
        setErrorBanner("Não foi possível carregar seu perfil.");
        return;
      }

      const meJson = (await meRes.json()) as MeProfileResponse;
      setProfile(meJson);
      const appearanceUser = meJson.user as {
        accentColor?: unknown;
        avatarRingColor?: unknown;
      };
      const resolvedAccent = normalizeAppAccent(
        appearanceUser.accentColor ?? readStoredAppAccent()
      );
      const resolvedRing = normalizeAvatarRingColor(
        appearanceUser.avatarRingColor,
        "mint"
      );
      setAccentColor(resolvedAccent);
      setAvatarRingColor(resolvedRing);
      emitAppearanceUpdated({
        accentColor: resolvedAccent,
        avatarRingColor: resolvedRing,
      });
      setTimezone(meJson.user.timezone || "America/Sao_Paulo");
      setWaterGoalMl(String(meJson.user.dailyWaterGoalMl || 2000));
      setKcalTarget(
        meJson.user.dailyKcalTarget ? String(meJson.user.dailyKcalTarget) : ""
      );

      const prefs = meJson.user.notificationPrefs ?? {};
      if (Array.isArray(prefs.mealReminders)) {
        setMealReminders(
          prefs.mealReminders.filter((t): t is string => HH_MM_RE.test(t))
        );
      }
      if (
        typeof prefs.streakWarningHour === "number" &&
        Number.isInteger(prefs.streakWarningHour)
      ) {
        setStreakWarningHour(prefs.streakWarningHour);
      }
      if (typeof prefs.pushPartnerEvents === "boolean") {
        setPushPartnerEvents(prefs.pushPartnerEvents);
      }

      if (pushRes.ok) {
        const pushJson = (await pushRes.json()) as {
          configured?: boolean;
          vapidPublicKey?: string | null;
          subscriptionCount?: number;
        };
        setPushConfigured(Boolean(pushJson.configured));
        setPushVapidKey(pushJson.vapidPublicKey ?? null);
        setPushSubscribed((pushJson.subscriptionCount ?? 0) > 0);
      }

      if (dietRes.ok) {
        const dietJson = (await dietRes.json()) as DietDayResponse;
        if (dietJson.plan?.rawText) {
          setDietRawText(dietJson.plan.rawText);
        }
      }

      if (routineRes.ok) {
        const routineJson = (await routineRes.json()) as WorkoutRoutineResponse;
        if (routineJson.routine?.rawText) {
          setWorkoutRawText(routineJson.routine.rawText);
        }
      }
    } catch {
      setErrorBanner("Falha de conexão ao carregar configurações.");
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void loadAll();
    return () => {
      abortRef.current?.abort();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, [loadAll]);

  const handleAvatarFileSelect = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || avatarBusy) return;
    triggerHaptic("light");
    setPendingAvatarFile(file);
  };

  const handleCroppedAvatarUpload = async (croppedFile: File) => {
    if (avatarBusy) return;

    setErrorBanner(null);
    setStatusBanner(null);
    setAvatarBusy(true);
    triggerHaptic("light");
    showApolloThinking("Enviando foto de perfil...");

    try {
      const uploaded = await uploadAvatarPhoto(croppedFile);
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avatarUrl: uploaded.url }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        user?: { avatarUrl?: string | null };
      };

      if (!res.ok) {
        const errMsg = body.error || "Não foi possível atualizar a foto.";
        triggerHaptic("error");
        setErrorBanner(errMsg);
        showApolloError(errMsg);
        return;
      }

      const nextAvatarUrl = body.user?.avatarUrl ?? uploaded.url;
      setProfile((prev) =>
        prev
          ? {
              ...prev,
              user: { ...prev.user, avatarUrl: nextAvatarUrl },
            }
          : prev
      );
      triggerHaptic("confirm");
      setStatusBanner("Foto de perfil atualizada!");
      showApolloSuccess("Foto atualizada!", "laugh_wave");
    } catch (err) {
      const errMsg =
        err instanceof Error ? err.message : "Erro ao enviar foto de perfil.";
      triggerHaptic("error");
      setErrorBanner(errMsg);
      showApolloError(errMsg);
    } finally {
      setAvatarBusy(false);
    }
  };

  const handleRemoveAvatar = async () => {
    if (avatarBusy || !profile?.user.avatarUrl) return;
    setErrorBanner(null);
    setStatusBanner(null);
    setAvatarBusy(true);
    triggerHaptic("light");
    showApolloThinking("Removendo foto...");

    try {
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avatarUrl: null }),
      });

      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        const errMsg = body.error || "Não foi possível remover a foto.";
        triggerHaptic("error");
        setErrorBanner(errMsg);
        showApolloError(errMsg);
        return;
      }

      setProfile((prev) =>
        prev
          ? {
              ...prev,
              user: { ...prev.user, avatarUrl: null },
            }
          : prev
      );
      triggerHaptic("confirm");
      setStatusBanner("Foto de perfil removida.");
      showApolloSuccess("Foto removida!", "laugh_wave");
    } catch {
      const errMsg = "Erro de rede ao remover foto.";
      triggerHaptic("error");
      setErrorBanner(errMsg);
      showApolloError(errMsg);
    } finally {
      setAvatarBusy(false);
    }
  };

  const handleSelectAccentColor = async (nextAccent: AppAccentId) => {
    const previousAccent = accentColor;
    triggerHaptic("light");
    setAccentColor(nextAccent);
    emitAppearanceUpdated({ accentColor: nextAccent, avatarRingColor });

    try {
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accentColor: nextAccent }),
      });

      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setAccentColor(previousAccent);
        emitAppearanceUpdated({
          accentColor: previousAccent,
          avatarRingColor,
        });
        triggerHaptic("error");
        showApolloError(
          body.error || "Não foi possível salvar a cor de destaque."
        );
        return;
      }

      triggerHaptic("confirm");
      showApolloSuccess("Cor de destaque atualizada!", "laugh_wave");
    } catch {
      setAccentColor(previousAccent);
      emitAppearanceUpdated({
        accentColor: previousAccent,
        avatarRingColor,
      });
      triggerHaptic("error");
      showApolloError("Erro de rede ao salvar cor de destaque.");
    }
  };

  const handleSelectAvatarRingColor = async (nextRing: AvatarRingColorId) => {
    const previousRing = avatarRingColor;
    triggerHaptic("light");
    setAvatarRingColor(nextRing);
    emitAppearanceUpdated({ accentColor, avatarRingColor: nextRing });

    try {
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avatarRingColor: nextRing }),
      });

      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setAvatarRingColor(previousRing);
        emitAppearanceUpdated({
          accentColor,
          avatarRingColor: previousRing,
        });
        triggerHaptic("error");
        showApolloError(
          body.error || "Não foi possível salvar a cor da bolinha."
        );
        return;
      }

      triggerHaptic("confirm");
      showApolloSuccess("Cor da bolinha atualizada!", "laugh_wave");
    } catch {
      setAvatarRingColor(previousRing);
      emitAppearanceUpdated({
        accentColor,
        avatarRingColor: previousRing,
      });
      triggerHaptic("error");
      showApolloError("Erro de rede ao salvar cor da bolinha.");
    }
  };

  const handleSavePrefs = async () => {
    if (savingPrefs) return;
    setErrorBanner(null);
    setStatusBanner(null);

    const waterNum = Number.parseInt(waterGoalMl, 10);
    if (!Number.isFinite(waterNum) || waterNum < 250 || waterNum > 10_000) {
      const errMsg = "Meta de água deve ficar entre 250 ml e 10.000 ml.";
      triggerHaptic("error");
      setErrorBanner(errMsg);
      showApolloError(errMsg);
      return;
    }

    let parsedKcal: number | null = null;
    if (kcalTarget.trim() !== "") {
      const k = Number.parseInt(kcalTarget.trim(), 10);
      if (!Number.isFinite(k) || k < 500 || k > 10_000) {
        const errMsg =
          "Meta calórica opcional deve ficar entre 500 e 10.000 kcal.";
        triggerHaptic("error");
        setErrorBanner(errMsg);
        showApolloError(errMsg);
        return;
      }
      parsedKcal = k;
    }

    setSavingPrefs(true);
    triggerHaptic("light");
    showApolloThinking("Salvando preferências...");

    try {
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          timezone: timezone.trim() || "America/Sao_Paulo",
          dailyWaterGoalMl: waterNum,
          dailyKcalTarget: parsedKcal,
          notificationPrefs: {
            mealReminders,
            streakWarningHour,
            pushPartnerEvents,
          },
        }),
      });

      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        const errMsg = body.error || "Não foi possível salvar preferências.";
        triggerHaptic("error");
        setErrorBanner(errMsg);
        showApolloError(errMsg);
        setSavingPrefs(false);
        return;
      }

      triggerHaptic("confirm");
      setStatusBanner("Preferências salvas com sucesso!");
      showApolloSuccess("Preferências salvas!", "laugh_wave");
    } catch {
      const errMsg = "Erro de rede ao salvar preferências.";
      triggerHaptic("error");
      setErrorBanner(errMsg);
      showApolloError(errMsg);
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleToggleWebPush = async () => {
    if (pushBusy) return;
    setErrorBanner(null);
    setStatusBanner(null);

    if (
      typeof window === "undefined" ||
      !("Notification" in window) ||
      !("serviceWorker" in navigator)
    ) {
      const errMsg =
        "Notificações Web Push não são suportadas neste navegador.";
      setErrorBanner(errMsg);
      showApolloError(errMsg);
      return;
    }

    if (!pushConfigured || !pushVapidKey) {
      const errMsg = "Chaves VAPID não configuradas no servidor.";
      setErrorBanner(errMsg);
      showApolloError(errMsg);
      return;
    }

    setPushBusy(true);
    triggerHaptic("light");
    showApolloThinking(
      pushSubscribed ? "Desativando notificações..." : "Ativando notificações..."
    );

    try {
      const registration = await waitForServiceWorkerReady(3000);
      const existing = await registration.pushManager.getSubscription();

      if (pushSubscribed) {
        if (existing) {
          await fetch("/api/push/subscribe", {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ endpoint: existing.endpoint }),
          });
          await existing.unsubscribe().catch(() => undefined);
        }
        setPushSubscribed(false);
        triggerHaptic("confirm");
        setStatusBanner("Notificações Web Push desativadas neste aparelho.");
        showApolloSuccess("Web Push desativado!", "laugh_wave");
        return;
      }

      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        const errMsg = "Permissão de notificação negada no navegador.";
        triggerHaptic("error");
        setErrorBanner(errMsg);
        showApolloError(errMsg);
        return;
      }

      const subscription =
        existing ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(
            pushVapidKey
          ) as unknown as BufferSource,
        }));

      const p256dhBuf = subscription.getKey("p256dh");
      const authBuf = subscription.getKey("auth");
      if (!p256dhBuf || !authBuf) {
        const errMsg = "Chaves da inscrição push indisponíveis.";
        setErrorBanner(errMsg);
        showApolloError(errMsg);
        return;
      }

      const res = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endpoint: subscription.endpoint,
          keys: {
            p256dh: arrayBufferToBase64(p256dhBuf),
            auth: arrayBufferToBase64(authBuf),
          },
        }),
      });

      if (!res.ok) {
        const errMsg = "Não foi possível salvar inscrição push.";
        triggerHaptic("error");
        setErrorBanner(errMsg);
        showApolloError(errMsg);
        return;
      }

      setPushSubscribed(true);
      triggerHaptic("confirm");
      setStatusBanner("Notificações Web Push ativadas!");
      showApolloSuccess("Web Push ativado!", "laugh_wave");
    } catch (err) {
      const errMsg =
        err instanceof Error && err.message
          ? err.message
          : "Falha ao atualizar assinatura push.";
      triggerHaptic("error");
      setErrorBanner(errMsg);
      showApolloError(errMsg);
    } finally {
      setPushBusy(false);
    }
  };

  const handlePairCodeAction = async (action: "create" | "regenerate") => {
    if (pairingBusy) return;
    setErrorBanner(null);
    setStatusBanner(null);
    setPairingBusy(true);
    triggerHaptic("light");
    showApolloThinking(
      action === "regenerate"
        ? "Gerando novo código de convite..."
        : "Gerando código de convite..."
    );

    try {
      const res = await fetch("/api/couple/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        inviteCode?: string;
        error?: string;
      };

      if (!res.ok) {
        const errMsg = body.error || "Não foi possível gerar código.";
        triggerHaptic("error");
        setErrorBanner(errMsg);
        showApolloError(errMsg);
        return;
      }

      setGeneratedCode(body.inviteCode ?? null);
      setCopiedCode(false);
      triggerHaptic("confirm");
      setStatusBanner(
        action === "regenerate"
          ? "Novo código gerado! Envie para seu par conectar."
          : "Código criado! Envie para seu par conectar."
      );
      showApolloSuccess(
        action === "regenerate" ? "Novo código gerado!" : "Código criado!",
        "laugh_wave"
      );
      void loadAll();
    } catch {
      const errMsg = "Erro de rede ao gerar código.";
      triggerHaptic("error");
      setErrorBanner(errMsg);
      showApolloError(errMsg);
    } finally {
      setPairingBusy(false);
    }
  };

  const writeInviteCodeToClipboard = async (code: string): Promise<boolean> => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(code);
      return true;
    }
    if (typeof document !== "undefined") {
      const el = document.createElement("textarea");
      el.value = code;
      el.setAttribute("readonly", "");
      el.style.position = "fixed";
      el.style.opacity = "0";
      document.body.appendChild(el);
      el.select();
      const copied = document.execCommand("copy");
      document.body.removeChild(el);
      return copied;
    }
    return false;
  };

  const handleCopyInviteCode = async (code: string) => {
    try {
      const copied = await writeInviteCodeToClipboard(code);
      if (!copied) {
        triggerHaptic("error");
        showApolloError("Não foi possível copiar o código.");
        return;
      }
      setCopiedCode(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedCode(false);
        copyTimerRef.current = null;
      }, 2200);
      triggerHaptic("confirm");
      showApolloSuccess("Código copiado! Envie para seu par.", "laugh_wave");
    } catch {
      triggerHaptic("error");
      showApolloError("Não foi possível copiar o código.");
    }
  };

  const handleShareInviteCode = async (code: string) => {
    triggerHaptic("light");
    const inviteUrl = `${window.location.origin}/login?code=${encodeURIComponent(code)}`;
    const shareText = `Entre no nosso Tandem! Link direto: ${inviteUrl}\n\nCódigo: ${code}`;
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: "Convite do Tandem",
          text: shareText,
          url: inviteUrl,
        });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
      }
    }
    try {
      const copied = await writeInviteCodeToClipboard(shareText);
      if (copied) {
        triggerHaptic("confirm");
        showApolloSuccess("Link e código copiados! Envie para seu par.", "laugh_wave");
        return;
      }
    } catch {
      // Fallback to copying just the invite code below
    }
    await handleCopyInviteCode(code);
  };

  const handleJoinPairCode = async () => {
    const clean = joinCodeInput.trim().toUpperCase();
    if (clean.length < 6 || pairingBusy) {
      const errMsg = "Digite o código completo (mínimo 6 caracteres).";
      triggerHaptic("error");
      setErrorBanner(errMsg);
      showApolloError(errMsg);
      return;
    }

    setErrorBanner(null);
    setStatusBanner(null);
    setPairingBusy(true);
    triggerHaptic("light");
    showApolloThinking("Conectando casal...");

    try {
      const res = await fetch("/api/couple/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "join", inviteCode: clean }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        const errMsg = body.error || "Código inválido.";
        triggerHaptic("error");
        setErrorBanner(errMsg);
        showApolloError(errMsg);
        return;
      }
      triggerHaptic("confirm");
      setStatusBanner("Casal conectado!");
      showApolloSuccess("Casal conectado!", "laugh_wave");
      void loadAll();
    } catch {
      const errMsg = "Erro de rede ao conectar casal.";
      triggerHaptic("error");
      setErrorBanner(errMsg);
      showApolloError(errMsg);
    } finally {
      setPairingBusy(false);
    }
  };

  const handleParseReimport = async () => {
    if (!importSheetMode || parsingPlan) return;
    const raw =
      importSheetMode === "diet" ? dietRawText.trim() : workoutRawText.trim();
    if (!raw) {
      triggerHaptic("error");
      setErrorBanner("Cole o texto antes de analisar.");
      return;
    }

    setErrorBanner(null);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setParsingPlan(true);
    setStreamBuffer("");
    if (importSheetMode === "diet") {
      setParsedDiet(null);
    } else {
      setParsedWorkout(null);
    }

    try {
      if (importSheetMode === "diet") {
        await consumeParseSseStream<ParsedDietPlan>({
          url: "/api/onboarding/parse-diet",
          rawText: raw,
          signal: controller.signal,
          onChunk: (c) => setStreamBuffer((prev) => prev + c),
          onParsed: (plan) => setParsedDiet(plan),
          onDone: () => triggerHaptic("confirm"),
        });
      } else {
        await consumeParseSseStream<ParsedWorkoutRoutine>({
          url: "/api/onboarding/parse-workout",
          rawText: raw,
          signal: controller.signal,
          onChunk: (c) => setStreamBuffer((prev) => prev + c),
          onParsed: (routine) => setParsedWorkout(routine),
          onDone: () => triggerHaptic("confirm"),
        });
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        triggerHaptic("error");
        setErrorBanner(
          err instanceof Error ? err.message : "Erro ao interpretar texto."
        );
      }
    } finally {
      setParsingPlan(false);
    }
  };

  const handleCommitReimport = async () => {
    if (!importSheetMode || committingPlan || committingRef.current) return;
    setErrorBanner(null);

    let payload: Record<string, unknown>;
    if (importSheetMode === "diet") {
      if (!parsedDiet) return;
      const check = parsedDietPlanSchema.safeParse(parsedDiet);
      if (!check.success) {
        const errMsg = "Confira a dieta analisada antes de salvar.";
        triggerHaptic("error");
        setErrorBanner(errMsg);
        showApolloError(errMsg);
        return;
      }
      payload = {
        dietPlan: check.data,
        ...(dietRawText.trim() ? { rawDietText: dietRawText } : {}),
      };
    } else {
      if (!parsedWorkout) return;
      const check = parsedWorkoutRoutineSchema.safeParse(parsedWorkout);
      if (!check.success) {
        const errMsg = "Confira os dias de treino antes de salvar.";
        triggerHaptic("error");
        setErrorBanner(errMsg);
        showApolloError(errMsg);
        return;
      }
      payload = {
        workoutRoutine: check.data,
        ...(workoutRawText.trim() ? { rawWorkoutText: workoutRawText } : {}),
      };
    }

    committingRef.current = true;
    setCommittingPlan(true);
    triggerHaptic("light");
    showApolloThinking(
      importSheetMode === "diet" ? "Atualizando dieta..." : "Atualizando treino..."
    );

    try {
      const res = await fetch("/api/onboarding/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        const errMsg = body.error || "Não foi possível atualizar o plano.";
        triggerHaptic("error");
        setErrorBanner(errMsg);
        showApolloError(errMsg);
        return;
      }

      triggerHaptic("confirm");
      setImportSheetMode(null);
      setStatusBanner(
        importSheetMode === "diet"
          ? "Dieta atualizada! Seu histórico foi preservado."
          : "Treino atualizado! Seu histórico foi preservado."
      );
      showApolloSuccess(
        importSheetMode === "diet" ? "Dieta atualizada!" : "Treino atualizado!",
        "laugh_wave"
      );
      void loadAll();
    } catch {
      const errMsg = "Falha de rede ao salvar novo plano.";
      triggerHaptic("error");
      setErrorBanner(errMsg);
      showApolloError(errMsg);
    } finally {
      committingRef.current = false;
      setCommittingPlan(false);
    }
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    triggerHaptic("light");
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      router.replace("/login");
      router.refresh();
    }
  };

  return (
    <div>
      <StickyHeader title="Perfil" showBack backHref="/" />

      <div className="space-y-5 px-4 pt-2">
        {errorBanner && (
          <div
            role="alert"
            className="rounded-2xl border border-[var(--status-danger-border)] bg-[var(--status-danger-soft)] px-4 py-3 text-[13px] font-medium text-[var(--status-danger)]"
          >
            {errorBanner}
          </div>
        )}

        {statusBanner && (
          <div
            role="status"
            className="rounded-2xl border border-[var(--accent-mint-border)] bg-[var(--status-success-soft)] px-4 py-3 text-[13px] font-medium text-[var(--status-success)]"
          >
            {statusBanner}
          </div>
        )}

        {loading && !profile ? (
          <div className="space-y-4">
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
          </div>
        ) : profile ? (
          <>
            {(() => {
              const calendarDays =
                profile.habitDays && profile.habitDays.length > 0
                  ? profile.habitDays
                  : buildFallbackMonthHabitDays();
              const completedDaysCount = calendarDays.filter(
                (d) => d.completed
              ).length;
              const { monthLabel, leadingEmptyCount } = getMonthHeaderAndOffset(
                calendarDays,
                profile.user.timezone
              );
              const partnerName = profile.couple?.paired
                ? profile.couple.partner?.displayName?.trim() || "Seu par"
                : null;

              const bobTransition = (duration: number, delay: number) =>
                prefersReducedMotion
                  ? undefined
                  : {
                      duration,
                      delay,
                      repeat: Infinity,
                      repeatType: "mirror" as const,
                      ease: "easeInOut" as const,
                    };

              return (
                <>
                  {/* Soft Halo Hero */}
                  <section
                    aria-label="Resumo do perfil"
                    className="relative overflow-hidden rounded-[28px] border border-[var(--border-hairline)] bg-[var(--surface-2)] px-4 pb-6 pt-7 text-center"
                  >
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0"
                      style={{ backgroundImage: "var(--halo-ambient)" }}
                    />

                    <div className="relative z-10 flex flex-col items-center">
                      {/* Centered Avatar + Floating Camera Badge */}
                      <div className="relative inline-flex items-center justify-center">
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute -inset-4 rounded-full opacity-45 blur-xl"
                          style={{ background: "var(--grad-01)" }}
                        />

                        <label className="relative inline-flex cursor-pointer items-center justify-center rounded-full">
                          <UserAvatar
                            src={profile.user.avatarUrl}
                            name={profile.user.displayName}
                            size={96}
                            ring={avatarRingColor}
                          />
                          <span
                            aria-hidden="true"
                            className="absolute -bottom-1 -right-1 flex h-9 w-9 items-center justify-center rounded-full border border-[var(--border-hairline-strong)] bg-[var(--surface-1)] text-[var(--text-primary)] shadow-md"
                          >
                            <AppIcon name="camera" size={16} />
                          </span>
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp,image/avif"
                            aria-label="Alterar foto de perfil"
                            disabled={avatarBusy}
                            onChange={handleAvatarFileSelect}
                            className="sr-only focus-visible:outline-none"
                          />
                        </label>
                      </div>

                      <h2 className="mt-4 text-[22px] font-bold tracking-[-0.02em] text-[var(--text-primary)]">
                        {profile.user.displayName}
                      </h2>
                      <p className="mt-0.5 text-[13px] text-[var(--text-secondary)]">
                        {profile.user.email}
                      </p>

                      {/* Orbiting Bottom Pills */}
                      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                        <motion.span
                          animate={
                            prefersReducedMotion ? undefined : { y: [0, -3, 0] }
                          }
                          transition={bobTransition(3.6, 0.25)}
                          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 py-1 text-[12px] font-semibold text-[var(--text-primary)]"
                        >
                          <AppIcon name="user" size={12} />
                          <span>{profile.user.displayName}</span>
                        </motion.span>

                        {partnerName && (
                          <motion.span
                            animate={
                              prefersReducedMotion ? undefined : { y: [0, 3, 0] }
                            }
                            transition={bobTransition(4.0, 0.5)}
                            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-violet)]/30 bg-[var(--accent-violet-soft)] px-3 py-1 text-[12px] font-semibold text-[var(--accent-violet)]"
                          >
                            <AppIcon name="heart" filled size={12} />
                            <span>{partnerName}</span>
                          </motion.span>
                        )}
                      </div>
                    </div>
                  </section>

                  {/* Habit Consistency Calendar Card */}
                  <section
                    aria-label="Meus hábitos e consistência do mês"
                    className="opal-ambient-card space-y-4 p-4 sm:p-5"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                          Meus hábitos
                        </p>
                        <h3 className="mt-0.5 text-[17px] font-bold text-[var(--text-primary)]">
                          {monthLabel}
                        </h3>
                      </div>

                      <div className="flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 py-1.5">
                        <AppIcon
                          name="calendar"
                          filled
                          size={14}
                          className="text-[var(--accent-mint-text)]"
                        />
                        <span className="font-lcd text-[13px] font-bold text-[var(--text-primary)]">
                          <AnimatedNumber value={completedDaysCount} /> /{" "}
                          {calendarDays.length}
                        </span>
                      </div>
                    </div>

                    <div>
                      <div className="mb-2 grid grid-cols-7 gap-1.5 text-center">
                        {CALENDAR_WEEKDAYS.map((weekday, idx) => (
                          <span
                            key={`wd-${idx}`}
                            className="text-[11px] font-semibold text-[var(--text-muted)]"
                          >
                            {weekday}
                          </span>
                        ))}
                      </div>

                      <div className="grid grid-cols-7 gap-1.5">
                        {Array.from({ length: leadingEmptyCount }, (_, idx) => (
                          <span
                            key={`empty-${idx}`}
                            aria-hidden="true"
                            className="h-9 w-full"
                          />
                        ))}

                        {calendarDays.map((day, idx) => (
                          <motion.div
                            key={day.date}
                            initial={
                              prefersReducedMotion
                                ? false
                                : { opacity: 0, scale: 0.84 }
                            }
                            animate={{ opacity: 1, scale: 1 }}
                            transition={
                              prefersReducedMotion
                                ? { duration: 0 }
                                : {
                                    duration: 0.22,
                                    delay: Math.min(idx * 0.012, 0.36),
                                    ease: [0.22, 1, 0.36, 1],
                                  }
                            }
                            title={`${day.date}${day.completed ? " · Concluído" : ""}`}
                            className="flex items-center justify-center"
                          >
                            <span
                              className={`font-lcd flex h-9 w-9 items-center justify-center rounded-full text-[12px] font-semibold transition-colors ${
                                day.completed
                                  ? "bg-[var(--accent-mint)] text-[var(--accent-solid-fg)] shadow-sm"
                                  : day.isToday
                                    ? "border-2 border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                                    : "border border-[var(--border-hairline)] bg-[var(--surface-3)]/55 text-[var(--text-secondary)]"
                              }`}
                            >
                              {day.completed ? (
                                <AppIcon name="check" size={14} />
                              ) : (
                                day.dayNumber
                              )}
                            </span>
                          </motion.div>
                        ))}
                      </div>
                    </div>
                  </section>
                </>
              );
            })()}

            {/* Account & Couple Pairing */}
            <GroupedSection title="Conta e Casal">
              <div className="flex items-center gap-3.5 px-4 py-4">
                <label className="relative inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full">
                  <UserAvatar
                    src={profile.user.avatarUrl}
                    name={profile.user.displayName}
                    size={56}
                    ring={avatarRingColor}
                  />
                  <span
                    aria-hidden="true"
                    className="absolute -bottom-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-primary)] shadow-sm"
                  >
                    <AppIcon name="camera" size={12} />
                  </span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/avif"
                    aria-label="Trocar foto de perfil"
                    disabled={avatarBusy}
                    onChange={handleAvatarFileSelect}
                    className="sr-only focus-visible:outline-none"
                  />
                </label>

                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
                    {profile.user.displayName}
                  </p>
                  <p className="truncate text-[12px] text-[var(--text-secondary)]">
                    {profile.user.email}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <label className="pressable-touch inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3.5 text-[12px] font-semibold text-[var(--text-primary)]">
                      <AppIcon name="camera" size={13} />
                      <span>
                        {avatarBusy ? "Enviando..." : "Alterar foto"}
                      </span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/avif"
                        aria-label="Selecionar nova foto de perfil"
                        disabled={avatarBusy}
                        onChange={handleAvatarFileSelect}
                        className="sr-only focus-visible:outline-none"
                      />
                    </label>
                    {profile.user.avatarUrl && (
                      <button
                        type="button"
                        disabled={avatarBusy}
                        onClick={() => void handleRemoveAvatar()}
                        className="inline-flex min-h-[44px] cursor-pointer items-center rounded-full px-3 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--status-danger)] disabled:opacity-50"
                      >
                        Remover
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {profile.couple?.paired && profile.couple.partner ? (
                <GroupedRow
                  leading={
                    <UserAvatar
                      src={profile.couple.partner.avatarUrl}
                      name={profile.couple.partner.displayName}
                      size={44}
                      ring={normalizeAvatarRingColor(
                        (
                          profile.couple.partner as {
                            avatarRingColor?: unknown;
                          }
                        ).avatarRingColor,
                        "violet"
                      )}
                    />
                  }
                  title={`Conectado com ${profile.couple.partner.displayName ?? "seu par"}`}
                  subtitle={
                    <span className="font-lcd">
                      Streak do casal: {profile.couple.coupleStreak} dias
                    </span>
                  }
                  trailing={
                    <AppIcon
                      name="heart"
                      filled
                      size={18}
                      className="text-[var(--accent-mint-text)]"
                    />
                  }
                />
              ) : (
                (() => {
                  const activeInviteCode =
                    generatedCode ?? profile.couple?.pendingInviteCode ?? null;

                  return (
                    <div className="space-y-3 p-4">
                      {activeInviteCode ? (
                        <div className="space-y-3 rounded-2xl border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] p-4">
                          <div className="text-center">
                            <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                              Código de convite ativo
                            </span>
                            <span className="font-lcd mt-1.5 block text-2xl font-bold tracking-[0.14em] text-[var(--text-primary)] select-all">
                              {activeInviteCode}
                            </span>
                            <span className="mt-1 block text-[12px] text-[var(--text-secondary)]">
                              Envie este código para seu par conectar as contas.
                            </span>
                          </div>

                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                void handleCopyInviteCode(activeInviteCode)
                              }
                              className="pressable-touch flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--border-hairline-strong)] bg-[var(--surface-1)] px-3 text-[13px] font-semibold text-[var(--text-primary)]"
                            >
                              <IconSwap
                                name={copiedCode ? "check" : "copy"}
                                size={16}
                                className={
                                  copiedCode
                                    ? "text-[var(--accent-mint-text)]"
                                    : undefined
                                }
                              />
                              <span>
                                {copiedCode ? "Copiado!" : "Copiar código"}
                              </span>
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                void handleShareInviteCode(activeInviteCode)
                              }
                              className="pressable-touch flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--accent-solid-bg)] px-3 text-[13px] font-semibold text-[var(--accent-solid-fg)]"
                            >
                              <AppIcon name="send" size={15} />
                              <span>Compartilhar</span>
                            </button>
                          </div>

                          <button
                            type="button"
                            disabled={pairingBusy}
                            onClick={() =>
                              void handlePairCodeAction(
                                profile.coupleId ? "regenerate" : "create"
                              )
                            }
                            className="pressable-touch flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)]/80 px-4 text-[13px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-60"
                          >
                            <AppIcon name="bolt" size={15} />
                            <span>
                              {pairingBusy
                                ? "Gerando novo código..."
                                : "Gerar novo código"}
                            </span>
                          </button>
                        </div>
                      ) : profile.coupleId ? (
                        <div className="space-y-3 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-3)]/70 p-4">
                          <div>
                            <p className="text-[14px] font-semibold text-[var(--text-primary)]">
                              Código de convite ativo
                            </p>
                            <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                              Seu convite já existe, mas o código anterior não
                              está mais visível. Gere um novo código para copiar
                              e enviar ao seu par.
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={pairingBusy}
                            onClick={() =>
                              void handlePairCodeAction("regenerate")
                            }
                            className="pressable-touch flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--accent-solid-bg)] px-4 text-[14px] font-semibold text-[var(--accent-solid-fg)] disabled:opacity-60"
                          >
                            <AppIcon name="bolt" size={16} />
                            <span>
                              {pairingBusy
                                ? "Gerando código..."
                                : "Gerar código visível agora"}
                            </span>
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={pairingBusy}
                          onClick={() => void handlePairCodeAction("create")}
                          className="pressable-touch flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--accent-solid-bg)] px-4 text-[14px] font-semibold text-[var(--accent-solid-fg)] disabled:opacity-60"
                        >
                          <AppIcon name="heart" size={16} />
                          <span>Gerar código para meu par</span>
                        </button>
                      )}

                      {!profile.coupleId && (
                        <div className="flex items-center gap-2 pt-1">
                          <input
                            type="text"
                            value={joinCodeInput}
                            onChange={(e) =>
                              setJoinCodeInput(e.target.value.toUpperCase())
                            }
                            placeholder="Código recebido..."
                            aria-label="Código de pareamento"
                            className="font-lcd min-h-[44px] flex-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-4 text-[14px] tracking-[0.1em] text-[var(--text-primary)] placeholder:font-sans placeholder:tracking-normal focus:outline-none focus-visible:outline-none"
                          />
                          <button
                            type="button"
                            disabled={pairingBusy}
                            onClick={() => void handleJoinPairCode()}
                            className="pressable-touch min-h-[44px] min-w-[44px] cursor-pointer rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-4 text-[13px] font-semibold text-[var(--accent-mint-text)] disabled:opacity-60"
                          >
                            Entrar
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })()
              )}
            </GroupedSection>

            {/* Appearance & Colors */}
            <GroupedSection title="Aparência e Cores">
              <div className="space-y-3 p-4">
                <div>
                  <p className="text-[14px] font-semibold text-[var(--text-primary)]">
                    Cor de destaque do aplicativo
                  </p>
                  <p className="text-[12px] text-[var(--text-secondary)]">
                    Personaliza botões, progresso e os brilhos do logo Tandem.
                  </p>
                </div>

                <div
                  role="radiogroup"
                  aria-label="Cor de destaque do aplicativo"
                  className="grid grid-cols-6 gap-2"
                >
                  {APP_ACCENT_SWATCHES.map((swatch) => {
                    const isSelected = accentColor === swatch.id;
                    const needsDarkCheck =
                      swatch.id === "mint" || swatch.id === "gold";
                    return (
                      <button
                        key={swatch.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        aria-label={`Cor de destaque ${swatch.label}`}
                        onClick={() => void handleSelectAccentColor(swatch.id)}
                        className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-2xl py-1 focus-visible:outline-none"
                      >
                        <span
                          className="flex h-9 w-9 items-center justify-center rounded-full transition-transform duration-150"
                          style={{
                            backgroundColor: swatch.swatchRgb,
                            boxShadow: isSelected
                              ? "0 0 0 2px var(--surface-2), 0 0 0 4px rgb(255, 255, 255), 0 0 0 5px var(--border-hairline-strong)"
                              : "inset 0 0 0 1px rgba(0, 0, 0, 0.14)",
                            transform: isSelected ? "scale(1.06)" : "scale(1)",
                          }}
                        >
                          {isSelected && (
                            <AppIcon
                              name="check"
                              size={16}
                              strokeWidth={2.6}
                              style={{
                                color: needsDarkCheck
                                  ? "rgb(17, 17, 20)"
                                  : "rgb(255, 255, 255)",
                              }}
                            />
                          )}
                        </span>
                        <span
                          className={`text-[11px] leading-none ${
                            isSelected
                              ? "font-semibold text-[var(--text-primary)]"
                              : "font-medium text-[var(--text-secondary)]"
                          }`}
                        >
                          {swatch.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-3 p-4">
                <div className="flex items-center gap-3.5">
                  <UserAvatar
                    src={profile.user.avatarUrl}
                    name={profile.user.displayName}
                    size={48}
                    ring={avatarRingColor}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-[14px] font-semibold text-[var(--text-primary)]">
                      Bolinha do seu perfil (Feed e Casal)
                    </p>
                    <p className="text-[12px] text-[var(--text-secondary)]">
                      Cor do aro que aparece em volta do seu rosto no Feed e
                      Leaderboard.
                    </p>
                  </div>
                </div>

                <div
                  role="radiogroup"
                  aria-label="Cor da bolinha do perfil"
                  className="grid grid-cols-7 gap-1.5"
                >
                  {AVATAR_RING_SWATCHES.map((swatch) => {
                    const isSelected = avatarRingColor === swatch.id;
                    const needsDarkCheck =
                      swatch.id === "mint" || swatch.id === "gold";
                    return (
                      <button
                        key={swatch.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        aria-label={`Cor da bolinha ${swatch.label}`}
                        onClick={() =>
                          void handleSelectAvatarRingColor(swatch.id)
                        }
                        className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-2xl py-1 focus-visible:outline-none"
                      >
                        <span
                          className="flex h-8 w-8 items-center justify-center rounded-full transition-transform duration-150"
                          style={{
                            backgroundColor: swatch.swatchRgb,
                            boxShadow: isSelected
                              ? "0 0 0 2px var(--surface-2), 0 0 0 4px rgb(255, 255, 255), 0 0 0 5px var(--border-hairline-strong)"
                              : "inset 0 0 0 1px rgba(0, 0, 0, 0.14)",
                            transform: isSelected ? "scale(1.06)" : "scale(1)",
                          }}
                        >
                          {isSelected && (
                            <AppIcon
                              name="check"
                              size={15}
                              strokeWidth={2.6}
                              style={{
                                color: needsDarkCheck
                                  ? "rgb(17, 17, 20)"
                                  : "rgb(255, 255, 255)",
                              }}
                            />
                          )}
                        </span>
                        <span
                          className={`text-[10px] leading-none ${
                            isSelected
                              ? "font-semibold text-[var(--text-primary)]"
                              : "font-medium text-[var(--text-secondary)]"
                          }`}
                        >
                          {swatch.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </GroupedSection>

            {/* Daily Goals & Timezone */}
            <GroupedSection title="Metas e Fuso Horário">
              <div className="flex items-center justify-between gap-3 px-4 py-3">
                <span className="text-[14px] font-medium text-[var(--text-primary)]">
                  Meta de água (ml)
                </span>
                <input
                  type="number"
                  min={250}
                  max={10000}
                  inputMode="numeric"
                  aria-label="Meta diária de água em ml"
                  value={waterGoalMl}
                  onChange={(e) => setWaterGoalMl(e.target.value)}
                  className="font-lcd min-h-[44px] w-24 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 text-right text-[14px] font-semibold text-[var(--text-primary)] focus:outline-none focus-visible:outline-none"
                />
              </div>

              <div className="flex items-center justify-between gap-3 px-4 py-3">
                <span className="text-[14px] font-medium text-[var(--text-primary)]">
                  Calorias (opcional)
                </span>
                <input
                  type="number"
                  min={500}
                  max={10000}
                  inputMode="numeric"
                  placeholder="Qualitativa"
                  aria-label="Meta calórica opcional"
                  value={kcalTarget}
                  onChange={(e) => setKcalTarget(e.target.value)}
                  className="font-lcd min-h-[44px] w-28 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 text-right text-[14px] font-semibold text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:outline-none focus-visible:outline-none"
                />
              </div>

              <div className="flex items-center justify-between gap-3 px-4 py-3">
                <span className="text-[14px] font-medium text-[var(--text-primary)]">
                  Fuso horário
                </span>
                <input
                  type="text"
                  maxLength={64}
                  aria-label="Fuso horário IANA"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="font-lcd min-h-[44px] w-44 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 text-right text-[13px] text-[var(--text-primary)] focus:outline-none focus-visible:outline-none"
                />
              </div>
            </GroupedSection>

            {/* Notifications & Reminders */}
            <GroupedSection title="Notificações e Lembretes">
              <div className="flex items-center justify-between gap-3 px-4 py-3">
                <div>
                  <p className="text-[14px] font-semibold text-[var(--text-primary)]">
                    Web Push neste aparelho
                  </p>
                  <p className="text-[12px] text-[var(--text-secondary)]">
                    {pushConfigured
                      ? pushSubscribed
                        ? "Inscrição ativa"
                        : "Receba lembretes do Apollo"
                      : "VAPID não configurado no servidor"}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={pushBusy || !pushConfigured}
                  onClick={() => void handleToggleWebPush()}
                  className={`pressable-touch min-h-[44px] min-w-[44px] cursor-pointer rounded-full px-4 text-[13px] font-semibold disabled:opacity-50 ${
                    pushSubscribed
                      ? "border border-[var(--border-hairline)] bg-[var(--surface-3)] text-[var(--text-primary)]"
                      : "bg-[var(--accent-solid-bg)] text-[var(--accent-solid-fg)]"
                  }`}
                >
                  {pushBusy ? "..." : pushSubscribed ? "Desativar" : "Ativar"}
                </button>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={pushPartnerEvents}
                onClick={() => {
                  triggerHaptic("light");
                  setPushPartnerEvents((prev) => !prev);
                }}
                className="flex min-h-[52px] w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left"
              >
                <div>
                  <span className="block text-[14px] font-medium text-[var(--text-primary)]">
                    Alertas de cutucadas e feed
                  </span>
                  <span className="block text-[12px] text-[var(--text-secondary)]">
                    Notificar quando seu par publicar ou cutucar
                  </span>
                </div>
                <span
                  className={`flex h-7 w-12 shrink-0 items-center rounded-full p-1 transition-colors ${
                    pushPartnerEvents
                      ? "justify-end bg-[var(--accent-mint)]"
                      : "justify-start bg-[var(--surface-3)]"
                  }`}
                >
                  <span className="h-5 w-5 rounded-full bg-[var(--surface-1)] shadow-sm" />
                </span>
              </button>

              <div className="flex items-center justify-between gap-3 px-4 py-3">
                <label
                  htmlFor="streak-warning-hour"
                  className="text-[14px] font-medium text-[var(--text-primary)]"
                >
                  Alerta de risco do streak
                </label>
                <select
                  id="streak-warning-hour"
                  value={streakWarningHour}
                  onChange={(e) =>
                    setStreakWarningHour(Number.parseInt(e.target.value, 10))
                  }
                  className="font-lcd min-h-[44px] rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 text-[14px] font-semibold text-[var(--text-primary)] focus:outline-none focus-visible:outline-none"
                >
                  {Array.from({ length: 24 }, (_, hour) => (
                    <option key={hour} value={hour}>
                      {String(hour).padStart(2, "0")}:00
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-3 p-4">
                <span className="block text-[13px] font-semibold text-[var(--text-primary)]">
                  Horários de lembrete das refeições
                </span>
                <div className="flex flex-wrap gap-2">
                  {mealReminders.map((timeStr) => (
                    <button
                      key={timeStr}
                      type="button"
                      aria-label={`Remover lembrete ${timeStr}`}
                      onClick={() => {
                        triggerHaptic("light");
                        setMealReminders((prev) =>
                          prev.filter((item) => item !== timeStr)
                        );
                      }}
                      className="font-lcd inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3.5 text-[13px] font-semibold text-[var(--text-primary)]"
                    >
                      <span>{timeStr}</span>
                      <AppIcon name="close" size={13} />
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="time"
                    value={newReminderTime}
                    onChange={(e) => setNewReminderTime(e.target.value)}
                    aria-label="Novo horário de lembrete"
                    className="font-lcd min-h-[44px] flex-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-4 text-[14px] text-[var(--text-primary)] focus:outline-none focus-visible:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!HH_MM_RE.test(newReminderTime)) return;
                      triggerHaptic("light");
                      setMealReminders((prev) =>
                        Array.from(new Set([...prev, newReminderTime])).sort().slice(0, 12)
                      );
                    }}
                    className="pressable-touch flex min-h-[44px] cursor-pointer items-center gap-1 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-4 text-[13px] font-semibold text-[var(--accent-mint-text)]"
                  >
                    <AppIcon name="plus" size={14} />
                    <span>Adicionar</span>
                  </button>
                </div>
              </div>

              <div className="p-4">
                <button
                  type="button"
                  disabled={savingPrefs}
                  onClick={() => void handleSavePrefs()}
                  className="opal-bottom-lit-pill pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[14px] font-semibold disabled:opacity-60"
                >
                  <AppIcon name="check" size={16} />
                  <span>
                    {savingPrefs ? "Salvando..." : "Salvar preferências"}
                  </span>
                </button>
              </div>
            </GroupedSection>

            {/* Re-import Plans */}
            <GroupedSection
              title="Atualizar planos"
              footer="Reimportar substitui o plano ativo preservando todo o histórico de refeições e treinos."
            >
              <GroupedRow
                leading={<AppIcon name="utensils" size={18} />}
                title="Reimportar dieta"
                subtitle="Colar texto atualizado e reestruturar com IA"
                trailing={<AppIcon name="chevronRight" size={18} />}
                onClick={() => {
                  setParsedDiet(null);
                  setStreamBuffer("");
                  setImportSheetMode("diet");
                }}
              />
              <GroupedRow
                leading={<AppIcon name="dumbbell" size={18} />}
                title="Reimportar treino"
                subtitle="Colar divisão atualizada e reestruturar com IA"
                trailing={<AppIcon name="chevronRight" size={18} />}
                onClick={() => {
                  setParsedWorkout(null);
                  setStreamBuffer("");
                  setImportSheetMode("workout");
                }}
              />
            </GroupedSection>

            {/* Logout */}
            <GroupedSection>
              <button
                type="button"
                disabled={loggingOut}
                onClick={() => void handleLogout()}
                className="flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 px-4 py-3 text-[15px] font-semibold text-[var(--status-danger)] hover:bg-[var(--status-danger-soft)]"
              >
                <AppIcon name="logout" size={18} />
                <span>{loggingOut ? "Saindo..." : "Sair da conta"}</span>
              </button>
            </GroupedSection>
          </>
        ) : null}
      </div>

      {/* Re-import Diet / Workout Sheet */}
      <SpringSheet
        open={importSheetMode !== null}
        onClose={() => {
          abortRef.current?.abort();
          setImportSheetMode(null);
        }}
        initialDetent="large"
        detents={["medium", "large"]}
        title={
          importSheetMode === "diet" ? "Reimportar dieta" : "Reimportar treino"
        }
        subtitle="Seu histórico anterior será mantido intacto"
      >
        {importSheetMode && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("light");
                  if (importSheetMode === "diet") {
                    setDietRawText(SAMPLE_DIET_TEXT);
                  } else {
                    setWorkoutRawText(SAMPLE_WORKOUT_TEXT);
                  }
                }}
                className="pressable-touch flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-4 text-[13px] font-semibold text-[var(--accent-mint-text)]"
              >
                <AppIcon
                  name={importSheetMode === "diet" ? "utensils" : "dumbbell"}
                  size={15}
                />
                <span>Carregar exemplo</span>
              </button>
            </div>

            <textarea
              rows={8}
              maxLength={16000}
              value={importSheetMode === "diet" ? dietRawText : workoutRawText}
              onChange={(e) => {
                if (importSheetMode === "diet") {
                  setDietRawText(e.target.value);
                } else {
                  setWorkoutRawText(e.target.value);
                }
              }}
              aria-label={
                importSheetMode === "diet"
                  ? "Novo texto da dieta"
                  : "Novo texto do treino"
              }
              className="w-full rounded-[22px] border border-[var(--border-hairline)] bg-[var(--surface-2)] p-4 text-[14px] leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent-mint-border)] focus:outline-none focus-visible:outline-none"
            />

            <button
              type="button"
              disabled={parsingPlan}
              onClick={() => void handleParseReimport()}
              className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--accent-solid-bg)] px-5 text-[14px] font-semibold text-[var(--accent-solid-fg)] disabled:opacity-60"
            >
              <AppIcon name="bolt" size={17} />
              <span>
                {parsingPlan ? "Analisando com IA..." : "Analisar novo plano"}
              </span>
            </button>

            {parsingPlan && (
              <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3">
                <p className="font-lcd max-h-24 overflow-hidden text-xs text-[var(--text-secondary)]">
                  {streamBuffer || "Conectando stream..."}
                </p>
              </div>
            )}

            {importSheetMode === "diet" && parsedDiet && !parsingPlan && (
              <div className="space-y-3">
                <GroupedSection title="Prévia da nova dieta">
                  {parsedDiet.slots.map((slot, idx) => (
                    <GroupedRow
                      key={idx}
                      title={slot.name}
                      subtitle={`${slot.options.length} opções`}
                    />
                  ))}
                </GroupedSection>
                <button
                  type="button"
                  disabled={committingPlan}
                  onClick={() => void handleCommitReimport()}
                  className="opal-bottom-lit-pill pressable-touch flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold disabled:opacity-60"
                >
                  <AppIcon name="checkCircle" filled size={18} />
                  <span>
                    {committingPlan ? "Salvando..." : "Confirmar nova dieta"}
                  </span>
                </button>
              </div>
            )}

            {importSheetMode === "workout" && parsedWorkout && !parsingPlan && (
              <div className="space-y-3">
                <GroupedSection title={parsedWorkout.name}>
                  {parsedWorkout.days.map((day, idx) => (
                    <GroupedRow
                      key={idx}
                      title={day.label}
                      subtitle={`${day.exercises.length} exercícios`}
                    />
                  ))}
                </GroupedSection>
                <button
                  type="button"
                  disabled={committingPlan}
                  onClick={() => void handleCommitReimport()}
                  className="opal-bottom-lit-pill pressable-touch flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold disabled:opacity-60"
                >
                  <AppIcon name="checkCircle" filled size={18} />
                  <span>
                    {committingPlan ? "Salvando..." : "Confirmar novo treino"}
                  </span>
                </button>
              </div>
            )}
          </div>
        )}
      </SpringSheet>

      <AvatarCropSheet
        open={pendingAvatarFile !== null}
        file={pendingAvatarFile}
        onCancel={() => setPendingAvatarFile(null)}
        onConfirm={(croppedFile) => {
          setPendingAvatarFile(null);
          void handleCroppedAvatarUpload(croppedFile);
        }}
      />
    </div>
  );
}

