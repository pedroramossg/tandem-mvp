"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { ApolloMascot } from "@/components/apollo/ApolloMascot";
import { PwaInstallGate } from "@/components/pwa/PwaInstallGate";
import { AppIcon } from "@/components/ui/AppIcon";
import { GroupedSection } from "@/components/ui/GroupedSection";
import {
  showApolloError,
  showApolloSuccess,
  showApolloThinking,
} from "@/lib/feedback-hud";
import { triggerHaptic } from "@/lib/haptics";

type AuthMode = "login" | "register";

const SPLASH_DURATION_MS = 2100;

function mapAuthError(rawError: string | undefined, mode: AuthMode): string {
  if (!rawError) {
    return mode === "login"
      ? "Não foi possível entrar. Verifique seus dados."
      : "Não foi possível criar a conta. Verifique os dados informados.";
  }

  const lower = rawError.toLowerCase();
  if (lower.includes("invalid email or password")) {
    return "E-mail ou senha incorretos.";
  }
  if (lower.includes("invalid invite secret")) {
    return "Código de convite ou chave do casal inválida. Confira o código com seu par.";
  }
  if (lower.includes("cap reached")) {
    return "Este Tandem já atingiu o limite máximo de 2 contas.";
  }
  if (lower.includes("already exists")) {
    return "Já existe uma conta cadastrada com este e-mail.";
  }
  if (lower.includes("too many")) {
    return "Muitas tentativas seguidas. Aguarde alguns minutos e tente novamente.";
  }
  if (lower.includes("registration unavailable")) {
    return "Cadastro indisponível no momento (segredo não configurado no servidor).";
  }
  if (lower.includes("invalid request payload")) {
    return "Dados inválidos. Confira o e-mail e se a senha tem ao menos 8 caracteres.";
  }
  return rawError;
}

export default function LoginPage() {
  const router = useRouter();
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [showSplash, setShowSplash] = useState(true);
  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [inviteSecret, setInviteSecret] = useState("");
  const [urlInviteCode, setUrlInviteCode] = useState<string | null>(null);
  const [timezone, setTimezone] = useState("America/Sao_Paulo");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [succeeded, setSucceeded] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    try {
      const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (detected && detected.trim().length > 0) {
        setTimezone(detected.trim());
      }
    } catch {
      setTimezone("America/Sao_Paulo");
    }
  }, []);

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const codeParam = params.get("code")?.trim().toUpperCase();
      if (codeParam && codeParam.length >= 6) {
        setUrlInviteCode(codeParam);
        setMode("register");
        setInviteSecret(codeParam);
        try {
          window.localStorage.setItem("tandem_pending_pair_code", codeParam);
        } catch {
          // Safe no-op if localStorage is restricted
        }
        return;
      }

      const storedCode = window.localStorage
        .getItem("tandem_pending_pair_code")
        ?.trim()
        .toUpperCase();
      if (storedCode && storedCode.length >= 6) {
        setUrlInviteCode(storedCode);
        setMode("register");
        setInviteSecret(storedCode);
      }
    } catch {
      // Safe no-op if URL/localStorage access fails
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (prefersReducedMotion || params.get("nosplash") === "1") {
      setShowSplash(false);
      return;
    }

    const timer = window.setTimeout(() => {
      setShowSplash(false);
    }, SPLASH_DURATION_MS);

    return () => window.clearTimeout(timer);
  }, [prefersReducedMotion]);

  const isSplashVisible = showSplash && !prefersReducedMotion;

  useEffect(() => {
    if (!isSplashVisible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter" || event.key === "Escape") {
        event.preventDefault();
        triggerHaptic("light");
        setShowSplash(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isSplashVisible]);

  const dismissSplash = () => {
    triggerHaptic("light");
    setShowSplash(false);
  };

  const switchMode = (nextMode: AuthMode) => {
    triggerHaptic("light");
    setMode(nextMode);
    setErrorMessage(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    setErrorMessage(null);

    if (mode === "register" && password.length < 8) {
      const msg = "A senha precisa ter pelo menos 8 caracteres.";
      triggerHaptic("error");
      setErrorMessage(msg);
      showApolloError(msg);
      return;
    }

    setSubmitting(true);
    triggerHaptic("light");
    showApolloThinking(
      mode === "login"
        ? "Validando sua sessão..."
        : "Criando sua conta privada..."
    );

    try {
      const endpoint =
        mode === "login" ? "/api/auth/login" : "/api/auth/register";
      const payload =
        mode === "login"
          ? { email: email.trim(), password }
          : {
              email: email.trim(),
              displayName: displayName.trim(),
              password,
              inviteSecret: inviteSecret.trim(),
              timezone,
            };

      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });

      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        user?: { onboardingCompleted?: boolean };
      };

      if (!response.ok) {
        const mapped = mapAuthError(body.error, mode);
        triggerHaptic("error");
        setErrorMessage(mapped);
        showApolloError(mapped);
        setSubmitting(false);
        return;
      }

      setSucceeded(true);
      try {
        window.localStorage.removeItem("tandem_pending_pair_code");
      } catch {
        // Safe no-op if localStorage is restricted
      }
      triggerHaptic("confirm");
      showApolloSuccess(
        mode === "login" ? "Bem-vindo de volta!" : "Conta criada!",
        "laugh_wave"
      );

      if (body.user?.onboardingCompleted) {
        router.push("/");
      } else {
        router.push("/onboarding");
      }
      router.refresh();
    } catch {
      const msg =
        "Falha de conexão. Verifique sua internet e tente novamente.";
      triggerHaptic("error");
      setErrorMessage(msg);
      showApolloError(msg);
      setSubmitting(false);
    }
  };

  const apolloState =
    submitting || succeeded || mode === "register" ? "laugh_wave" : "blink";

  const fieldTransition = prefersReducedMotion
    ? { duration: 0 }
    : { duration: 0.24, ease: [0.22, 1, 0.36, 1] as const };

  return (
    <PwaInstallGate inviteCode={urlInviteCode || (inviteSecret.trim() || null)}>
      <AnimatePresence>
        {isSplashVisible && (
          <motion.div
            key="tandem-splash"
            role="button"
            tabIndex={0}
            aria-label="Pular tela de abertura"
            onClick={dismissSplash}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " " || e.key === "Escape") {
                e.preventDefault();
                dismissSplash();
              }
            }}
            initial={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
            exit={{ opacity: 0, scale: 1.03, filter: "blur(10px)" }}
            transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
            className="fixed inset-0 z-50 flex cursor-pointer flex-col items-center justify-center bg-[var(--bg-canvas)] px-6 select-none"
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0"
              style={{ backgroundImage: "var(--halo-ambient)" }}
            />

            <div className="relative z-10 flex flex-col items-center text-center">
              <motion.div
                initial={{ opacity: 0, scale: 0.92, y: 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                transition={{ duration: 0.48, ease: [0.22, 1, 0.36, 1] }}
              >
                <ApolloMascot
                  state="laugh_wave"
                  size={148}
                  priority
                />
              </motion.div>

              <motion.span
                initial={{
                  opacity: 0,
                  y: 10,
                  scale: 0.96,
                  filter: "blur(6px)",
                }}
                animate={{
                  opacity: 1,
                  y: 0,
                  scale: 1,
                  filter: "blur(0px)",
                }}
                transition={{
                  delay: 0.16,
                  type: "spring",
                  stiffness: 260,
                  damping: 24,
                }}
                className="mt-5 text-[36px] font-bold leading-none tracking-[-0.04em] text-[var(--text-primary)]"
              >
                Tandem
              </motion.span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <motion.div
        initial={
          prefersReducedMotion
            ? false
            : { opacity: 0, scale: 0.97, filter: "blur(6px)" }
        }
        animate={
          isSplashVisible && !prefersReducedMotion
            ? { opacity: 0, scale: 0.97, filter: "blur(6px)" }
            : { opacity: 1, scale: 1, filter: "blur(0px)" }
        }
        transition={
          prefersReducedMotion
            ? { duration: 0 }
            : { duration: 0.38, ease: [0.22, 1, 0.36, 1] }
        }
        className="flex flex-1 flex-col justify-between pt-5 pb-8"
      >
        <div className="flex flex-col items-center text-center">
          <ApolloMascot
            state={apolloState}
            size={128}
            priority
            moodGlow="mint"
          />

          <span className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3 py-1 text-xs font-medium text-[var(--text-secondary)]">
            <AppIcon name="lock" size={13} />
            <span>Modo Casal Privado</span>
          </span>

          <h1 className="mt-4 text-[30px] font-bold leading-tight tracking-[-0.04em] text-[var(--text-primary)]">
            {mode === "login" ? "Entrar no Tandem" : "Criar conta do casal"}
          </h1>
          <p className="mt-1.5 max-w-[300px] text-[14px] leading-snug text-[var(--text-secondary)]">
            {mode === "login"
              ? "Dieta, treino de força e sequência diária do casal."
              : "Acesso exclusivo para vocês dois com código de convite."}
          </p>
        </div>

        <div className="mt-6 flex-1">
          <div
            role="tablist"
            aria-label="Alternar entre entrar ou criar conta"
            className="mb-5 grid grid-cols-2 gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === "login"}
              onClick={() => switchMode("login")}
              className={`pressable-touch relative min-h-[44px] cursor-pointer rounded-full px-4 text-[14px] font-semibold transition-colors duration-150 ${
                mode === "login"
                  ? "text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)]"
              }`}
            >
              {mode === "login" && (
                <motion.span
                  layoutId="login-auth-tab"
                  aria-hidden="true"
                  transition={
                    prefersReducedMotion
                      ? { duration: 0 }
                      : { type: "spring", stiffness: 420, damping: 32 }
                  }
                  className="absolute inset-0 rounded-full bg-[var(--surface-2)] shadow-sm"
                />
              )}
              <span className="relative z-10">Entrar</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "register"}
              onClick={() => switchMode("register")}
              className={`pressable-touch relative min-h-[44px] cursor-pointer rounded-full px-4 text-[14px] font-semibold transition-colors duration-150 ${
                mode === "register"
                  ? "text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)]"
              }`}
            >
              {mode === "register" && (
                <motion.span
                  layoutId="login-auth-tab"
                  aria-hidden="true"
                  transition={
                    prefersReducedMotion
                      ? { duration: 0 }
                      : { type: "spring", stiffness: 420, damping: 32 }
                  }
                  className="absolute inset-0 rounded-full bg-[var(--surface-2)] shadow-sm"
                />
              )}
              <span className="relative z-10">Criar conta</span>
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <GroupedSection>
              <AnimatePresence initial={false}>
                {mode === "register" && (
                  <motion.label
                    key="register-name"
                    initial={
                      prefersReducedMotion ? false : { opacity: 0, height: 0 }
                    }
                    animate={{ opacity: 1, height: "auto" }}
                    exit={
                      prefersReducedMotion
                        ? undefined
                        : { opacity: 0, height: 0 }
                    }
                    transition={fieldTransition}
                    className="grouped-input-row flex min-h-[54px] items-center gap-3 overflow-hidden px-4 py-2"
                  >
                    <AppIcon
                      name="user"
                      size={18}
                      className="text-[var(--text-secondary)]"
                    />
                    <div className="flex-1">
                      <span className="block text-[11px] font-medium uppercase tracking-[0.04em] text-[var(--text-muted)]">
                        Nome
                      </span>
                      <input
                        type="text"
                        name="displayName"
                        required
                        maxLength={60}
                        autoComplete="name"
                        placeholder="Como você quer aparecer"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        className="w-full bg-transparent text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus-visible:outline-none"
                      />
                    </div>
                  </motion.label>
                )}
              </AnimatePresence>

              <label className="grouped-input-row flex min-h-[54px] items-center gap-3 px-4 py-2">
                <AppIcon
                  name="send"
                  size={18}
                  className="text-[var(--text-secondary)]"
                />
                <div className="flex-1">
                  <span className="block text-[11px] font-medium uppercase tracking-[0.04em] text-[var(--text-muted)]">
                    E-mail
                  </span>
                  <input
                    type="email"
                    name="email"
                    required
                    maxLength={254}
                    autoComplete="email"
                    inputMode="email"
                    placeholder="voce@exemplo.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full bg-transparent text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus-visible:outline-none"
                  />
                </div>
              </label>

              <div className="grouped-input-row flex min-h-[54px] items-center gap-3 px-4 py-2">
                <AppIcon
                  name="lock"
                  size={18}
                  className="text-[var(--text-secondary)]"
                />
                <label className="flex-1">
                  <span className="block text-[11px] font-medium uppercase tracking-[0.04em] text-[var(--text-muted)]">
                    Senha
                  </span>
                  <input
                    type={showPassword ? "text" : "password"}
                    name="password"
                    required
                    minLength={mode === "register" ? 8 : 1}
                    maxLength={128}
                    autoComplete={
                      mode === "login" ? "current-password" : "new-password"
                    }
                    placeholder={
                      mode === "register"
                        ? "Mínimo de 8 caracteres"
                        : "Sua senha"
                    }
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full bg-transparent text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus-visible:outline-none"
                  />
                </label>
                <button
                  type="button"
                  aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
                  onClick={() => {
                    triggerHaptic("light");
                    setShowPassword((prev) => !prev);
                  }}
                  className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-3)]"
                >
                  <AppIcon name={showPassword ? "eyeOff" : "eye"} size={18} />
                </button>
              </div>

              <AnimatePresence initial={false}>
                {mode === "register" && (
                  <motion.label
                    key="register-secret"
                    initial={
                      prefersReducedMotion ? false : { opacity: 0, height: 0 }
                    }
                    animate={{ opacity: 1, height: "auto" }}
                    exit={
                      prefersReducedMotion
                        ? undefined
                        : { opacity: 0, height: 0 }
                    }
                    transition={fieldTransition}
                    className="grouped-input-row flex min-h-[54px] items-center gap-3 overflow-hidden px-4 py-2"
                  >
                    <AppIcon
                      name="bolt"
                      size={18}
                      className="text-[var(--accent-mint-text)]"
                    />
                    <div className="flex-1">
                      <span className="block text-[11px] font-medium uppercase tracking-[0.04em] text-[var(--text-muted)]">
                        Código de convite ou chave do casal
                      </span>
                      <input
                        type="text"
                        name="inviteSecret"
                        required
                        maxLength={256}
                        autoComplete="off"
                        autoCapitalize="characters"
                        spellCheck={false}
                        placeholder="Cole o código do seu par (ou chave secreta)"
                        value={inviteSecret}
                        onChange={(e) => setInviteSecret(e.target.value)}
                        className="w-full bg-transparent text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus-visible:outline-none"
                      />
                    </div>
                  </motion.label>
                )}
              </AnimatePresence>
            </GroupedSection>

            <AnimatePresence initial={false}>
              {mode === "register" && (
                <motion.div
                  key="register-timezone"
                  initial={
                    prefersReducedMotion ? false : { opacity: 0, height: 0 }
                  }
                  animate={{ opacity: 1, height: "auto" }}
                  exit={
                    prefersReducedMotion
                      ? undefined
                      : { opacity: 0, height: 0 }
                  }
                  transition={fieldTransition}
                  className="flex items-center justify-between overflow-hidden px-2 text-xs text-[var(--text-secondary)]"
                >
                  <span>Fuso horário detectado</span>
                  <span className="font-lcd rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-2.5 py-1 text-[11px]">
                    {timezone}
                  </span>
                </motion.div>
              )}
            </AnimatePresence>

            <AnimatePresence>
              {errorMessage && (
                <motion.div
                  key={errorMessage}
                  role="alert"
                  initial={
                    prefersReducedMotion ? false : { opacity: 0, y: -4 }
                  }
                  animate={{ opacity: 1, y: 0 }}
                  exit={prefersReducedMotion ? undefined : { opacity: 0, y: -4 }}
                  transition={fieldTransition}
                  className="t-shake rounded-2xl border border-[var(--status-danger-border)] bg-[var(--status-danger-soft)] px-4 py-3 text-[13px] font-medium text-[var(--status-danger)]"
                >
                  {errorMessage}
                </motion.div>
              )}
            </AnimatePresence>

            <button
              type="submit"
              disabled={submitting}
              className="opal-bottom-lit-pill pressable-touch flex h-[56px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-6 text-[16px] font-semibold transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span>
                {submitting
                  ? mode === "login"
                    ? "Entrando..."
                    : "Criando conta..."
                  : mode === "login"
                    ? "Entrar"
                    : "Criar conta privada"}
              </span>
              {!submitting && <AppIcon name="chevronRight" size={18} />}
            </button>
          </form>
        </div>

        <p className="mt-6 text-center text-xs text-[var(--text-muted)]">
          Sessão protegida com cookies criptografados. Apenas 2 contas permitidas.
        </p>
      </motion.div>
    </PwaInstallGate>
  );
}
