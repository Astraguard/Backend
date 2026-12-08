import { describe, expect, it } from 'vitest';
import { isTrustProxyHopCount, parseTrustProxy } from '../src/shared/config.js';

describe('parseTrustProxy', () => {
  it('trusts no proxy when unset', () => {
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy('  ')).toBe(false);
  });

  it('passes IP/CIDR lists and aliases through to Fastify', () => {
    expect(parseTrustProxy('10.0.0.0/8')).toBe('10.0.0.0/8');
    expect(parseTrustProxy('10.0.0.0/8,172.16.0.0/12')).toBe('10.0.0.0/8,172.16.0.0/12');
    expect(parseTrustProxy('loopback')).toBe('loopback');
  });

  it('treats a bare hop count as no proxy trust, matching Fastify >= 5.12', () => {
    expect(parseTrustProxy('1')).toBe(false);
    expect(parseTrustProxy('2')).toBe(false);
    expect(isTrustProxyHopCount('1')).toBe(true);
    expect(isTrustProxyHopCount('10.0.0.0/8')).toBe(false);
  });
});
