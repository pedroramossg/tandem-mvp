import type { AuthContext } from "./auth-guard";

/**
 * Identity attached in-process by an internal route after it verified a service key.
 * Keyed by the request object itself, so nothing in an HTTP payload can forge it.
 */
const serviceAuthByRequest = new WeakMap<Request, AuthContext>();

export function bindServiceAuth(req: Request, auth: AuthContext): void {
  serviceAuthByRequest.set(req, auth);
}

export function getServiceAuth(req: Request): AuthContext | null {
  return serviceAuthByRequest.get(req) ?? null;
}
