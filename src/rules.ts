export const frequencies = ['daily', 'weekly'] as const;
export type Frequency = (typeof frequencies)[number];
export type Status = 'paid_off' | 'behind' | 'paying';

const MS_PER_DAY = 86_400_000;

function toUnits(text: string, scale: number): bigint {
  const [whole = '', fraction = ''] = text.split('.');
  return BigInt(whole + fraction.padEnd(scale, '0'));
}

export const toCents = (text: string) => toUnits(text, 2);
export const toFactorUnits = (text: string) => toUnits(text, 4);

export function fromCents(cents: bigint): string {
  const sign = cents < 0n ? '-' : '';
  const digits = (cents < 0n ? -cents : cents).toString().padStart(3, '0');
  return `${sign}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

export function paybackCents(fundedCents: bigint, factorRate: string): bigint {
  return (fundedCents * toFactorUnits(factorRate) + 5_000n) / 10_000n;
}

export function easternDate(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function daysBetween(from: string, to: string): number {
  return (Date.parse(to) - Date.parse(from)) / MS_PER_DAY;
}

export function status(args: {
  balanceCents: bigint;
  daysSinceLastPayment: number;
  behindAfterDays: number;
}): Status {
  if (args.balanceCents <= 0n) return 'paid_off';
  if (args.daysSinceLastPayment > args.behindAfterDays) return 'behind';
  return 'paying';
}
