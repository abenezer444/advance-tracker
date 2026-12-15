import { readFileSync } from 'node:fs';
import { types, type Pool } from 'pg';
import type { Frequency } from './rules.ts';

// pg returns BIGINT as a string and parses DATE into a local-time Date that can shift the day.
types.setTypeParser(types.builtins.INT8, BigInt);
types.setTypeParser(types.builtins.DATE, (value) => value);

export type Advance = {
  id: number;
  businessId: number;
  businessName: string;
  fundedCents: bigint;
  factorRate: string;
  fundingDate: string;
  frequency: Frequency;
  paidCents: bigint;
  lastPaymentDate: string | null;
};

export type Payment = {
  id: number;
  advanceId: number;
  amountCents: bigint;
  date: string;
  returned: boolean;
};

const paymentColumns = `id, advance_id AS "advanceId", amount_cents AS "amountCents",
  paid_on AS date, returned`;

// A returned payment counts as never paid. This join condition is the only place that rule lives.
const advancesSql = `
  SELECT a.id, a.business_id AS "businessId", b.name AS "businessName",
         a.funded_cents AS "fundedCents", a.factor_rate AS "factorRate",
         a.funded_on AS "fundingDate", a.frequency,
         COALESCE(SUM(p.amount_cents), 0)::bigint AS "paidCents",
         MAX(p.paid_on) AS "lastPaymentDate"
  FROM advances a
  JOIN businesses b ON b.id = a.business_id
  LEFT JOIN payments p ON p.advance_id = a.id AND NOT p.returned
  WHERE $1::int IS NULL OR a.id = $1
  GROUP BY a.id, b.id
  ORDER BY a.id`;

function first<T>(rows: T[]): T {
  const row = rows[0];
  if (row === undefined) throw new Error('the query returned no rows');
  return row;
}

export async function applySchema(pool: Pool): Promise<void> {
  await pool.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
}

export async function addBusiness(pool: Pool, name: string) {
  const result = await pool.query<{ id: number; name: string }>(
    'INSERT INTO businesses (name) VALUES ($1) RETURNING id, name',
    [name],
  );
  return first(result.rows);
}

export async function businessExists(pool: Pool, businessId: number): Promise<boolean> {
  const result = await pool.query('SELECT 1 FROM businesses WHERE id = $1', [businessId]);
  return result.rowCount === 1;
}

export async function addAdvance(
  pool: Pool,
  advance: {
    businessId: number;
    fundedCents: bigint;
    factorRate: string;
    fundingDate: string;
    frequency: Frequency;
  },
): Promise<number> {
  const result = await pool.query<{ id: number }>(
    `INSERT INTO advances (business_id, funded_cents, factor_rate, funded_on, frequency)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [
      advance.businessId,
      advance.fundedCents,
      advance.factorRate,
      advance.fundingDate,
      advance.frequency,
    ],
  );
  return first(result.rows).id;
}

export async function findAdvance(pool: Pool, advanceId: number): Promise<Advance | undefined> {
  const result = await pool.query<Advance>(advancesSql, [advanceId]);
  return result.rows[0];
}

export async function listAdvances(pool: Pool): Promise<Advance[]> {
  const result = await pool.query<Advance>(advancesSql, [null]);
  return result.rows;
}

export async function addPayment(
  pool: Pool,
  payment: { advanceId: number; amountCents: bigint; date: string },
): Promise<Payment> {
  const result = await pool.query<Payment>(
    `INSERT INTO payments (advance_id, amount_cents, paid_on) VALUES ($1, $2, $3)
     RETURNING ${paymentColumns}`,
    [payment.advanceId, payment.amountCents, payment.date],
  );
  return first(result.rows);
}

export async function markReturned(pool: Pool, paymentId: number): Promise<Payment | undefined> {
  const result = await pool.query<Payment>(
    `UPDATE payments SET returned = true WHERE id = $1 RETURNING ${paymentColumns}`,
    [paymentId],
  );
  return result.rows[0];
}
