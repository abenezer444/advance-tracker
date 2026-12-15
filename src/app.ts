import express, { type NextFunction, type Request, type Response } from 'express';
import createHttpError from 'http-errors';
import type { Pool } from 'pg';
import { z } from 'zod';
import * as rules from './rules.ts';
import * as store from './store.ts';

const INT4_MAX = 2_147_483_647;

function decimal(wholeDigits: number, decimals: number) {
  const shape = new RegExp(`^\\d{1,${wholeDigits}}(\\.\\d{1,${decimals}})?$`);
  const error = `must have at most ${wholeDigits} digits and ${decimals} decimals`;
  return z
    .union([z.string(), z.number()])
    .transform(String)
    .pipe(z.string().regex(shape, { error, abort: true }));
}

function isRealDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || text < '0001-01-01') return false;
  const time = Date.parse(text);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(text);
}

const money = decimal(10, 2).refine((text) => rules.toCents(text) > 0n, 'must be greater than 0');
const factorRate = decimal(2, 4).refine(
  (text) => rules.toFactorUnits(text) > rules.toFactorUnits('1'),
  'must be greater than 1',
);
const date = z.string().refine(isRealDate, 'must be a real date as YYYY-MM-DD');

const newBusiness = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .refine((name) => !name.includes('\0'), 'must not contain a NUL character'),
});

const newAdvance = z.object({
  fundedAmount: money,
  factorRate,
  fundingDate: date,
  frequency: z.enum(rules.frequencies),
});

const newPayment = z.object({ amount: money, date });

function parseId(text: string, what: string): number {
  if (!/^\d{1,10}$/.test(text) || Number(text) > INT4_MAX) {
    throw createHttpError(404, `${what} not found`);
  }
  return Number(text);
}

function paymentView(payment: store.Payment) {
  return {
    id: payment.id,
    advanceId: payment.advanceId,
    amount: rules.fromCents(payment.amountCents),
    date: payment.date,
    returned: payment.returned,
  };
}

export function createApp(options: { pool: Pool; behindAfterDays: number; now: () => Date }) {
  const { pool, behindAfterDays, now } = options;
  const today = () => rules.easternDate(now());

  function advanceView(advance: store.Advance) {
    const payback = rules.paybackCents(advance.fundedCents, advance.factorRate);
    const balance = payback - advance.paidCents;
    const daysSinceLastPayment = rules.daysBetween(
      advance.lastPaymentDate ?? advance.fundingDate,
      today(),
    );
    return {
      id: advance.id,
      businessId: advance.businessId,
      businessName: advance.businessName,
      fundedAmount: rules.fromCents(advance.fundedCents),
      factorRate: advance.factorRate,
      fundingDate: advance.fundingDate,
      frequency: advance.frequency,
      payback: rules.fromCents(payback),
      totalPaid: rules.fromCents(advance.paidCents),
      balance: rules.fromCents(balance),
      lastPaymentDate: advance.lastPaymentDate,
      daysSinceLastPayment,
      status: rules.status({ balanceCents: balance, daysSinceLastPayment, behindAfterDays }),
    };
  }

  async function getAdvance(advanceId: number) {
    const advance = await store.findAdvance(pool, advanceId);
    if (!advance) throw createHttpError(404, 'advance not found');
    return advance;
  }

  function rejectFuture(day: string, what: string) {
    if (day > today()) throw createHttpError(400, `${what} is in the future`);
  }

  const app = express();
  app.use(express.json());

  app.post('/businesses', async (req, res) => {
    const { name } = newBusiness.parse(req.body);
    res.status(201).json(await store.addBusiness(pool, name));
  });

  app.post('/businesses/:id/advances', async (req, res) => {
    const businessId = parseId(req.params.id, 'business');
    if (!(await store.businessExists(pool, businessId))) {
      throw createHttpError(404, 'business not found');
    }
    const body = newAdvance.parse(req.body);
    rejectFuture(body.fundingDate, 'fundingDate');
    const advanceId = await store.addAdvance(pool, {
      businessId,
      fundedCents: rules.toCents(body.fundedAmount),
      factorRate: body.factorRate,
      fundingDate: body.fundingDate,
      frequency: body.frequency,
    });
    res.status(201).json(advanceView(await getAdvance(advanceId)));
  });

  app.post('/advances/:id/payments', async (req, res) => {
    const advance = await getAdvance(parseId(req.params.id, 'advance'));
    const body = newPayment.parse(req.body);
    rejectFuture(body.date, 'date');
    if (body.date < advance.fundingDate) {
      throw createHttpError(400, 'date is before the funding date');
    }
    const payment = await store.addPayment(pool, {
      advanceId: advance.id,
      amountCents: rules.toCents(body.amount),
      date: body.date,
    });
    res.status(201).json(paymentView(payment));
  });

  app.post('/payments/:id/return', async (req, res) => {
    const payment = await store.markReturned(pool, parseId(req.params.id, 'payment'));
    if (!payment) throw createHttpError(404, 'payment not found');
    res.json(paymentView(payment));
  });

  app.get('/advances', async (_req, res) => {
    res.json((await store.listAdvances(pool)).map(advanceView));
  });

  app.use((_req, _res, next) => next(createHttpError(404, 'not found')));

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof z.ZodError) {
      const message = error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
      res.status(400).json({ error: message.join('; ') });
    } else if (createHttpError.isHttpError(error) && error.status < 500) {
      res.status(error.status).json({ error: error.message });
    } else {
      console.error(error);
      res.status(500).json({ error: 'internal error' });
    }
  });

  return app;
}
