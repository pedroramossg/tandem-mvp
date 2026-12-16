"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { ApolloMascot } from "@/components/apollo/ApolloMascot";
import SlingSlider from "@/components/pinui/SlingSlider";
import { AppIcon, IconSwap, type AppIconName } from "@/components/ui/AppIcon";
import { AvatarCropSheet } from "@/components/ui/AvatarCropSheet";
import { GroupedRow, GroupedSection } from "@/components/ui/GroupedSection";
import { SkeletonCard } from "@/components/ui/Skeleton";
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
  SAMPLE_DIET_TEXT,
  SAMPLE_WORKOUT_TEXT,
  WEEKDAY_NAMES_PT,
  arrayBufferToBase64,
  consumeParseSseStream,
  urlBase64ToUint8Array,
  waitForServiceWorkerReady,
} from "./onboarding-helpers";

type OnboardingStep = 1 | 2 | 3 | 4 | 5 | 6;
type GoalId = "hypertrophy" | "cut" | "consistency";

interface MeProfileResponse {
  user?: {
    id: string;
    displayName: string;
    avatarUrl?: string | null;
    dailyWaterGoalMl: number;
    dailyKcalTarget: number | null;
    onboardingCompleted: boolean;
  };
  coupleId?: string | null;
  couple?: {
    id: string;
    paired: boolean;
    pendingInviteCode?: string | null;
    partner?: {
      id: string;
      displayName: string | null;
    } | null;
  } | null;
}

const GOAL_OPTIONS: ReadonlyArray<{
  id: GoalId;
  label: string;
  subtitle: string;
  icon: AppIconName;
}> = [
  {
    id: "hypertrophy",
    label: "Ganhar massa e força",
    subtitle: "Progressão de carga e superávit consistente",
    icon: "flex",
  },
  {
    id: "cut",
    label: "Secar mantendo músculo",
    subtitle: "Aderência de 80%+ às refeições e treinos",
    icon: "flame",
  },
  {
    id: "consistency",
    label: "Consistência a dois",
    subtitle: "Manter o streak do casal sem falhar na semana",
    icon: "heart",
  },
];

const WORKOUT_DAYS_CHOICES = [2, 3, 4, 5, 6] as const;
const WATER_CHOICES_ML = [1500, 2000, 2500, 3000] as const;
const STEP_SPRING = {
  type: "spring",
  stiffness: 360,
  damping: 32,
  mass: 0.85,
} as const;
const CASCADE_SPRING = {
  type: "spring",
  stiffness: 380,
  damping: 30,
} as const;

interface BufferedNumericInputProps {
  value: number;
  min: number;
  max: number;
  ariaLabel: string;
  onCommit: (next: number) => void;
  className?: string;
}

function BufferedNumericInput({
  value,
  min,
  max,
  ariaLabel,
  onCommit,
  className = "",
}: BufferedNumericInputProps) {
  const [draft, setDraft] = useState(String(value));
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) {
      setDraft(String(value));
    }
  }, [value]);

  const clampValue = (raw: string): number => {
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) {
      return value;
    }
    return Math.max(min, Math.min(max, parsed));
  };

  return (
    <input
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      aria-label={ariaLabel}
      value={draft}
      onFocus={() => {
        focusedRef.current = true;
      }}
      onChange={(e) => {
        const cleaned = e.target.value.replace(/[^\d]/g, "");
        setDraft(cleaned);
        if (cleaned !== "") {
          const n = Number.parseInt(cleaned, 10);
          if (Number.isFinite(n) && n >= min && n <= max) {
            onCommit(n);
          }
        }
      }}
      onBlur={() => {
        focusedRef.current = false;
        const committed = draft.trim() === "" ? value : clampValue(draft);
        setDraft(String(committed));
        onCommit(committed);
      }}
      className={`focus-visible:outline-none ${className}`.trim()}
    />
  );
}

export default function OnboardingPage() {
  const router = useRouter();
  const prefersReducedMotion = Boolean(useReducedMotion());

  const [bootLoading, setBootLoading] = useState(true);
  const [step, setStep] = useState<OnboardingStep>(1);
  const [navDir, setNavDir] = useState<1 | -1>(1);
  const [displayName, setDisplayName] = useState("");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [pendingAvatarFile, setPendingAvatarFile] = useState<File | null>(null);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [feedbackInfo, setFeedbackInfo] = useState<string | null>(null);

  // Step 1: Couple pairing
  const [coupleId, setCoupleId] = useState<string | null>(null);
  const [isPaired, setIsPaired] = useState(false);
  const [partnerName, setPartnerName] = useState<string | null>(null);
  const [generatedCode, setGeneratedCode] = useState<string | null>(null);
  const [joinCodeInput, setJoinCodeInput] = useState("");
  const [pairMode, setPairMode] = useState<"create" | "join">("create");
  const [pairingBusy, setPairingBusy] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  // Step 2: Opal cascade & Cal AI pills
  const [goal, setGoal] = useState<GoalId | null>(null);
  const [weeklyWorkoutDays, setWeeklyWorkoutDays] = useState<number | null>(
    null
  );
  const [waterGoalMl, setWaterGoalMl] = useState<number>(2000);
  const [waterChosen, setWaterChosen] = useState(false);
  const [kcalTargetInput, setKcalTargetInput] = useState("");

  // Step 3: Interactive body metrics (SlingSlider)
  const [heightCm, setHeightCm] = useState<number>(170);
  const [weightKg, setWeightKg] = useState<number>(70);
  const [metricsTouched, setMetricsTouched] = useState(false);

  // Step 4: Diet SSE parsing & editable preview
  const [dietText, setDietText] = useState("");
  const [dietStreaming, setDietStreaming] = useState(false);
  const [dietStreamBuffer, setDietStreamBuffer] = useState("");
  const [dietSource, setDietSource] = useState<
    "gemini" | "deterministic" | null
  >(null);
  const [parsedDiet, setParsedDiet] = useState<ParsedDietPlan | null>(null);
  const dietAbortRef = useRef<AbortController | null>(null);

  // Step 5: Workout SSE parsing & editable preview
  const [workoutText, setWorkoutText] = useState("");
  const [workoutStreaming, setWorkoutStreaming] = useState(false);
  const [workoutStreamBuffer, setWorkoutStreamBuffer] = useState("");
  const [workoutSource, setWorkoutSource] = useState<
    "gemini" | "deterministic" | null
  >(null);
  const [parsedWorkout, setParsedWorkout] =
    useState<ParsedWorkoutRoutine | null>(null);
  const workoutAbortRef = useRef<AbortController | null>(null);

  // Step 6: Push + Commit
  const [pushBusy, setPushBusy] = useState(false);
  const [pushStatus, setPushStatus] = useState<
    "idle" | "subscribed" | "skipped" | "unavailable"
  >("idle");
  const [pushMessage, setPushMessage] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);

  useEffect(() => {
    let active = true;

    try {
      const savedMetrics = window.localStorage.getItem("tandem_body_metrics");
      if (savedMetrics) {
        const parsed = JSON.parse(savedMetrics) as {
          heightCm?: unknown;
          weightKg?: unknown;
        };
        if (
          typeof parsed.heightCm === "number" &&
          Number.isFinite(parsed.heightCm)
        ) {
          setHeightCm(Math.min(185, Math.max(145, Math.round(parsed.heightCm))));
        }
        if (
          typeof parsed.weightKg === "number" &&
          Number.isFinite(parsed.weightKg)
        ) {
          setWeightKg(Math.min(110, Math.max(45, Math.round(parsed.weightKg))));
        }
      }
    } catch {
      // Ignore malformed or blocked localStorage
    }

    async function loadMe() {
      try {
        const res = await fetch("/api/auth/me", { cache: "no-store" });
        if (res.status === 401) {
          router.replace("/login");
          return;
        }
        if (!res.ok) {
          if (active) setBootLoading(false);
          return;
        }
        const data = (await res.json()) as MeProfileResponse;
        if (!active) return;

        if (data.user?.displayName) {
          setDisplayName(data.user.displayName);
        }
        if (data.user?.avatarUrl !== undefined) {
          setAvatarUrl(data.user.avatarUrl ?? null);
        }
        if (data.user?.dailyWaterGoalMl) {
          setWaterGoalMl(data.user.dailyWaterGoalMl);
        }
        if (data.user?.dailyKcalTarget) {
          setKcalTargetInput(String(data.user.dailyKcalTarget));
        }
        if (data.coupleId) {
          setCoupleId(data.coupleId);
        }
        if (data.couple?.paired) {
          setIsPaired(true);
          setPartnerName(data.couple.partner?.displayName ?? "seu par");
          try {
            window.localStorage.removeItem("tandem_pending_pair_code");
          } catch {
            // Ignore storage errors
          }
        } else if (data.couple?.pendingInviteCode) {
          setGeneratedCode(data.couple.pendingInviteCode);
        } else if (!data.coupleId) {
          try {
            const pending = window.localStorage
              .getItem("tandem_pending_pair_code")
              ?.trim()
              .toUpperCase();
            if (pending && pending.length >= 6) {
              setJoinCodeInput(pending);
              setPairMode("join");
            }
          } catch {
            // Ignore storage errors
          }
        }
      } catch {
        // Non-fatal: allow continuing if offline check fails transiently
      } finally {
        if (active) setBootLoading(false);
      }
    }

    void loadMe();

    return () => {
      active = false;
      dietAbortRef.current?.abort();
      workoutAbortRef.current?.abort();
    };
  }, [router]);

  const clearBanners = () => {
    setFeedbackError(null);
    setFeedbackInfo(null);
  };

  const navigateToStep = (nextStep: OnboardingStep) => {
    setNavDir(nextStep >= step ? 1 : -1);
    setStep(nextStep);
  };

  const saveBodyMetrics = (nextHeight: number, nextWeight: number) => {
    try {
      window.localStorage.setItem(
        "tandem_body_metrics",
        JSON.stringify({ heightCm: nextHeight, weightKg: nextWeight })
      );
    } catch {
      // Ignore storage errors
    }
  };

  const handleHeightChange = (nextHeight: number) => {
    setHeightCm(nextHeight);
    setMetricsTouched(true);
    saveBodyMetrics(nextHeight, weightKg);
  };

  const handleWeightChange = (nextWeight: number) => {
    setWeightKg(nextWeight);
    setMetricsTouched(true);
    saveBodyMetrics(heightCm, nextWeight);
  };

  const handleAvatarFileSelect = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || avatarUploading) return;
    clearBanners();
    triggerHaptic("light");
    setPendingAvatarFile(file);
  };

  const handleCroppedAvatarUpload = async (file: File) => {
    if (avatarUploading) return;

    clearBanners();
    setAvatarUploading(true);
    triggerHaptic("light");
    showApolloThinking("Enviando foto...");

    try {
      const uploaded = await uploadAvatarPhoto(file);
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
        const errMsg = body.error || "Não foi possível salvar sua foto.";
        triggerHaptic("error");
        setFeedbackError(errMsg);
        showApolloError(errMsg);
        return;
      }

      setAvatarUrl(body.user?.avatarUrl ?? uploaded.url);
      triggerHaptic("confirm");
      showApolloSuccess("Foto salva!", "laugh_wave");
    } catch (err) {
      const errMsg =
        err instanceof Error ? err.message : "Erro ao enviar foto de perfil.";
      triggerHaptic("error");
      setFeedbackError(errMsg);
      showApolloError(errMsg);
    } finally {
      setAvatarUploading(false);
    }
  };

  const handleBack = () => {
    triggerHaptic("light");
    clearBanners();
    if (step > 1) {
      navigateToStep((step - 1) as OnboardingStep);
    } else {
      router.push("/login");
    }
  };

  const handleCreateCoupleInvite = async () => {
    if (pairingBusy) return;
    clearBanners();
    setPairingBusy(true);
    triggerHaptic("light");

    try {
      const res = await fetch("/api/couple/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create" }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        coupleId?: string;
        inviteCode?: string;
        error?: string;
      };

      if (!res.ok) {
        triggerHaptic("error");
        setFeedbackError(
          data.error?.includes("already exists")
            ? "Um casal já foi criado. Peça o código ao seu par e use 'Tenho um código'."
            : data.error || "Não foi possível gerar o código de convite."
        );
        return;
      }

      setCoupleId(data.coupleId ?? null);
      setGeneratedCode(data.inviteCode ?? null);
      triggerHaptic("confirm");
      setFeedbackInfo("Código criado! Envie para seu par conectar a conta.");
    } catch {
      triggerHaptic("error");
      setFeedbackError("Erro de rede ao criar convite.");
    } finally {
      setPairingBusy(false);
    }
  };

  const handleJoinCouple = async () => {
    const cleanCode = joinCodeInput.trim().toUpperCase();
    if (cleanCode.length < 6) {
      triggerHaptic("error");
      setFeedbackError("Digite o código completo (mínimo 6 caracteres).");
      return;
    }

    clearBanners();
    setPairingBusy(true);
    triggerHaptic("light");

    try {
      const res = await fetch("/api/couple/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "join", inviteCode: cleanCode }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        coupleId?: string;
        paired?: boolean;
        error?: string;
      };

      if (!res.ok) {
        triggerHaptic("error");
        setFeedbackError(
          data.error === "Invalid invite code"
            ? "Código de convite inválido. Confira com seu par."
            : data.error === "Cannot pair with yourself"
              ? "Você não pode parear com seu próprio código."
              : data.error || "Não foi possível parear com este código."
        );
        return;
      }

      setCoupleId(data.coupleId ?? null);
      setIsPaired(Boolean(data.paired));
      try {
        window.localStorage.removeItem("tandem_pending_pair_code");
      } catch {
        // Ignore storage errors
      }
      triggerHaptic("confirm");
      setFeedbackInfo("Casal conectado! O duelo 1v1 já está pronto.");
    } catch {
      triggerHaptic("error");
      setFeedbackError("Erro de rede ao conectar casal.");
    } finally {
      setPairingBusy(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!generatedCode) return;
    try {
      await navigator.clipboard.writeText(generatedCode);
      setCopiedCode(true);
      triggerHaptic("confirm");
      showApolloSuccess("Código copiado!", "laugh_wave");
      setTimeout(() => setCopiedCode(false), 2400);
    } catch {
      triggerHaptic("light");
      setFeedbackInfo(`Código: ${generatedCode}`);
      showApolloError("Não foi possível copiar automaticamente.");
    }
  };

  const handleCopyInviteLink = async () => {
    if (!generatedCode || typeof window === "undefined") return;
    const inviteUrl = `${window.location.origin}/login?code=${encodeURIComponent(generatedCode)}`;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopiedLink(true);
      triggerHaptic("confirm");
      showApolloSuccess("Link de convite copiado!", "laugh_wave");
      setTimeout(() => setCopiedLink(false), 2400);
    } catch {
      triggerHaptic("light");
      setFeedbackInfo(`Link: ${inviteUrl}`);
      showApolloError("Não foi possível copiar automaticamente.");
    }
  };

  const handleParseDiet = async () => {
    if (!dietText.trim() || dietStreaming) {
      if (!dietText.trim()) {
        const errMsg = "Cole sua dieta ou carregue a dieta exemplo primeiro.";
        triggerHaptic("error");
        setFeedbackError(errMsg);
        showApolloError(errMsg);
      }
      return;
    }

    clearBanners();
    dietAbortRef.current?.abort();
    const controller = new AbortController();
    dietAbortRef.current = controller;

    setDietStreaming(true);
    setDietStreamBuffer("");
    setDietSource(null);
    triggerHaptic("light");
    showApolloThinking("Estruturando dieta com IA...");

    try {
      await consumeParseSseStream<ParsedDietPlan>({
        url: "/api/onboarding/parse-diet",
        rawText: dietText,
        signal: controller.signal,
        onChunk: (chunk) => {
          setDietStreamBuffer((prev) => prev + chunk);
        },
        onParsed: (plan, source) => {
          setParsedDiet(plan);
          setDietSource(source);
          if (!waterChosen && plan.dailyWaterGoalMl) {
            setWaterGoalMl(plan.dailyWaterGoalMl);
          }
        },
        onDone: (source) => {
          setDietSource(source);
          triggerHaptic("confirm");
          showApolloSuccess("Dieta estruturada!", "laugh_wave");
        },
      });
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        const errMsg =
          err instanceof Error ? err.message : "Erro ao interpretar dieta.";
        triggerHaptic("error");
        setFeedbackError(errMsg);
        showApolloError(errMsg);
      }
    } finally {
      setDietStreaming(false);
    }
  };

  const handleParseWorkout = async () => {
    if (!workoutText.trim() || workoutStreaming) {
      if (!workoutText.trim()) {
        const errMsg = "Cole seu treino ou carregue o treino exemplo primeiro.";
        triggerHaptic("error");
        setFeedbackError(errMsg);
        showApolloError(errMsg);
      }
      return;
    }

    clearBanners();
    workoutAbortRef.current?.abort();
    const controller = new AbortController();
    workoutAbortRef.current = controller;

    setWorkoutStreaming(true);
    setWorkoutStreamBuffer("");
    setWorkoutSource(null);
    triggerHaptic("light");
    showApolloThinking("Estruturando treino com IA...");

    try {
      await consumeParseSseStream<ParsedWorkoutRoutine>({
        url: "/api/onboarding/parse-workout",
        rawText: workoutText,
        signal: controller.signal,
        onChunk: (chunk) => {
          setWorkoutStreamBuffer((prev) => prev + chunk);
        },
        onParsed: (routine, source) => {
          setParsedWorkout(routine);
          setWorkoutSource(source);
        },
        onDone: (source) => {
          setWorkoutSource(source);
          triggerHaptic("confirm");
          showApolloSuccess("Treino estruturado!", "flex");
        },
      });
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        const errMsg =
          err instanceof Error ? err.message : "Erro ao interpretar treino.";
        triggerHaptic("error");
        setFeedbackError(errMsg);
        showApolloError(errMsg);
      }
    } finally {
      setWorkoutStreaming(false);
    }
  };

  const handleEnablePush = async () => {
    if (pushBusy) return;
    clearBanners();
    setPushBusy(true);
    triggerHaptic("light");

    try {
      if (
        typeof window === "undefined" ||
        !("Notification" in window) ||
        !("serviceWorker" in navigator)
      ) {
        setPushStatus("unavailable");
        setPushMessage(
          "Notificações push não são suportadas neste navegador."
        );
        return;
      }

      const configRes = await fetch("/api/push/subscribe", {
        cache: "no-store",
      });
      const configData = (await configRes.json().catch(() => ({}))) as {
        configured?: boolean;
        vapidPublicKey?: string | null;
      };

      if (!configRes.ok || !configData.configured || !configData.vapidPublicKey) {
        setPushStatus("unavailable");
        setPushMessage(
          "Chaves VAPID não configuradas no servidor — você pode continuar normalmente."
        );
        return;
      }

      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setPushStatus("skipped");
        setPushMessage(
          "Permissão recusada. Você poderá ativar depois nas configurações."
        );
        return;
      }

      const registration = await waitForServiceWorkerReady(3000);
      const existing = await registration.pushManager.getSubscription();
      const subscription =
        existing ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(
            configData.vapidPublicKey
          ) as unknown as BufferSource,
        }));

      const p256dhBuf = subscription.getKey("p256dh");
      const authBuf = subscription.getKey("auth");
      if (!p256dhBuf || !authBuf) {
        setPushStatus("unavailable");
        setPushMessage("Não foi possível ler as chaves da inscrição push.");
        return;
      }

      const saveRes = await fetch("/api/push/subscribe", {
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

      if (!saveRes.ok) {
        triggerHaptic("error");
        setFeedbackError("Não foi possível salvar a assinatura push.");
        return;
      }

      setPushStatus("subscribed");
      setPushMessage("Notificações ativadas com sucesso!");
      triggerHaptic("confirm");
    } catch (err) {
      setPushStatus("unavailable");
      setPushMessage(
        err instanceof Error && err.message
          ? err.message
          : "Não foi possível configurar push neste dispositivo agora."
      );
    } finally {
      setPushBusy(false);
    }
  };

  const handleCommitOnboarding = async () => {
    if (committing) return;
    clearBanners();

    let validatedDiet: ParsedDietPlan | undefined;
    if (parsedDiet) {
      const check = parsedDietPlanSchema.safeParse({
        ...parsedDiet,
        dailyWaterGoalMl: waterGoalMl,
      });
      if (!check.success) {
        const errMsg =
          "Confira os campos da sua dieta: cada refeição precisa de nome e ao menos 1 item.";
        triggerHaptic("error");
        setFeedbackError(errMsg);
        showApolloError(errMsg);
        return;
      }
      validatedDiet = check.data;
    }

    let validatedWorkout: ParsedWorkoutRoutine | undefined;
    if (parsedWorkout) {
      const check = parsedWorkoutRoutineSchema.safeParse(parsedWorkout);
      if (!check.success) {
        const errMsg = "Confira os dias do seu treino antes de finalizar.";
        triggerHaptic("error");
        setFeedbackError(errMsg);
        showApolloError(errMsg);
        return;
      }
      validatedWorkout = check.data;
    }

    if (!validatedDiet && !validatedWorkout) {
      const errMsg =
        "Analise ao menos sua dieta (etapa 4) ou seu treino (etapa 5) para continuar.";
      triggerHaptic("error");
      setFeedbackError(errMsg);
      showApolloError(errMsg);
      return;
    }

    const parsedKcal = kcalTargetInput.trim()
      ? Number.parseInt(kcalTargetInput.trim(), 10)
      : null;

    setCommitting(true);
    triggerHaptic("light");
    showApolloThinking("Salvando seu plano...");

    try {
      const res = await fetch("/api/onboarding/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(validatedDiet
            ? { dietPlan: validatedDiet, rawDietText: dietText }
            : {}),
          ...(validatedWorkout
            ? { workoutRoutine: validatedWorkout, rawWorkoutText: workoutText }
            : {}),
          dailyWaterGoalMl: waterGoalMl,
          dailyKcalTarget:
            parsedKcal !== null &&
            Number.isFinite(parsedKcal) &&
            parsedKcal >= 500 &&
            parsedKcal <= 10_000
              ? parsedKcal
              : null,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        const errMsg =
          data.error || "Não foi possível salvar seu plano. Tente novamente.";
        triggerHaptic("error");
        setFeedbackError(errMsg);
        showApolloError(errMsg);
        setCommitting(false);
        return;
      }

      triggerHaptic("confirm");
      showApolloSuccess("Tudo pronto para o duelo!", "fire");
      router.push("/");
      router.refresh();
    } catch {
      const errMsg = "Falha de rede ao salvar onboarding.";
      triggerHaptic("error");
      setFeedbackError(errMsg);
      showApolloError(errMsg);
      setCommitting(false);
    }
  };

  const goToNextStep = () => {
    clearBanners();
    if (step === 4 && !parsedDiet) {
      triggerHaptic("error");
      setFeedbackError(
        "Clique em 'Analisar dieta com IA' antes de avançar (ou pule esta etapa se quiser enviar só o treino)."
      );
      return;
    }
    if (step === 5 && !parsedWorkout && !parsedDiet) {
      triggerHaptic("error");
      setFeedbackError(
        "Analise seu treino ou volte para analisar a dieta — ao menos um plano é necessário."
      );
      return;
    }
    triggerHaptic("light");
    if (step < 6) {
      navigateToStep((step + 1) as OnboardingStep);
    }
  };

  if (bootLoading) {
    return (
      <div className="space-y-4 pt-6">
        <SkeletonCard />
        <SkeletonCard />
        <SkeletonCard />
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col">
      {/* Top Cal AI Progress Header */}
      <header className="flex items-center gap-3 py-2">
        <button
          type="button"
          aria-label="Voltar etapa"
          onClick={handleBack}
          className="pressable-touch flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-primary)]"
        >
          <AppIcon name="chevronLeft" size={20} />
        </button>

        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-3)]">
          <div
            className="h-full rounded-full transition-all duration-300 ease-[var(--ease-out)]"
            style={{
              width: `${(step / 6) * 100}%`,
              backgroundImage: "var(--grad-progress)",
            }}
          />
        </div>

        <span className="font-lcd min-w-[44px] text-right text-xs font-semibold text-[var(--text-secondary)]">
          {step}/6
        </span>
      </header>

      {/* Inline Feedback Banners */}
      {feedbackError && (
        <div
          role="alert"
          className="mt-2 rounded-2xl border border-[var(--status-danger-border)] bg-[var(--status-danger-soft)] px-4 py-3 text-[13px] font-medium text-[var(--status-danger)]"
        >
          {feedbackError}
        </div>
      )}
      {feedbackInfo && (
        <div
          role="status"
          className="mt-2 rounded-2xl border border-[var(--accent-mint-border)] bg-[var(--status-success-soft)] px-4 py-3 text-[13px] font-medium text-[var(--status-success)]"
        >
          {feedbackInfo}
        </div>
      )}

      {/* Main Step Viewport */}
      <div className="relative mt-4 flex-1 pb-6">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.div
            key={step}
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, x: navDir * 28, scale: 0.985 }
            }
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, x: navDir * -24, scale: 0.985 }
            }
            transition={
              prefersReducedMotion
                ? { duration: 0.14 }
                : STEP_SPRING
            }
            className="w-full"
          >
            {step === 1 && (
              <div className="space-y-6">
                <div className="flex flex-col items-center text-center">
                  <ApolloMascot state="laugh_wave" size={136} priority />
                  <h1 className="mt-3 text-[26px] font-bold leading-tight tracking-[-0.03em] text-[var(--text-primary)]">
                    {displayName
                      ? `Oi, ${displayName}! Vamos conectar o casal?`
                      : "Oi! Vamos conectar vocês dois?"}
                  </h1>
                  <p className="mt-1.5 max-w-[320px] text-[14px] text-[var(--text-secondary)]">
                    O Tandem funciona em dupla: um gera o código e o outro entra
                    para disputar o streak diário.
                  </p>
                </div>

                <GroupedSection title="Sua foto de perfil">
                  <div className="flex flex-col items-center gap-3 p-4 text-center">
                    <UserAvatar
                      src={avatarUrl}
                      name={displayName}
                      size={72}
                      ring="mint"
                    />
                    <label className="pressable-touch inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-4 text-[13px] font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent-mint-border)]">
                      <AppIcon name="camera" size={16} />
                      <span>
                        {avatarUploading
                          ? "Enviando foto..."
                          : avatarUrl
                            ? "Trocar foto"
                            : "Adicionar foto de perfil"}
                      </span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/avif"
                        disabled={avatarUploading}
                        onChange={handleAvatarFileSelect}
                        className="sr-only focus-visible:outline-none"
                      />
                    </label>
                  </div>
                </GroupedSection>

                {isPaired ? (
                  <GroupedSection title="Status do casal">
                    <GroupedRow
                      leading={
                        <AppIcon
                          name="checkCircle"
                          filled
                          size={22}
                          className="text-[var(--accent-mint-text)]"
                        />
                      }
                      title={`Conectado com ${partnerName ?? "seu par"}`}
                      subtitle="Vocês já compartilham o streak do casal e o feed privado."
                    />
                  </GroupedSection>
                ) : (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] p-1">
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic("light");
                          clearBanners();
                          setPairMode("create");
                        }}
                        className={`relative z-10 min-h-[44px] cursor-pointer rounded-full px-3 text-[13px] font-semibold transition-colors ${
                          pairMode === "create"
                            ? "text-[var(--text-primary)]"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        {pairMode === "create" && (
                          <motion.span
                            layoutId="onboarding-pair-mode"
                            transition={
                              prefersReducedMotion
                                ? { duration: 0 }
                                : { type: "spring", stiffness: 420, damping: 32 }
                            }
                            className="absolute inset-0 -z-10 rounded-full bg-[var(--surface-2)] shadow-sm"
                          />
                        )}
                        Gerar código
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic("light");
                          clearBanners();
                          setPairMode("join");
                        }}
                        className={`relative z-10 min-h-[44px] cursor-pointer rounded-full px-3 text-[13px] font-semibold transition-colors ${
                          pairMode === "join"
                            ? "text-[var(--text-primary)]"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        {pairMode === "join" && (
                          <motion.span
                            layoutId="onboarding-pair-mode"
                            transition={
                              prefersReducedMotion
                                ? { duration: 0 }
                                : { type: "spring", stiffness: 420, damping: 32 }
                            }
                            className="absolute inset-0 -z-10 rounded-full bg-[var(--surface-2)] shadow-sm"
                          />
                        )}
                        Tenho um código
                      </button>
                    </div>

                    {pairMode === "create" ? (
                      <GroupedSection
                        title="Convite do casal"
                        footer="Compartilhe este código com seu par pelo WhatsApp para parear as contas."
                      >
                        {generatedCode ? (
                          <div className="space-y-3 p-4">
                            <div className="rounded-2xl border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-4 py-3 text-center">
                              <span className="block text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                                Seu código de pareamento
                              </span>
                              <span className="font-lcd mt-1 block text-xl font-bold tracking-[0.14em] text-[var(--text-primary)]">
                                {generatedCode}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={handleCopyInvite}
                              className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-3)] px-4 text-[14px] font-semibold text-[var(--text-primary)]"
                            >
                              <IconSwap
                                name={copiedCode ? "check" : "copy"}
                                size={18}
                              />
                              <span>
                                {copiedCode ? "Código copiado!" : "Copiar código"}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={handleCopyInviteLink}
                              className="pressable-touch flex min-h-[46px] w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-[var(--accent-solid-bg)] px-4 text-[14px] font-semibold text-[var(--accent-solid-fg)]"
                            >
                              <IconSwap
                                name={copiedLink ? "check" : "send"}
                                size={17}
                              />
                              <span>
                                {copiedLink
                                  ? "Link de convite copiado!"
                                  : "Copiar link para enviar ao par"}
                              </span>
                            </button>
                          </div>
                        ) : coupleId ? (
                          <GroupedRow
                            leading={
                              <AppIcon
                                name="heart"
                                filled
                                size={20}
                                className="text-[var(--accent-mint-text)]"
                              />
                            }
                            title="Convite do casal já criado"
                            subtitle="Aguardando seu par entrar com o código gerado."
                          />
                        ) : (
                          <div className="p-4">
                            <button
                              type="button"
                              disabled={pairingBusy}
                              onClick={handleCreateCoupleInvite}
                              className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-[var(--accent-solid-bg)] px-4 text-[15px] font-semibold text-[var(--accent-solid-fg)] disabled:opacity-60"
                            >
                              <AppIcon name="heart" size={18} />
                              <span>
                                {pairingBusy
                                  ? "Gerando código..."
                                  : "Gerar código de convite"}
                              </span>
                            </button>
                          </div>
                        )}
                      </GroupedSection>
                    ) : (
                      <GroupedSection
                        title="Entrar com código do par"
                        footer="Digite o código exibido na tela do seu par."
                      >
                        <div className="space-y-3 p-4">
                          <input
                            type="text"
                            value={joinCodeInput}
                            minLength={6}
                            maxLength={64}
                            onChange={(e) =>
                              setJoinCodeInput(e.target.value.toUpperCase())
                            }
                            placeholder="EX: A1B2C3D4..."
                            aria-label="Código de convite do casal"
                            className="font-lcd min-h-[48px] w-full rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-3)] px-4 text-center text-[16px] font-semibold tracking-[0.12em] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus-visible:outline-none"
                          />
                          <button
                            type="button"
                            disabled={pairingBusy}
                            onClick={handleJoinCouple}
                            className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-[var(--accent-solid-bg)] px-4 text-[15px] font-semibold text-[var(--accent-solid-fg)] disabled:opacity-60"
                          >
                            <AppIcon name="check" size={18} />
                            <span>
                              {pairingBusy ? "Conectando..." : "Conectar casal"}
                            </span>
                          </button>
                        </div>
                      </GroupedSection>
                    )}
                  </div>
                )}
              </div>
            )}

            {step === 2 && (
              <div className="space-y-6">
                <div className="flex items-center gap-3">
                  <ApolloMascot state="blink" size={56} priority />
                  <p className="text-[13px] font-medium text-[var(--text-secondary)]">
                    Apollo está calibrando o desafio do casal para vocês.
                  </p>
                </div>

                {/* Opal Blurred Dialogue Cascade */}
                <div className="space-y-4">
                  {goal !== null && (
                    <motion.div
                      layout={!prefersReducedMotion}
                      initial={
                        prefersReducedMotion
                          ? false
                          : { opacity: 0, y: 10, scale: 0.98 }
                      }
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      transition={
                        prefersReducedMotion ? { duration: 0 } : CASCADE_SPRING
                      }
                      className="space-y-1"
                    >
                      <p className="opal-blurred-past text-[18px] font-semibold leading-snug">
                        Qual é o foco principal de vocês agora?
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic("light");
                          setGoal(null);
                        }}
                        className="opal-blurred-answer min-h-[44px] cursor-pointer text-left text-[20px] font-semibold leading-snug"
                      >
                        {GOAL_OPTIONS.find((g) => g.id === goal)?.label}
                      </button>
                    </motion.div>
                  )}

                  {goal !== null && weeklyWorkoutDays !== null && (
                    <motion.div
                      layout={!prefersReducedMotion}
                      initial={
                        prefersReducedMotion
                          ? false
                          : { opacity: 0, y: 10, scale: 0.98 }
                      }
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      transition={
                        prefersReducedMotion ? { duration: 0 } : CASCADE_SPRING
                      }
                      className="space-y-1"
                    >
                      <p className="opal-blurred-past text-[18px] font-semibold leading-snug">
                        Quantos dias de treino por semana?
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic("light");
                          setWeeklyWorkoutDays(null);
                        }}
                        className="opal-blurred-answer min-h-[44px] cursor-pointer text-left text-[20px] font-semibold leading-snug"
                      >
                        {weeklyWorkoutDays} dias por semana
                      </button>
                    </motion.div>
                  )}

                  {/* Active Crisp Question */}
                  <div className="relative">
                    <AnimatePresence mode="popLayout" initial={false}>
                      <motion.h1
                        key={
                          goal === null
                            ? "q-goal"
                            : weeklyWorkoutDays === null
                              ? "q-days"
                              : "q-water"
                        }
                        layout={!prefersReducedMotion}
                        initial={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, y: 10, scale: 0.98 }
                        }
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, y: -10, scale: 0.98 }
                        }
                        transition={
                          prefersReducedMotion
                            ? { duration: 0.12 }
                            : CASCADE_SPRING
                        }
                        className="w-full text-[22px] font-semibold leading-snug tracking-[-0.02em] text-[var(--text-primary)]"
                      >
                        {goal === null
                          ? "Qual é o foco principal de vocês agora?"
                          : weeklyWorkoutDays === null
                            ? "Quantos dias por semana vocês treinam?"
                            : "Qual a meta diária de água?"}
                      </motion.h1>
                    </AnimatePresence>
                  </div>
                </div>

                {/* Cal AI 60px Option Pills */}
                <div className="relative">
                  <AnimatePresence mode="popLayout" initial={false}>
                    {goal === null && (
                      <motion.div
                        key="stage-goal"
                        initial={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, y: 12, scale: 0.98 }
                        }
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, y: -10, scale: 0.98 }
                        }
                        transition={
                          prefersReducedMotion
                            ? { duration: 0.12 }
                            : CASCADE_SPRING
                        }
                        className="w-full space-y-3"
                      >
                        {GOAL_OPTIONS.map((opt, idx) => (
                          <motion.button
                            key={opt.id}
                            type="button"
                            initial={
                              prefersReducedMotion
                                ? false
                                : { opacity: 0, y: 10, scale: 0.98 }
                            }
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            transition={
                              prefersReducedMotion
                                ? { duration: 0 }
                                : {
                                    ...CASCADE_SPRING,
                                    delay: idx * 0.035,
                                  }
                            }
                            onClick={() => {
                              triggerHaptic("light");
                              setGoal(opt.id);
                            }}
                            className="pressable-touch flex min-h-[60px] w-full cursor-pointer items-center gap-3.5 rounded-[22px] border border-[var(--border-hairline)] bg-[var(--surface-pill)] px-4 py-3 text-left transition-colors hover:border-[var(--accent-mint-border)]"
                          >
                            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface-2)] text-[var(--accent-mint-text)]">
                              <AppIcon name={opt.icon} size={20} />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block text-[16px] font-medium text-[var(--text-primary)]">
                                {opt.label}
                              </span>
                              <span className="block text-[12px] text-[var(--text-secondary)]">
                                {opt.subtitle}
                              </span>
                            </span>
                            <span className="h-5 w-5 shrink-0 rounded-full border border-[var(--border-hairline-strong)]" />
                          </motion.button>
                        ))}
                      </motion.div>
                    )}

                    {/* Opal / Cal AI Circular Numeric Bubbles: Workout Days */}
                    {goal !== null && weeklyWorkoutDays === null && (
                      <motion.div
                        key="stage-days"
                        initial={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, y: 12, scale: 0.98 }
                        }
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, y: -10, scale: 0.98 }
                        }
                        transition={
                          prefersReducedMotion
                            ? { duration: 0.12 }
                            : CASCADE_SPRING
                        }
                        className="flex w-full flex-wrap items-center justify-center gap-3 py-4"
                      >
                        {WORKOUT_DAYS_CHOICES.map((days, idx) => (
                          <motion.button
                            key={days}
                            type="button"
                            initial={
                              prefersReducedMotion
                                ? false
                                : { opacity: 0, y: 8, scale: 0.92 }
                            }
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            transition={
                              prefersReducedMotion
                                ? { duration: 0 }
                                : {
                                    ...CASCADE_SPRING,
                                    delay: idx * 0.03,
                                  }
                            }
                            onClick={() => {
                              triggerHaptic("light");
                              setWeeklyWorkoutDays(days);
                            }}
                            className="font-lcd pressable-touch flex h-[68px] w-[68px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-hairline-strong)] bg-[var(--surface-3)] text-[22px] font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent-mint-border)]"
                          >
                            {days}
                          </motion.button>
                        ))}
                      </motion.div>
                    )}

                    {/* Circular Numeric Bubbles: Daily Water + Optional Kcal */}
                    {goal !== null && weeklyWorkoutDays !== null && (
                      <motion.div
                        key="stage-water"
                        initial={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, y: 12, scale: 0.98 }
                        }
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, y: -10, scale: 0.98 }
                        }
                        transition={
                          prefersReducedMotion
                            ? { duration: 0.12 }
                            : CASCADE_SPRING
                        }
                        className="w-full space-y-6"
                      >
                        <div className="flex flex-wrap items-center justify-center gap-3 py-2">
                          {WATER_CHOICES_ML.map((ml, idx) => {
                            const selected = waterGoalMl === ml;
                            return (
                              <motion.button
                                key={ml}
                                type="button"
                                initial={
                                  prefersReducedMotion
                                    ? false
                                    : { opacity: 0, y: 8, scale: 0.92 }
                                }
                                animate={{ opacity: 1, y: 0, scale: 1 }}
                                transition={
                                  prefersReducedMotion
                                    ? { duration: 0 }
                                    : {
                                        ...CASCADE_SPRING,
                                        delay: idx * 0.03,
                                      }
                                }
                                onClick={() => {
                                  triggerHaptic("confirm");
                                  setWaterGoalMl(ml);
                                  setWaterChosen(true);
                                }}
                                className={`font-lcd pressable-touch flex h-[68px] w-[68px] cursor-pointer flex-col items-center justify-center rounded-full border text-[15px] font-semibold transition-colors ${
                                  selected
                                    ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                                    : "border-[var(--border-hairline-strong)] bg-[var(--surface-3)] text-[var(--text-primary)]"
                                }`}
                              >
                                <span>{(ml / 1000).toFixed(1)}L</span>
                              </motion.button>
                            );
                          })}
                        </div>

                        <GroupedSection
                          title="Calorias (Opcional)"
                          footer="Se sua dieta for qualitativa (sem contar calorias), deixe em branco."
                        >
                          <label className="flex min-h-[52px] items-center gap-3 px-4 py-2">
                            <AppIcon
                              name="flame"
                              size={18}
                              className="text-[var(--text-secondary)]"
                            />
                            <input
                              type="number"
                              min={500}
                              max={10000}
                              inputMode="numeric"
                              value={kcalTargetInput}
                              onChange={(e) => setKcalTargetInput(e.target.value)}
                              placeholder="Meta diária de kcal (opcional)"
                              className="font-lcd w-full bg-transparent text-[16px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:outline-none focus-visible:outline-none"
                            />
                          </label>
                        </GroupedSection>

                        {waterChosen && (
                          <p className="text-center text-xs font-medium text-[var(--accent-mint-text)]">
                            Meta definida: {waterGoalMl} ml por dia
                          </p>
                        )}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>
            )}

            {step === 3 && (
              <div className="space-y-4">
                <div className="flex items-center gap-3">
                  <ApolloMascot
                    state={metricsTouched ? "laugh_wave" : "blink"}
                    size={56}
                    priority
                  />
                  <div>
                    <h1 className="text-[22px] font-bold tracking-[-0.03em] text-[var(--text-primary)]">
                      Altura e peso
                    </h1>
                    <p className="mt-0.5 text-[13px] text-[var(--text-secondary)]">
                      Puxe a bolinha para trás e solte — ou deslize as barras.
                    </p>
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="opal-ambient-card overflow-visible p-3.5">
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <p className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                        Altura
                      </p>
                      <span className="font-lcd text-[11px] font-medium text-[var(--text-muted)]">
                        145–185 cm
                      </span>
                    </div>
                    <SlingSlider
                      label="Altura"
                      unit="cm"
                      min={145}
                      max={185}
                      defaultValue={heightCm}
                      hint={false}
                      onChange={handleHeightChange}
                    />
                  </div>

                  <div className="opal-ambient-card overflow-visible p-3.5">
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <p className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                        Peso
                      </p>
                      <span className="font-lcd text-[11px] font-medium text-[var(--text-muted)]">
                        45–110 kg
                      </span>
                    </div>
                    <SlingSlider
                      label="Peso"
                      unit="kg"
                      min={45}
                      max={110}
                      defaultValue={weightKg}
                      hint
                      hintText="Arraste as barras para ajustar ou puxe a bolinha vermelha e solte."
                      onChange={handleWeightChange}
                    />
                  </div>
                </div>
              </div>
            )}

            {step === 4 && (
              <div className="space-y-5">
                <div className="flex items-center gap-3.5">
                  <ApolloMascot
                    state={
                      dietStreaming
                        ? "blink"
                        : parsedDiet
                          ? "laugh_wave"
                          : "blink"
                    }
                    size={64}
                    priority
                  />
                  <div>
                    <h1 className="text-[24px] font-bold tracking-[-0.03em] text-[var(--text-primary)]">
                      Cole sua dieta
                    </h1>
                    <p className="mt-1 text-[14px] text-[var(--text-secondary)]">
                      Pode ser do WhatsApp, Markdown ou anotações. Nossa IA
                      organiza cada refeição e opção em segundos.
                    </p>
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic("light");
                        clearBanners();
                        setDietText(SAMPLE_DIET_TEXT);
                      }}
                      className="pressable-touch flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-4 text-[13px] font-semibold text-[var(--accent-mint-text)]"
                    >
                      <AppIcon name="utensils" size={16} />
                      <span>Carregar dieta exemplo</span>
                    </button>

                    {dietText.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic("light");
                          setDietText("");
                          setParsedDiet(null);
                          setDietStreamBuffer("");
                        }}
                        className="flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-3)]"
                      >
                        <AppIcon name="trash" size={15} />
                        <span>Limpar</span>
                      </button>
                    )}
                  </div>

                  <textarea
                    value={dietText}
                    onChange={(e) => setDietText(e.target.value)}
                    maxLength={16000}
                    rows={7}
                    placeholder="*Café da Manhã*&#10;*Pão com ovo*&#10;• 2 ovos mexidos&#10;• 1 pão francês..."
                    aria-label="Texto completo da dieta"
                    className="w-full rounded-[22px] border border-[var(--border-hairline)] bg-[var(--surface-2)] p-4 text-[15px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-mint-border)] focus:outline-none focus-visible:outline-none"
                  />

                  <button
                    type="button"
                    disabled={dietStreaming}
                    onClick={handleParseDiet}
                    className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--accent-solid-bg)] px-5 text-[15px] font-semibold text-[var(--accent-solid-fg)] disabled:opacity-60"
                  >
                    <AppIcon name="bolt" size={18} />
                    <span>
                      {dietStreaming
                        ? "Estruturando dieta ao vivo..."
                        : parsedDiet
                          ? "Reanalisar dieta com IA"
                          : "Analisar dieta com IA"}
                    </span>
                  </button>
                </div>

                {dietStreaming && (
                  <div className="space-y-2.5 rounded-[22px] border border-[var(--border-hairline)] bg-[var(--surface-2)] p-4">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-3)]">
                      <div
                        className="h-full w-2/3 animate-pulse rounded-full"
                        style={{ backgroundImage: "var(--grad-progress)" }}
                      />
                    </div>
                    <p className="font-lcd max-h-28 overflow-hidden text-xs leading-relaxed text-[var(--text-secondary)]">
                      {dietStreamBuffer || "Conectando stream do modelo..."}
                    </p>
                  </div>
                )}

                {parsedDiet && !dietStreaming && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-3 py-1 text-xs font-semibold text-[var(--accent-mint-text)]">
                        {parsedDiet.slots.length} refeições
                      </span>
                      <span className="font-lcd rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3 py-1 text-xs text-[var(--text-secondary)]">
                        Água: {parsedDiet.dailyWaterGoalMl} ml
                      </span>
                      <span className="font-lcd rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3 py-1 text-xs text-[var(--text-secondary)]">
                        Livre/sem: {parsedDiet.weeklyFreeMealsLimit}x
                      </span>
                      {dietSource && (
                        <span className="rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 py-1 text-[11px] font-medium text-[var(--text-muted)]">
                          {dietSource === "gemini"
                            ? "Gemini Stream"
                            : "Parser PT-BR"}
                        </span>
                      )}
                    </div>

                    {parsedDiet.slots.map((slot, slotIdx) => (
                      <GroupedSection
                        key={`slot-${slotIdx}`}
                        title={`Refeição ${slotIdx + 1}`}
                        rightLabel={slot.timeHint ?? `${slot.options.length} opções`}
                      >
                        <div className="flex items-center gap-2 px-4 py-3">
                          <input
                            type="text"
                            value={slot.name}
                            maxLength={100}
                            aria-label={`Nome da refeição ${slotIdx + 1}`}
                            onChange={(e) => {
                              const nextVal = e.target.value;
                              setParsedDiet((prev) => {
                                if (!prev) return prev;
                                const nextSlots = [...prev.slots];
                                nextSlots[slotIdx] = {
                                  ...nextSlots[slotIdx],
                                  name: nextVal,
                                };
                                return { ...prev, slots: nextSlots };
                              });
                            }}
                            className="min-h-[44px] flex-1 bg-transparent text-[15px] font-semibold text-[var(--text-primary)] focus:outline-none focus-visible:outline-none"
                          />
                          {parsedDiet.slots.length > 1 && (
                            <button
                              type="button"
                              aria-label={`Remover ${slot.name}`}
                              onClick={() => {
                                triggerHaptic("light");
                                setParsedDiet((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        slots: prev.slots.filter(
                                          (_, idx) => idx !== slotIdx
                                        ),
                                      }
                                    : prev
                                );
                              }}
                              className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-3)] hover:text-[var(--status-danger)]"
                            >
                              <AppIcon name="trash" size={16} />
                            </button>
                          )}
                        </div>

                        {slot.options.map((opt, optIdx) => (
                          <div key={optIdx} className="space-y-2 px-4 py-3">
                            <div className="flex items-center justify-between gap-2">
                              <input
                                type="text"
                                value={opt.title}
                                maxLength={120}
                                aria-label={`Título da opção ${optIdx + 1}`}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setParsedDiet((prev) => {
                                    if (!prev) return prev;
                                    const nextSlots = [...prev.slots];
                                    const nextOptions = [
                                      ...nextSlots[slotIdx].options,
                                    ];
                                    nextOptions[optIdx] = {
                                      ...nextOptions[optIdx],
                                      title: val,
                                    };
                                    nextSlots[slotIdx] = {
                                      ...nextSlots[slotIdx],
                                      options: nextOptions,
                                    };
                                    return { ...prev, slots: nextSlots };
                                  });
                                }}
                                className="min-h-[44px] flex-1 bg-transparent text-[14px] font-semibold text-[var(--accent-mint-text)] focus:outline-none focus-visible:outline-none"
                              />
                              <label className="flex items-center gap-1 rounded-full bg-[var(--surface-3)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)]">
                                <input
                                  type="number"
                                  min={0}
                                  max={10000}
                                  inputMode="numeric"
                                  aria-label={`Calorias estimadas para ${opt.title}`}
                                  value={opt.estCalories ?? ""}
                                  placeholder="kcal"
                                  onChange={(e) => {
                                    const raw = e.target.value.trim();
                                    const parsedNum = raw
                                      ? Number.parseInt(raw, 10)
                                      : null;
                                    setParsedDiet((prev) => {
                                      if (!prev) return prev;
                                      const nextSlots = [...prev.slots];
                                      const nextOptions = [
                                        ...nextSlots[slotIdx].options,
                                      ];
                                      nextOptions[optIdx] = {
                                        ...nextOptions[optIdx],
                                        estCalories:
                                          parsedNum !== null &&
                                          Number.isFinite(parsedNum)
                                            ? Math.max(
                                                0,
                                                Math.min(10000, parsedNum)
                                              )
                                            : null,
                                      };
                                      nextSlots[slotIdx] = {
                                        ...nextSlots[slotIdx],
                                        options: nextOptions,
                                      };
                                      return { ...prev, slots: nextSlots };
                                    });
                                  }}
                                  className="font-lcd w-14 bg-transparent text-right text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus-visible:outline-none"
                                />
                                <span>kcal</span>
                              </label>
                            </div>

                            <ul className="space-y-1.5">
                              {opt.items.map((item, itemIdx) => (
                                <li
                                  key={itemIdx}
                                  className="flex items-center gap-2 text-[13px] text-[var(--text-secondary)]"
                                >
                                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-mint)]" />
                                  <input
                                    type="text"
                                    value={item}
                                    maxLength={500}
                                    aria-label={`Item ${itemIdx + 1}`}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setParsedDiet((prev) => {
                                        if (!prev) return prev;
                                        const nextSlots = [...prev.slots];
                                        const nextOptions = [
                                          ...nextSlots[slotIdx].options,
                                        ];
                                        const nextItems = [
                                          ...nextOptions[optIdx].items,
                                        ];
                                        nextItems[itemIdx] = val;
                                        nextOptions[optIdx] = {
                                          ...nextOptions[optIdx],
                                          items: nextItems,
                                        };
                                        nextSlots[slotIdx] = {
                                          ...nextSlots[slotIdx],
                                          options: nextOptions,
                                        };
                                        return { ...prev, slots: nextSlots };
                                      });
                                    }}
                                    className="min-h-[36px] flex-1 bg-transparent text-[var(--text-secondary)] focus:text-[var(--text-primary)] focus:outline-none focus-visible:outline-none"
                                  />
                                  {opt.items.length > 1 && (
                                    <button
                                      type="button"
                                      aria-label="Remover item"
                                      onClick={() => {
                                        triggerHaptic("light");
                                        setParsedDiet((prev) => {
                                          if (!prev) return prev;
                                          const nextSlots = [...prev.slots];
                                          const nextOptions = [
                                            ...nextSlots[slotIdx].options,
                                          ];
                                          nextOptions[optIdx] = {
                                            ...nextOptions[optIdx],
                                            items: nextOptions[
                                              optIdx
                                            ].items.filter(
                                              (_, i) => i !== itemIdx
                                            ),
                                          };
                                          nextSlots[slotIdx] = {
                                            ...nextSlots[slotIdx],
                                            options: nextOptions,
                                          };
                                          return { ...prev, slots: nextSlots };
                                        });
                                      }}
                                      className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                                    >
                                      <AppIcon name="close" size={14} />
                                    </button>
                                  )}
                                </li>
                              ))}
                            </ul>

                            {opt.items.length < 40 && (
                              <button
                                type="button"
                                onClick={() => {
                                  triggerHaptic("light");
                                  setParsedDiet((prev) => {
                                    if (!prev) return prev;
                                    const nextSlots = [...prev.slots];
                                    const nextOptions = [
                                      ...nextSlots[slotIdx].options,
                                    ];
                                    nextOptions[optIdx] = {
                                      ...nextOptions[optIdx],
                                      items: [
                                        ...nextOptions[optIdx].items,
                                        "Novo item",
                                      ],
                                    };
                                    nextSlots[slotIdx] = {
                                      ...nextSlots[slotIdx],
                                      options: nextOptions,
                                    };
                                    return { ...prev, slots: nextSlots };
                                  });
                                }}
                                className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 text-xs font-semibold text-[var(--accent-mint-text)]"
                              >
                                <AppIcon name="plus" size={14} />
                                <span>Adicionar item</span>
                              </button>
                            )}
                          </div>
                        ))}
                      </GroupedSection>
                    ))}
                  </div>
                )}
              </div>
            )}

            {step === 5 && (
              <div className="space-y-5">
                <div className="flex items-center gap-3.5">
                  <ApolloMascot
                    state={
                      workoutStreaming
                        ? "blink"
                        : parsedWorkout
                          ? "flex"
                          : "blink"
                    }
                    size={64}
                    priority
                  />
                  <div>
                    <h1 className="text-[24px] font-bold tracking-[-0.03em] text-[var(--text-primary)]">
                      Cole sua divisão de treino
                    </h1>
                    <p className="mt-1 text-[14px] text-[var(--text-secondary)]">
                      Inclua dias, séries, slots abertos (&ldquo;1 exercício de
                      ombro&rdquo;) ou dias espelhados (&ldquo;repetir
                      Segunda&rdquo;).
                    </p>
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic("light");
                        clearBanners();
                        setWorkoutText(SAMPLE_WORKOUT_TEXT);
                      }}
                      className="pressable-touch flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-4 text-[13px] font-semibold text-[var(--accent-mint-text)]"
                    >
                      <AppIcon name="dumbbell" size={16} />
                      <span>Carregar treino exemplo</span>
                    </button>

                    {workoutText.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic("light");
                          setWorkoutText("");
                          setParsedWorkout(null);
                          setWorkoutStreamBuffer("");
                        }}
                        className="flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-3)]"
                      >
                        <AppIcon name="trash" size={15} />
                        <span>Limpar</span>
                      </button>
                    )}
                  </div>

                  <textarea
                    value={workoutText}
                    onChange={(e) => setWorkoutText(e.target.value)}
                    maxLength={16000}
                    rows={6}
                    placeholder="Segunda: Peito e Costas&#10;• Supino Inclinado 3x 6-10&#10;Quarta: 1 exercício de ombro&#10;Sábado: repetir Segunda"
                    aria-label="Texto completo do treino"
                    className="w-full rounded-[22px] border border-[var(--border-hairline)] bg-[var(--surface-2)] p-4 text-[15px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-mint-border)] focus:outline-none focus-visible:outline-none"
                  />

                  <button
                    type="button"
                    disabled={workoutStreaming}
                    onClick={handleParseWorkout}
                    className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--accent-solid-bg)] px-5 text-[15px] font-semibold text-[var(--accent-solid-fg)] disabled:opacity-60"
                  >
                    <AppIcon name="bolt" size={18} />
                    <span>
                      {workoutStreaming
                        ? "Estruturando treino ao vivo..."
                        : parsedWorkout
                          ? "Reanalisar treino com IA"
                          : "Analisar treino com IA"}
                    </span>
                  </button>
                </div>

                {workoutStreaming && (
                  <div className="space-y-2.5 rounded-[22px] border border-[var(--border-hairline)] bg-[var(--surface-2)] p-4">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-3)]">
                      <div
                        className="h-full w-2/3 animate-pulse rounded-full"
                        style={{ backgroundImage: "var(--grad-progress)" }}
                      />
                    </div>
                    <p className="font-lcd max-h-28 overflow-hidden text-xs leading-relaxed text-[var(--text-secondary)]">
                      {workoutStreamBuffer || "Conectando stream do modelo..."}
                    </p>
                  </div>
                )}

                {parsedWorkout && !workoutStreaming && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-3 py-1 text-xs font-semibold text-[var(--accent-mint-text)]">
                        {parsedWorkout.days.length} dias de treino
                      </span>
                      {workoutSource && (
                        <span className="rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 py-1 text-[11px] font-medium text-[var(--text-muted)]">
                          {workoutSource === "gemini"
                            ? "Gemini Stream"
                            : "Parser PT-BR"}
                        </span>
                      )}
                    </div>

                    <GroupedSection title="Nome da rotina">
                      <div className="px-4 py-2">
                        <input
                          type="text"
                          value={parsedWorkout.name}
                          maxLength={120}
                          aria-label="Nome da rotina"
                          onChange={(e) =>
                            setParsedWorkout((prev) =>
                              prev ? { ...prev, name: e.target.value } : prev
                            )
                          }
                          className="min-h-[44px] w-full bg-transparent text-[15px] font-semibold text-[var(--text-primary)] focus:outline-none focus-visible:outline-none"
                        />
                      </div>
                    </GroupedSection>

                    {parsedWorkout.days.map((day, dayIdx) => {
                      const mirroredTarget =
                        day.mirrorsDayIndex !== null &&
                        day.mirrorsDayIndex !== undefined
                          ? parsedWorkout.days[day.mirrorsDayIndex]?.label
                          : null;

                      return (
                        <GroupedSection
                          key={`day-${dayIdx}`}
                          title={
                            day.dayOfWeek !== null &&
                            day.dayOfWeek !== undefined
                              ? WEEKDAY_NAMES_PT[day.dayOfWeek] ??
                                `Dia ${dayIdx + 1}`
                              : `Dia ${dayIdx + 1}`
                          }
                          rightLabel={
                            mirroredTarget
                              ? "Dia espelhado"
                              : `${day.exercises.length} exercícios`
                          }
                        >
                          <div className="px-4 py-3">
                            <input
                              type="text"
                              value={day.label}
                              maxLength={120}
                              aria-label={`Rótulo do dia ${dayIdx + 1}`}
                              onChange={(e) => {
                                const val = e.target.value;
                                setParsedWorkout((prev) => {
                                  if (!prev) return prev;
                                  const nextDays = [...prev.days];
                                  nextDays[dayIdx] = {
                                    ...nextDays[dayIdx],
                                    label: val,
                                  };
                                  return { ...prev, days: nextDays };
                                });
                              }}
                              className="min-h-[44px] w-full bg-transparent text-[15px] font-semibold text-[var(--text-primary)] focus:outline-none focus-visible:outline-none"
                            />
                            {mirroredTarget && (
                              <p className="mt-1 text-xs font-medium text-[var(--accent-violet)]">
                                Repete automaticamente: {mirroredTarget}
                              </p>
                            )}
                          </div>

                          {day.exercises.map((ex, exIdx) => (
                            <div
                              key={exIdx}
                              className="space-y-2 px-4 py-3"
                            >
                              <div className="flex items-center gap-2">
                                <input
                                  type="text"
                                  value={ex.name}
                                  maxLength={120}
                                  aria-label={`Exercício ${exIdx + 1}`}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setParsedWorkout((prev) => {
                                      if (!prev) return prev;
                                      const nextDays = [...prev.days];
                                      const nextExercises = [
                                        ...nextDays[dayIdx].exercises,
                                      ];
                                      nextExercises[exIdx] = {
                                        ...nextExercises[exIdx],
                                        name: val,
                                      };
                                      nextDays[dayIdx] = {
                                        ...nextDays[dayIdx],
                                        exercises: nextExercises,
                                      };
                                      return { ...prev, days: nextDays };
                                    });
                                  }}
                                  className="min-h-[44px] min-w-0 flex-1 bg-transparent text-[14px] font-medium text-[var(--text-primary)] focus:outline-none focus-visible:outline-none"
                                />
                                {ex.isOpenSlot && (
                                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--accent-mint-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-mint-text)]">
                                    <AppIcon name="bolt" size={11} />
                                    <span>
                                      Slot aberto
                                      {ex.muscleGroup
                                        ? ` · ${ex.muscleGroup}`
                                        : ""}
                                    </span>
                                  </span>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                <label className="flex min-h-[36px] items-center gap-1 rounded-xl bg-[var(--surface-3)] px-2.5 text-xs text-[var(--text-secondary)]">
                                  <span>Séries</span>
                                  <BufferedNumericInput
                                    min={1}
                                    max={20}
                                    ariaLabel={`Séries de ${ex.name}`}
                                    value={ex.targetSets}
                                    onCommit={(nextSets) => {
                                      setParsedWorkout((prev) => {
                                        if (!prev) return prev;
                                        const nextDays = [...prev.days];
                                        const nextExercises = [
                                          ...nextDays[dayIdx].exercises,
                                        ];
                                        nextExercises[exIdx] = {
                                          ...nextExercises[exIdx],
                                          targetSets: nextSets,
                                        };
                                        nextDays[dayIdx] = {
                                          ...nextDays[dayIdx],
                                          exercises: nextExercises,
                                        };
                                        return { ...prev, days: nextDays };
                                      });
                                    }}
                                    className="font-lcd w-9 bg-transparent text-center font-semibold text-[var(--text-primary)] focus:outline-none focus-visible:outline-none"
                                  />
                                </label>

                                <label className="flex min-h-[36px] items-center gap-1 rounded-xl bg-[var(--surface-3)] px-2.5 text-xs text-[var(--text-secondary)]">
                                  <span>Reps</span>
                                  <input
                                    type="text"
                                    maxLength={40}
                                    aria-label={`Repetições de ${ex.name}`}
                                    value={ex.targetReps}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setParsedWorkout((prev) => {
                                        if (!prev) return prev;
                                        const nextDays = [...prev.days];
                                        const nextExercises = [
                                          ...nextDays[dayIdx].exercises,
                                        ];
                                        nextExercises[exIdx] = {
                                          ...nextExercises[exIdx],
                                          targetReps: val,
                                        };
                                        nextDays[dayIdx] = {
                                          ...nextDays[dayIdx],
                                          exercises: nextExercises,
                                        };
                                        return { ...prev, days: nextDays };
                                      });
                                    }}
                                    className="font-lcd w-14 bg-transparent text-center font-semibold text-[var(--text-primary)] focus:outline-none focus-visible:outline-none"
                                  />
                                </label>

                                <label className="flex min-h-[36px] items-center gap-1 rounded-xl bg-[var(--surface-3)] px-2.5 text-xs text-[var(--text-secondary)]">
                                  <span>Descanso</span>
                                  <BufferedNumericInput
                                    min={0}
                                    max={600}
                                    ariaLabel={`Descanso em segundos de ${ex.name}`}
                                    value={ex.restSeconds}
                                    onCommit={(nextRest) => {
                                      setParsedWorkout((prev) => {
                                        if (!prev) return prev;
                                        const nextDays = [...prev.days];
                                        const nextExercises = [
                                          ...nextDays[dayIdx].exercises,
                                        ];
                                        nextExercises[exIdx] = {
                                          ...nextExercises[exIdx],
                                          restSeconds: nextRest,
                                        };
                                        nextDays[dayIdx] = {
                                          ...nextDays[dayIdx],
                                          exercises: nextExercises,
                                        };
                                        return { ...prev, days: nextDays };
                                      });
                                    }}
                                    className="font-lcd w-11 bg-transparent text-center font-semibold text-[var(--text-primary)] focus:outline-none focus-visible:outline-none"
                                  />
                                  <span>s</span>
                                </label>
                              </div>
                            </div>
                          ))}
                        </GroupedSection>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {step === 6 && (
              <div className="space-y-6">
                <div className="flex flex-col items-center text-center">
                  <ApolloMascot state="fire" size={136} priority />
                  <h1 className="mt-3 text-[26px] font-bold leading-tight tracking-[-0.03em] text-[var(--text-primary)]">
                    Tudo pronto para o duelo!
                  </h1>
                  <p className="mt-1.5 max-w-[320px] text-[14px] text-[var(--text-secondary)]">
                    Ative lembretes inteligentes para proteger seu streak às 20h
                    e receber notificações do seu par.
                  </p>
                </div>

                <GroupedSection title="Notificações Web Push">
                  <GroupedRow
                    leading={
                      <AppIcon
                        name="bell"
                        filled={pushStatus === "subscribed"}
                        size={20}
                        className="text-[var(--accent-mint-text)]"
                      />
                    }
                    title="Lembretes de refeição e alerta 20h"
                    subtitle="Aviso só quando o streak estiver em risco ou seu par enviar um nudge."
                  />
                  <div className="space-y-2.5 p-4">
                    <button
                      type="button"
                      disabled={pushBusy || pushStatus === "subscribed"}
                      onClick={handleEnablePush}
                      className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-[var(--accent-solid-bg)] px-4 text-[15px] font-semibold text-[var(--accent-solid-fg)] disabled:opacity-60"
                    >
                      <AppIcon name="bell" size={18} />
                      <span>
                        {pushBusy
                          ? "Ativando..."
                          : pushStatus === "subscribed"
                            ? "Notificações ativadas"
                            : "Ativar notificações"}
                      </span>
                    </button>

                    {pushStatus !== "subscribed" && (
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic("light");
                          setPushStatus("skipped");
                          setPushMessage("Você pode ativar depois em Perfil.");
                        }}
                        className="flex min-h-[44px] w-full cursor-pointer items-center justify-center rounded-2xl text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-3)]"
                      >
                        Pular por agora
                      </button>
                    )}

                    {pushMessage && (
                      <p className="text-center text-xs text-[var(--text-secondary)]">
                        {pushMessage}
                      </p>
                    )}
                  </div>
                </GroupedSection>

                <GroupedSection title="Resumo do seu plano">
                  <GroupedRow
                    leading={<AppIcon name="utensils" size={18} />}
                    title="Plano alimentar"
                    trailing={
                      <span className="font-lcd text-xs font-semibold">
                        {parsedDiet
                          ? `${parsedDiet.slots.length} refeições`
                          : "Não enviado"}
                      </span>
                    }
                  />
                  <GroupedRow
                    leading={<AppIcon name="dumbbell" size={18} />}
                    title="Rotina de força"
                    trailing={
                      <span className="font-lcd text-xs font-semibold">
                        {parsedWorkout
                          ? `${parsedWorkout.days.length} dias`
                          : "Não enviado"}
                      </span>
                    }
                  />
                  <GroupedRow
                    leading={<AppIcon name="drop" size={18} />}
                    title="Meta diária de água"
                    trailing={
                      <span className="font-lcd text-xs font-semibold">
                        {waterGoalMl} ml
                      </span>
                    }
                  />
                  <GroupedRow
                    leading={<AppIcon name="user" size={18} />}
                    title="Medidas"
                    trailing={
                      <span className="font-lcd text-xs font-semibold">
                        {heightCm} cm · {weightKg} kg
                      </span>
                    }
                  />
                </GroupedSection>
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </div>

      {/* Bottom-lit Primary Action Pill */}
      <footer className="sticky bottom-0 z-20 bg-gradient-to-t from-[var(--bg-canvas)] via-[var(--bg-canvas)]/90 to-transparent pt-3">
        {step < 6 ? (
          <div className="space-y-2">
            <button
              type="button"
              disabled={
                step === 2 && (goal === null || weeklyWorkoutDays === null)
              }
              onClick={goToNextStep}
              className="opal-bottom-lit-pill pressable-touch flex h-[58px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-6 text-[16px] font-semibold disabled:cursor-not-allowed disabled:opacity-45"
            >
              <span>Continuar</span>
              <AppIcon name="chevronRight" size={18} />
            </button>

            {step === 4 && !parsedDiet && (
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("light");
                  clearBanners();
                  navigateToStep(5);
                }}
                className="flex min-h-[44px] w-full cursor-pointer items-center justify-center text-[13px] font-medium text-[var(--text-secondary)]"
              >
                Pular dieta e configurar só o treino
              </button>
            )}

            {step === 5 && !parsedWorkout && parsedDiet && (
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("light");
                  clearBanners();
                  navigateToStep(6);
                }}
                className="flex min-h-[44px] w-full cursor-pointer items-center justify-center text-[13px] font-medium text-[var(--text-secondary)]"
              >
                Pular treino por enquanto
              </button>
            )}
          </div>
        ) : (
          <button
            type="button"
            disabled={committing}
            onClick={handleCommitOnboarding}
            className="opal-bottom-lit-pill pressable-touch flex h-[58px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-6 text-[16px] font-semibold disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span>
              {committing ? "Salvando seu plano..." : "Finalizar e entrar"}
            </span>
            {!committing && <AppIcon name="check" size={18} />}
          </button>
        )}
      </footer>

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
