import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';

describe('loadConfig', () => {
  it('falls back to the defaults when nothing is set', () => {
    expect(loadConfig({})).toEqual({
      databaseUrl: 'postgres://postgres:postgres@localhost:5433/advance_tracker',
      port: 3000,
      behindAfterDays: 10,
    });
  });

  it('reads every setting from the environment', () => {
    const env = { DATABASE_URL: 'postgres://db/other', PORT: '8080', BEHIND_AFTER_DAYS: '3' };
    expect(loadConfig(env)).toEqual({
      databaseUrl: 'postgres://db/other',
      port: 8080,
      behindAfterDays: 3,
    });
  });

  it('accepts 0 days, so any day without a payment is behind', () => {
    expect(loadConfig({ BEHIND_AFTER_DAYS: '0' }).behindAfterDays).toBe(0);
  });

  it.each(['abc', '-1', '2.5', '', ' 3', '1e2'])(
    'refuses to start when BEHIND_AFTER_DAYS is %j',
    (value) => {
      expect(() => loadConfig({ BEHIND_AFTER_DAYS: value })).toThrow(/BEHIND_AFTER_DAYS/);
    },
  );

  it.each(['abc', '', '0', '70000'])('refuses to start when PORT is %j', (value) => {
    expect(() => loadConfig({ PORT: value })).toThrow(/PORT/);
  });
});
