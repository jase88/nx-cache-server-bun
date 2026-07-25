import { describe, expect, it } from 'bun:test';
import { AuthThrottle } from './auth-throttle';

describe('AuthThrottle', () => {
  const makeThrottle = (maxFailures = 3, windowMs = 1000) => {
    let clock = 1_000_000;
    const throttle = new AuthThrottle({ maxFailures, windowMs, now: () => clock });
    return { throttle, advance: (ms: number) => (clock += ms) };
  };

  it('does not block a client below the failure threshold', () => {
    const { throttle } = makeThrottle();

    throttle.recordFailure('1.2.3.4');
    throttle.recordFailure('1.2.3.4');

    expect(throttle.isBlocked('1.2.3.4')).toBe(false);
  });

  it('blocks a client once the threshold is reached', () => {
    const { throttle } = makeThrottle();

    for (let i = 0; i < 3; i++) throttle.recordFailure('1.2.3.4');

    expect(throttle.isBlocked('1.2.3.4')).toBe(true);
  });

  it('throttles each client independently', () => {
    const { throttle } = makeThrottle();

    for (let i = 0; i < 3; i++) throttle.recordFailure('1.2.3.4');

    expect(throttle.isBlocked('1.2.3.4')).toBe(true);
    expect(throttle.isBlocked('5.6.7.8')).toBe(false);
  });

  it('releases a client once failures age out of the window', () => {
    const { throttle, advance } = makeThrottle();

    for (let i = 0; i < 3; i++) throttle.recordFailure('1.2.3.4');
    expect(throttle.isBlocked('1.2.3.4')).toBe(true);

    advance(1001);

    expect(throttle.isBlocked('1.2.3.4')).toBe(false);
  });

  it('keeps blocking while failures stay inside the window', () => {
    const { throttle, advance } = makeThrottle();

    for (let i = 0; i < 3; i++) {
      throttle.recordFailure('1.2.3.4');
      advance(100);
    }

    expect(throttle.isBlocked('1.2.3.4')).toBe(true);
  });

  it('clears recorded failures on a successful authentication', () => {
    const { throttle } = makeThrottle();

    throttle.recordFailure('1.2.3.4');
    throttle.recordFailure('1.2.3.4');
    throttle.recordSuccess('1.2.3.4');
    throttle.recordFailure('1.2.3.4');

    expect(throttle.isBlocked('1.2.3.4')).toBe(false);
  });

  it('reports the window as a Retry-After value in seconds', () => {
    const { throttle } = makeThrottle(3, 60_000);

    expect(throttle.retryAfterSeconds).toBe(60);
  });
});
