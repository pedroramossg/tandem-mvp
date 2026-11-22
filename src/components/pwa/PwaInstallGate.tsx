"use client";

import { AnimatePresence, motion, useReducedMotion, type PanInfo } from "motion/react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ApolloMascot } from "@/components/apollo/ApolloMascot";
import { AppIcon } from "@/components/ui/AppIcon";
import { showApolloSuccess } from "@/lib/feedback-hud";
import { triggerHaptic } from "@/lib/haptics";

const BYPASS_STORAGE_KEY = "tandem_pwa_gate_bypass";
const TOTAL_STEPS = 3;

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

export interface PwaInstallGateProps {
  inviteCode?: string | null;
  children: ReactNode;
}

function readEnvironmentState() {
  const isStandalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone) ||
    document.referrer.startsWith("android-app://");

  const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
  const isIOS =
    /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const forcePreview =
    new URLSearchParams(window.location.search).get("pwa") === "guide";

  let bypassed = false;
  if (!forcePreview) {
    try {
      bypassed = window.sessionStorage.getItem(BYPASS_STORAGE_KEY) === "1";
    } catch {
      bypassed = false;
    }
  }

  return { isStandalone, isMobile, isIOS, forcePreview, bypassed };
}

export function PwaInstallGate({ inviteCode, children }: PwaInstallGateProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());

  const [checked, setChecked] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [isIOS, setIsIOS] = useState(true);
  const [forcePreview, setForcePreview] = useState(false);
  const [bypassed, setBypassed] = useState(false);
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);

  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState(1);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [isPromptingInstall, setIsPromptingInstall] = useState(false);

  const wasShowingGateRef = useRef(false);

  const syncEnvironment = useCallback(() => {
    const next = readEnvironmentState();
    const wasShowing = wasShowingGateRef.current;

    setIsStandalone(next.isStandalone);
    setIsMobile(next.isMobile);
    setIsIOS(next.isIOS);
    setForcePreview(next.forcePreview);
    setBypassed(next.bypassed);
    setChecked(true);

    if (wasShowing && next.isStandalone) {
      triggerHaptic("confirm");
      showApolloSuccess("Tandem pronto no modo app!", "laugh_wave");
    }
  }, []);

  useEffect(() => {
    syncEnvironment();

    const mediaQuery = window.matchMedia("(display-mode: standalone)");
    const handleMediaChange = () => syncEnvironment();
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        syncEnvironment();
      }
    };
    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };
    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      syncEnvironment();
    };

    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", handleMediaChange);
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);

    return () => {
      if (typeof mediaQuery.removeEventListener === "function") {
        mediaQuery.removeEventListener("change", handleMediaChange);
      }
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener(
        "beforeinstallprompt",
        handleBeforeInstallPrompt
      );
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, [syncEnvironment]);

  const shouldShowGate =
    checked && !isStandalone && (isMobile || forcePreview) && !bypassed;

  useEffect(() => {
    wasShowingGateRef.current = shouldShowGate;
  }, [shouldShowGate]);

  const goToStep = useCallback((nextStep: number) => {
    const bounded = Math.max(0, Math.min(TOTAL_STEPS - 1, nextStep));
    setStep((prev) => {
      if (bounded === prev) return prev;
      setDirection(bounded > prev ? 1 : -1);
      triggerHaptic("light");
      return bounded;
    });
  }, []);

  const handleDragEnd = (
    _event: MouseEvent | TouchEvent | PointerEvent,
    info: PanInfo
  ) => {
    if (info.offset.x < -48 || info.velocity.x < -300) {
      goToStep(step + 1);
    } else if (info.offset.x > 48 || info.velocity.x > 300) {
      goToStep(step - 1);
    }
  };

  const handleCopyInvite = async () => {
    if (!inviteCode) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(inviteCode);
      } else {
        const input = document.createElement("textarea");
        input.value = inviteCode;
        input.setAttribute("readonly", "");
        input.style.position = "fixed";
        input.style.opacity = "0";
        document.body.appendChild(input);
        input.select();
        document.execCommand("copy");
        document.body.removeChild(input);
      }
      triggerHaptic("confirm");
      setCopiedInvite(true);
      showApolloSuccess("Código copiado! Cole ao abrir pela Tela de Início.", "laugh_wave");
      window.setTimeout(() => setCopiedInvite(false), 3000);
    } catch {
      triggerHaptic("error");
    }
  };

  const handleNativeInstall = async () => {
    if (!deferredPrompt || isPromptingInstall) return;
    setIsPromptingInstall(true);
    try {
      triggerHaptic("light");
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === "accepted") {
        setDeferredPrompt(null);
        triggerHaptic("confirm");
        showApolloSuccess("Tandem adicionado! Abra pelo ícone na Tela de Início.", "laugh_wave");
      }
    } finally {
      setIsPromptingInstall(false);
    }
  };

  const handleBypassGate = () => {
    triggerHaptic("light");
    try {
      window.sessionStorage.setItem(BYPASS_STORAGE_KEY, "1");
    } catch {
      // Safe no-op if sessionStorage is restricted
    }
    setBypassed(true);
  };

  // Hydration-safe: render children during SSR and until client environment check finishes
  if (!checked || !shouldShowGate) {
    return <>{children}</>;
  }

  const trimmedInvite = inviteCode?.trim() || null;

  return (
    <div
      className="fixed inset-0 z-50 flex h-dvh w-full flex-col justify-between overflow-hidden bg-[var(--bg-canvas)] px-5 pt-[max(14px,env(safe-area-inset-top))] pb-[max(14px,env(safe-area-inset-bottom))]"
      style={{ backgroundImage: "var(--halo-ambient)" }}
    >
      <div className="mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col justify-between gap-2">
        {/* Top Mascot + Progress Header */}
        <header className="flex shrink-0 flex-col items-center gap-1.5 text-center">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3 py-1 shadow-sm">
            <span className="text-[11px] font-semibold tracking-wide text-[var(--text-secondary)]">
              Passo {step + 1} de {TOTAL_STEPS}
            </span>
          </div>

          <ApolloMascot
            state="laugh_wave"
            size={80}
            moodGlow="mint"
            priority
          />

          {/* Step progress bars */}
          <div
            className="flex w-36 items-center gap-1.5"
            aria-label={`Progresso: passo ${step + 1} de ${TOTAL_STEPS}`}
          >
            {Array.from({ length: TOTAL_STEPS }).map((_, idx) => {
              const active = idx === step;
              const completed = idx < step;
              return (
                <button
                  key={`pwa-step-${idx}`}
                  type="button"
                  onClick={() => goToStep(idx)}
                  aria-label={`Ir para o passo ${idx + 1}`}
                  className="-my-1.5 inline-flex min-h-[44px] flex-1 items-center justify-center"
                >
                  <span
                    className={`h-1.5 w-full rounded-full transition-all duration-300 ${
                      active
                        ? "bg-[var(--accent-mint)]"
                        : completed
                          ? "bg-[var(--text-primary)]"
                          : "bg-[var(--border-hairline-strong)]"
                    }`}
                  />
                </button>
              );
            })}
          </div>
        </header>

        {/* Invite Code Pill Banner (when opened via ?code=XXXX) */}
        {trimmedInvite && (
          <div className="shrink-0 rounded-2xl border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-3.5 py-2.5">
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--accent-mint-text)]">
                  Convite do seu par detectado:
                </span>
                <span className="font-lcd rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-1)] px-2.5 py-0.5 text-xs font-bold tracking-wider text-[var(--text-primary)]">
                  {trimmedInvite}
                </span>
              </div>
              <button
                type="button"
                onClick={handleCopyInvite}
                className="pressable-touch inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-1)] px-3 text-xs font-semibold text-[var(--text-primary)]"
              >
                <AppIcon name={copiedInvite ? "check" : "copy"} size={15} />
                <span>
                  {copiedInvite
                    ? "Código copiado! Cole ao abrir o app"
                    : "Copiar código antes de instalar"}
                </span>
              </button>
            </div>
          </div>
        )}

        {/* Swipeable 3-Step Onboarding Card */}
        <main className="relative flex min-h-0 flex-1 flex-col justify-center overflow-hidden">
          <AnimatePresence mode="popLayout" custom={direction} initial={false}>
            <motion.section
              key={step}
              custom={direction}
              drag={prefersReducedMotion ? false : "x"}
              dragConstraints={{ left: 0, right: 0 }}
              dragElastic={0.18}
              onDragEnd={handleDragEnd}
              initial={
                prefersReducedMotion
                  ? false
                  : { opacity: 0, x: direction > 0 ? 32 : -32, scale: 0.98 }
              }
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={
                prefersReducedMotion
                  ? undefined
                  : { opacity: 0, x: direction > 0 ? -32 : 32, scale: 0.98 }
              }
              transition={
                prefersReducedMotion
                  ? { duration: 0 }
                  : { type: "spring", stiffness: 360, damping: 32 }
              }
              className="ambient-rule-card flex w-full flex-col gap-3 p-5 shadow-sm"
            >
              {step === 0 && (
                <>
                  <div className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]">
                    <AppIcon name="bell" filled size={18} />
                  </div>
                  <div className="space-y-1.5">
                    <h1 className="text-xl font-bold leading-tight tracking-tight text-[var(--text-primary)]">
                      {isIOS || !isMobile
                        ? "Instale o Tandem no seu iPhone"
                        : "Instale o Tandem no seu celular"}
                    </h1>
                    <p className="text-[13px] leading-snug text-[var(--text-secondary)]">
                      Para que as notificações de refeições, streak em risco e
                      cutucadas do seu par cheguem certinho{" "}
                      {isIOS || !isMobile ? "no iPhone" : "no seu aparelho"}, o
                      Tandem precisa estar na{" "}
                      <strong className="font-semibold text-[var(--text-primary)]">
                        Tela de Início
                      </strong>{" "}
                      como aplicativo (PWA).
                    </p>
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-0.5">
                    <div className="flex flex-col items-center gap-1 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-3)] p-2.5 text-center">
                      <AppIcon name="utensils" size={16} />
                      <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                        Refeições
                      </span>
                    </div>
                    <div className="flex flex-col items-center gap-1 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-3)] p-2.5 text-center">
                      <AppIcon name="flame" filled size={16} />
                      <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                        Streak 1v1
                      </span>
                    </div>
                    <div className="flex flex-col items-center gap-1 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-3)] p-2.5 text-center">
                      <AppIcon name="heart" filled size={16} />
                      <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                        Cutucadas
                      </span>
                    </div>
                  </div>
                </>
              )}

              {step === 1 && (
                <>
                  {deferredPrompt ? (
                    <>
                      <div className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]">
                        <AppIcon name="bolt" filled size={18} />
                      </div>
                      <div className="space-y-1.5">
                        <h2 className="text-xl font-bold leading-tight tracking-tight text-[var(--text-primary)]">
                          Instalação rápida em 1 toque
                        </h2>
                        <p className="text-[13px] leading-snug text-[var(--text-secondary)]">
                          Seu navegador já está pronto para instalar o Tandem
                          diretamente na Tela de Início com notificações ativas.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={handleNativeInstall}
                        disabled={isPromptingInstall}
                        className="pressable-touch inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl bg-[var(--accent-solid-bg)] px-5 text-sm font-semibold text-[var(--accent-solid-fg)] disabled:opacity-50"
                      >
                        <AppIcon name="plus" size={18} />
                        <span>
                          {isPromptingInstall
                            ? "Abrindo instalação..."
                            : "Instalar Tandem agora"}
                        </span>
                      </button>
                    </>
                  ) : (
                    <>
                      <div className="space-y-1.5">
                        <h2 className="text-xl font-bold leading-tight tracking-tight text-[var(--text-primary)]">
                          1. Toque no botão Compartilhar na barra do Safari
                        </h2>
                        <p className="text-[13px] leading-snug text-[var(--text-secondary)]">
                          Olhe para a barra inferior do Safari e toque no ícone
                          de quadrado com seta para cima.
                        </p>
                      </div>

                      {/* Interactive Apple Safari bottom bar mockup */}
                      <div
                        aria-hidden="true"
                        className="rounded-2xl border border-[var(--border-hairline-strong)] bg-[var(--surface-3)] p-2.5"
                      >
                        <div className="mb-2 flex items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-1)] px-3 py-1 text-[11px] font-medium text-[var(--text-muted)]">
                          tandem.app
                        </div>
                        <div className="relative flex items-center justify-between px-2 pt-0.5">
                          <span className="inline-flex h-9 w-9 items-center justify-center text-[var(--text-muted)]">
                            <AppIcon name="chevronLeft" size={18} />
                          </span>
                          <span className="inline-flex h-9 w-9 items-center justify-center text-[var(--text-muted)]">
                            <AppIcon name="chevronRight" size={18} />
                          </span>

                          {/* Highlighted Share Button */}
                          <div className="relative flex flex-col items-center">
                            <motion.div
                              animate={
                                prefersReducedMotion
                                  ? undefined
                                  : { y: [0, -4, 0] }
                              }
                              transition={{
                                duration: 1.4,
                                repeat: Infinity,
                                ease: "easeInOut",
                              }}
                              className="mb-1 rounded-full bg-[var(--accent-mint)] px-2 py-0.5 text-[10px] font-bold text-[var(--accent-solid-fg)] shadow-sm"
                            >
                              Compartilhar
                            </motion.div>
                            <div
                              className="inline-flex h-10 w-10 items-center justify-center rounded-xl border-2 border-[var(--accent-mint)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                              style={{
                                boxShadow:
                                  "0 0 0 5px rgba(14, 159, 135, 0.16)",
                              }}
                            >
                              <AppIcon name="share" size={20} />
                            </div>
                          </div>

                          <span className="inline-flex h-9 w-9 items-center justify-center text-[var(--text-muted)]">
                            <AppIcon name="heart" size={16} />
                          </span>
                          <span className="inline-flex h-9 w-9 items-center justify-center text-[var(--text-muted)]">
                            <AppIcon name="copy" size={16} />
                          </span>
                        </div>
                      </div>
                    </>
                  )}
                </>
              )}

              {step === 2 && (
                <>
                  <div className="space-y-1.5">
                    <h2 className="text-xl font-bold leading-tight tracking-tight text-[var(--text-primary)]">
                      Adicionar à Tela de Início e abrir por lá
                    </h2>
                    <p className="text-[13px] leading-snug text-[var(--text-secondary)]">
                      2. Toque no novo ícone do Tandem na Tela de Início para
                      abrir em modo app — lá suas notificações funcionam e você
                      entra com seu par.
                    </p>
                  </div>

                  {/* iOS Action Sheet Mockup */}
                  <div
                    aria-hidden="true"
                    className="rounded-2xl border border-[var(--border-hairline-strong)] bg-[var(--surface-3)] p-2.5"
                  >
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-center justify-between rounded-xl bg-[var(--surface-1)] px-3.5 py-2 text-xs text-[var(--text-muted)] opacity-60">
                        <span>Copiar link</span>
                        <AppIcon name="copy" size={14} />
                      </div>

                      <div className="flex items-center justify-between rounded-xl border-2 border-[var(--accent-mint)] bg-[var(--surface-1)] px-3.5 py-2.5 shadow-sm">
                        <span className="text-xs font-semibold text-[var(--text-primary)]">
                          Adicionar à Tela de Início
                        </span>
                        <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]">
                          <AppIcon name="plus" size={16} />
                        </span>
                      </div>

                      <div className="flex items-center justify-between rounded-xl bg-[var(--surface-1)] px-3.5 py-2 text-xs text-[var(--text-muted)] opacity-60">
                        <span>Adicionar aos Favoritos</span>
                        <AppIcon name="heart" size={14} />
                      </div>
                    </div>
                  </div>
                </>
              )}
            </motion.section>
          </AnimatePresence>
        </main>

        {/* Bottom Navigation Pills & Bypass */}
        <footer className="flex shrink-0 flex-col gap-1.5">
          <div className="flex items-center gap-3">
            {step > 0 && (
              <button
                type="button"
                onClick={() => goToStep(step - 1)}
                className="pressable-touch inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-2xl border border-[var(--border-hairline-strong)] bg-[var(--surface-2)] px-4 text-sm font-semibold text-[var(--text-primary)]"
              >
                <AppIcon name="chevronLeft" size={18} />
                <span>Voltar</span>
              </button>
            )}

            {step < TOTAL_STEPS - 1 && (
              <button
                type="button"
                onClick={() => goToStep(step + 1)}
                className="pressable-touch inline-flex min-h-[44px] flex-[2] items-center justify-center gap-1.5 rounded-2xl bg-[var(--accent-solid-bg)] px-5 text-sm font-semibold text-[var(--accent-solid-fg)]"
              >
                <span>Próximo</span>
                <AppIcon name="chevronRight" size={18} />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={handleBypassGate}
            className="pressable-touch inline-flex min-h-[44px] w-full items-center justify-center rounded-xl px-3 text-xs font-medium text-[var(--text-muted)] underline-offset-4 hover:text-[var(--text-secondary)] hover:underline"
          >
            Continuar pelo navegador sem notificações
          </button>
        </footer>
      </div>
    </div>
  );
}
