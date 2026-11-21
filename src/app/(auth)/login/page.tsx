"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { ApolloMascot } from "@/components/apollo/ApolloMascot";
import { AppIcon } from "@/components/ui/AppIcon";
import { GroupedSection } from "@/components/ui/GroupedSection";
import { triggerHaptic } from "@/lib/haptics";

type AuthMode = "login" | "register";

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
    return "Chave secreta do casal inválida.";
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
  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [inviteSecret, setInviteSecret] = useState("");
  const [timezone, setTimezone] = useState("America/Sao_Paulo");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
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
      triggerHaptic("error");
      setErrorMessage("A senha precisa ter pelo menos 8 caracteres.");
      return;
    }

    setSubmitting(true);
    triggerHaptic("light");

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
        triggerHaptic("error");
        setErrorMessage(mapAuthError(body.error, mode));
        setSubmitting(false);
        return;
      }

      triggerHaptic("confirm");
      if (body.user?.onboardingCompleted) {
        router.push("/");
      } else {
        router.push("/onboarding");
      }
      router.refresh();
    } catch {
      triggerHaptic("error");
      setErrorMessage("Falha de conexão. Verifique sua internet e tente novamente.");
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-1 flex-col justify-between py-4">
      <div className="flex flex-col items-center text-center">
        <ApolloMascot
          state={mode === "register" ? "laugh_wave" : "waving"}
          size={128}
          priority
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
            ? "Dieta, treino de força e duelo 1v1 de consistência."
            : "Acesso exclusivo para vocês dois com chave secreta."}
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
            className={`pressable-touch min-h-[44px] cursor-pointer rounded-full px-4 text-[14px] font-semibold transition-colors duration-150 ${
              mode === "login"
                ? "bg-[var(--surface-2)] text-[var(--text-primary)] shadow-sm"
                : "text-[var(--text-secondary)]"
            }`}
          >
            Entrar
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "register"}
            onClick={() => switchMode("register")}
            className={`pressable-touch min-h-[44px] cursor-pointer rounded-full px-4 text-[14px] font-semibold transition-colors duration-150 ${
              mode === "register"
                ? "bg-[var(--surface-2)] text-[var(--text-primary)] shadow-sm"
                : "text-[var(--text-secondary)]"
            }`}
          >
            Criar conta
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <GroupedSection>
            {mode === "register" && (
              <label className="flex min-h-[54px] items-center gap-3 px-4 py-2">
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
                    className="w-full bg-transparent text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                  />
                </div>
              </label>
            )}

            <label className="flex min-h-[54px] items-center gap-3 px-4 py-2">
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
                  className="w-full bg-transparent text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                />
              </div>
            </label>

            <div className="flex min-h-[54px] items-center gap-3 px-4 py-2">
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
                    mode === "register" ? "Mínimo de 8 caracteres" : "Sua senha"
                  }
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full bg-transparent text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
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

            {mode === "register" && (
              <label className="flex min-h-[54px] items-center gap-3 px-4 py-2">
                <AppIcon
                  name="bolt"
                  size={18}
                  className="text-[var(--accent-mint-text)]"
                />
                <div className="flex-1">
                  <span className="block text-[11px] font-medium uppercase tracking-[0.04em] text-[var(--text-muted)]">
                    Chave secreta do casal
                  </span>
                  <input
                    type="password"
                    name="inviteSecret"
                    required
                    maxLength={256}
                    autoComplete="off"
                    placeholder="Segredo compartilhado de acesso"
                    value={inviteSecret}
                    onChange={(e) => setInviteSecret(e.target.value)}
                    className="w-full bg-transparent text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                  />
                </div>
              </label>
            )}
          </GroupedSection>

          {mode === "register" && (
            <div className="flex items-center justify-between px-2 text-xs text-[var(--text-secondary)]">
              <span>Fuso horário detectado</span>
              <span className="font-lcd rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-2.5 py-1 text-[11px]">
                {timezone}
              </span>
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="rounded-2xl border border-[var(--status-danger-border)] bg-[var(--status-danger-soft)] px-4 py-3 text-[13px] font-medium text-[var(--status-danger)]"
            >
              {errorMessage}
            </div>
          )}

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
    </div>
  );
}
