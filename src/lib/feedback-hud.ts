export type ApolloHudSuccessState = "laugh_wave" | "flex" | "fire";

export type ApolloHudState =
  | {
      id: number;
      kind: "thinking";
      message: string;
    }
  | {
      id: number;
      kind: "success";
      message: string;
      apolloState: ApolloHudSuccessState;
    }
  | {
      id: number;
      kind: "error";
      message: string;
    };

type Listener = () => void;

const SUCCESS_DISMISS_MS = 2600;
const ERROR_DISMISS_MS = 4200;

let currentHud: ApolloHudState | null = null;
let nextHudId = 1;
let dismissTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<Listener>();

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function clearDismissTimer() {
  if (dismissTimer !== null) {
    clearTimeout(dismissTimer);
    dismissTimer = null;
  }
}

function scheduleAutoDismiss(id: number, delayMs: number) {
  clearDismissTimer();
  dismissTimer = setTimeout(() => {
    if (currentHud?.id === id) {
      currentHud = null;
      dismissTimer = null;
      emit();
    }
  }, delayMs);
}

/** Shows the Dynamic Island HUD in a loading/parsing state with shimmering copy. */
export function showApolloThinking(message: string) {
  clearDismissTimer();
  currentHud = {
    id: nextHudId++,
    kind: "thinking",
    message,
  };
  emit();
}

/** Shows a celebratory success state and auto-dismisses after ~2.6s. */
export function showApolloSuccess(
  message: string,
  state: ApolloHudSuccessState = "laugh_wave"
) {
  const id = nextHudId++;
  currentHud = {
    id,
    kind: "success",
    message,
    apolloState: state,
  };
  emit();
  scheduleAutoDismiss(id, SUCCESS_DISMISS_MS);
}

/** Shows an error state with subtle shake and auto-dismisses after ~4.2s. */
export function showApolloError(message: string) {
  const id = nextHudId++;
  currentHud = {
    id,
    kind: "error",
    message,
  };
  emit();
  scheduleAutoDismiss(id, ERROR_DISMISS_MS);
}

/** Immediately dismisses any active Apollo HUD banner. */
export function dismissApolloHud() {
  clearDismissTimer();
  if (currentHud === null) return;
  currentHud = null;
  emit();
}

export function subscribeApolloHud(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getApolloHudSnapshot(): ApolloHudState | null {
  return currentHud;
}
