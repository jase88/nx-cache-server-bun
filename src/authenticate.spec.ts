import { describe, expect, it } from 'bun:test';
import { authenticate } from './authenticate';
import { AuthThrottle } from './auth-throttle';

describe('authenticate', () => {
  const attempt = (throttle: AuthThrottle, client: string, token: string) =>
    authenticate({
      throttle,
      client,
      resolve: () => (token === 'good' ? 'full' : null),
      isAuthenticated: (permission) => permission !== null,
    });

  const exhaust = (throttle: AuthThrottle, client: string) => {
    for (let i = 0; i < 3; i++) attempt(throttle, client, 'bad');
  };

  const makeThrottle = () => new AuthThrottle({ maxFailures: 3, windowMs: 60_000 });

  it('passes the resolved credentials through when authentication succeeds', () => {
    const throttle = makeThrottle();

    expect(attempt(throttle, '1.2.3.4', 'good')).toEqual({ blocked: false, result: 'full' });
  });

  it('reports a failure without blocking below the threshold', () => {
    const throttle = makeThrottle();

    expect(attempt(throttle, '1.2.3.4', 'bad')).toEqual({ blocked: false, result: null });
  });

  it('blocks further unauthenticated attempts once the threshold is reached', () => {
    const throttle = makeThrottle();
    exhaust(throttle, '1.2.3.4');

    expect(attempt(throttle, '1.2.3.4', 'bad')).toEqual({ blocked: true, result: null });
  });

  it('still admits a valid token from a blocked address', () => {
    const throttle = makeThrottle();
    exhaust(throttle, '1.2.3.4');

    // A shared egress IP must not let one guesser lock out legitimate clients.
    expect(attempt(throttle, '1.2.3.4', 'good')).toEqual({ blocked: false, result: 'full' });
  });

  it('clears the block for an address after a successful authentication', () => {
    const throttle = makeThrottle();
    exhaust(throttle, '1.2.3.4');

    attempt(throttle, '1.2.3.4', 'good');

    expect(attempt(throttle, '1.2.3.4', 'bad')).toEqual({ blocked: false, result: null });
  });

  it('does not block a different address', () => {
    const throttle = makeThrottle();
    exhaust(throttle, '1.2.3.4');

    expect(attempt(throttle, '5.6.7.8', 'bad')).toEqual({ blocked: false, result: null });
  });

  it('does not count an authenticated request that lacks permission', () => {
    const throttle = makeThrottle();

    for (let i = 0; i < 10; i++) {
      authenticate({
        throttle,
        client: '1.2.3.4',
        resolve: () => 'readonly' as const,
        isAuthenticated: (permission) => permission !== null,
      });
    }

    expect(attempt(throttle, '1.2.3.4', 'bad')).toEqual({ blocked: false, result: null });
  });
});
