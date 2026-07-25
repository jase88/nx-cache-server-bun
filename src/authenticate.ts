import { AuthThrottle } from './auth-throttle';

export interface AuthResult<T> {
  blocked: boolean;
  result: T | null;
}

// Resolves credentials, then throttles per client address. Two deliberate choices:
//
// - Only *unauthenticated* requests can be blocked. A client presenting a valid token is
//   never locked out because it shares an egress IP (NAT, CI runner pool) with a guesser.
// - Only failures to authenticate are counted. A recognised token that merely lacks the
//   required permission is not a guess, so a readonly token attempting PUT never throttles
//   its own reads.
//
// This is an anti-brute-force control, not a DoS shield: credentials are still resolved for
// blocked requests, which costs one hash plus one indexed lookup.
export function authenticate<T>({
  throttle,
  client,
  resolve,
  isAuthenticated,
}: {
  throttle: AuthThrottle;
  client: string;
  resolve: () => T;
  isAuthenticated: (result: T) => boolean;
}): AuthResult<T> {
  const result = resolve();

  if (isAuthenticated(result)) {
    throttle.recordSuccess(client);
    return { blocked: false, result };
  }

  if (throttle.isBlocked(client)) {
    return { blocked: true, result: null };
  }

  throttle.recordFailure(client);
  return { blocked: false, result };
}
