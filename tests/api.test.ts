import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { applySchema } from '../src/store.ts';

type View = Record<string, string | number | null>;

const databaseUrl = loadConfig(process.env).databaseUrl;
const testSchema = 'advance_tracker_test';
const testPoolOptions = { connectionString: databaseUrl, options: `-c search_path=${testSchema}` };

const bakery = {
  fundedAmount: '10000.00',
  factorRate: '1.35',
  fundingDate: '2026-03-02',
  frequency: 'daily',
};

let pool: Pool;
let now: Date;
let api: ReturnType<typeof createApp>;

function at(when: string) {
  now = new Date(when.length === 10 ? `${when}T12:00:00Z` : `${when}Z`);
}

function newApp(behindAfterDays = 10) {
  return createApp({ pool, behindAfterDays, now: () => now });
}

async function fundBakery(overrides: Record<string, unknown> = {}): Promise<number> {
  const business = await request(api).post('/businesses').send({ name: 'Bakery' }).expect(201);
  const advance = await request(api)
    .post(`/businesses/${business.body.id}/advances`)
    .send({ ...bakery, ...overrides })
    .expect(201);
  return advance.body.id;
}

async function pay(advanceId: number, amount: string | number, date: string): Promise<number> {
  const payment = await request(api)
    .post(`/advances/${advanceId}/payments`)
    .send({ amount, date })
    .expect(201);
  return payment.body.id;
}

async function giveBack(paymentId: number) {
  const payment = await request(api).post(`/payments/${paymentId}/return`).expect(200);
  return payment.body;
}

async function show(advanceId: number): Promise<View> {
  const list = await request(api).get('/advances').expect(200);
  return list.body.find((advance: View) => advance.id === advanceId);
}

async function expectTotals(advanceId: number, totalPaid: string, balance: string) {
  const view = await show(advanceId);
  expect([view.totalPaid, view.balance]).toEqual([totalPaid, balance]);
}

async function paidBakery() {
  const advanceId = await fundBakery();
  at('2026-03-05');
  const march3 = await pay(advanceId, '135.00', '2026-03-03');
  const march4 = await pay(advanceId, '135.00', '2026-03-04');
  const march5 = await pay(advanceId, '135.00', '2026-03-05');
  return { advanceId, march3, march4, march5 };
}

function expectError(response: request.Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.body).toEqual({ error: expect.any(String) });
}

beforeAll(async () => {
  const admin = new Pool({ connectionString: databaseUrl });
  await admin.query(`DROP SCHEMA IF EXISTS ${testSchema} CASCADE`);
  await admin.query(`CREATE SCHEMA ${testSchema}`);
  await admin.end();
  pool = new Pool(testPoolOptions);
  await applySchema(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await pool.query('TRUNCATE payments, advances, businesses RESTART IDENTITY');
  at('2026-03-02');
  api = newApp();
});

describe('the bakery example', () => {
  it('tracks paid and balance through three payments and a return', async () => {
    const advanceId = await fundBakery();
    expect(await show(advanceId)).toEqual({
      id: advanceId,
      businessId: 1,
      businessName: 'Bakery',
      fundedAmount: '10000.00',
      factorRate: '1.35',
      fundingDate: '2026-03-02',
      frequency: 'daily',
      payback: '13500.00',
      totalPaid: '0.00',
      balance: '13500.00',
      lastPaymentDate: null,
      daysSinceLastPayment: 0,
      status: 'paying',
    });

    at('2026-03-03');
    await pay(advanceId, '135.00', '2026-03-03');
    await expectTotals(advanceId, '135.00', '13365.00');

    at('2026-03-04');
    const march4 = await pay(advanceId, '135.00', '2026-03-04');
    await expectTotals(advanceId, '270.00', '13230.00');

    at('2026-03-05');
    await pay(advanceId, '135.00', '2026-03-05');
    await expectTotals(advanceId, '405.00', '13095.00');

    at('2026-03-09');
    expect(await giveBack(march4)).toEqual({
      id: march4,
      advanceId,
      amount: '135.00',
      date: '2026-03-04',
      returned: true,
    });
    await expectTotals(advanceId, '270.00', '13230.00');
    const view = await show(advanceId);
    expect([view.lastPaymentDate, view.daysSinceLastPayment]).toEqual(['2026-03-05', 4]);
    expect(view.status).toBe('paying');
  });

  it.each([
    ['2026-03-15', 10, 'paying'],
    ['2026-03-16', 11, 'behind'],
  ])('on %s it is %i days since the last payment and %s', async (day, days, status) => {
    const { advanceId } = await paidBakery();
    at(day);
    const view = await show(advanceId);
    expect([view.daysSinceLastPayment, view.status]).toEqual([days, status]);
  });
});

describe('creating things', () => {
  it('returns the new advance in the same shape the list uses', async () => {
    const business = await request(api).post('/businesses').send({ name: 'Bakery' });
    const created = await request(api)
      .post(`/businesses/${business.body.id}/advances`)
      .send(bakery);
    expect(created.status).toBe(201);
    expect(created.body).toEqual((await request(api).get('/advances')).body[0]);
  });

  it('trims the business name', async () => {
    const response = await request(api).post('/businesses').send({ name: '  Corner Bakery ' });
    expect(response.status).toBe(201);
    expect(response.body).toEqual({ id: 1, name: 'Corner Bakery' });
  });

  it.each([
    ['strings', '10000.00', '1.35'],
    ['numbers', 10000, 1.35],
  ])('accepts amount and rate as %s', async (_kind, fundedAmount, factorRate) => {
    const advanceId = await fundBakery({ fundedAmount, factorRate });
    const view = await show(advanceId);
    expect([view.fundedAmount, view.factorRate, view.payback]).toEqual([
      '10000.00',
      '1.35',
      '13500.00',
    ]);
  });

  it('accepts a weekly advance', async () => {
    const advanceId = await fundBakery({ frequency: 'weekly' });
    expect((await show(advanceId)).frequency).toBe('weekly');
  });

  it('accepts a funding date in year 1', async () => {
    const advanceId = await fundBakery({ fundingDate: '0001-01-01' });
    const view = await show(advanceId);
    expect([view.daysSinceLastPayment, view.status]).toEqual([739676, 'behind']);
  });
});

describe('days since the last payment', () => {
  it.each([
    ['2026-03-03', 1, 'paying'],
    ['2026-03-12', 10, 'paying'],
    ['2026-03-13', 11, 'behind'],
  ])('with no payments, on %s it counts %i days from funding: %s', async (day, days, status) => {
    const advanceId = await fundBakery();
    at(day);
    const view = await show(advanceId);
    expect(view.lastPaymentDate).toBeNull();
    expect([view.daysSinceLastPayment, view.status]).toEqual([days, status]);
  });

  it('falls back to the previous payment when the latest one is returned', async () => {
    const { advanceId, march5 } = await paidBakery();
    at('2026-03-09');
    await giveBack(march5);
    const view = await show(advanceId);
    expect([view.lastPaymentDate, view.daysSinceLastPayment]).toEqual(['2026-03-04', 5]);
  });

  it('counts from funding when every payment is returned', async () => {
    const { advanceId, march3, march4, march5 } = await paidBakery();
    at('2026-03-09');
    for (const paymentId of [march3, march4, march5]) await giveBack(paymentId);
    const view = await show(advanceId);
    expect(view.totalPaid).toBe('0.00');
    expect(view.lastPaymentDate).toBeNull();
    expect([view.daysSinceLastPayment, view.status]).toEqual([7, 'paying']);
  });
});

describe('paid off', () => {
  it('is paid off at exactly the payback and stays paid off months later', async () => {
    const advanceId = await fundBakery();
    at('2026-03-03');
    await pay(advanceId, '13500.00', '2026-03-03');
    const view = await show(advanceId);
    expect([view.balance, view.status]).toEqual(['0.00', 'paid_off']);

    at('2026-12-15');
    expect((await show(advanceId)).status).toBe('paid_off');
  });

  it('reopens when the payment that paid it off is returned', async () => {
    const advanceId = await fundBakery();
    at('2026-03-03');
    const paymentId = await pay(advanceId, '13500.00', '2026-03-03');
    await giveBack(paymentId);
    const view = await show(advanceId);
    expect([view.balance, view.status]).toEqual(['13500.00', 'paying']);
  });

  it('accepts overpayment and shows a negative balance', async () => {
    const advanceId = await fundBakery();
    at('2026-03-03');
    await pay(advanceId, '14000.00', '2026-03-03');
    const view = await show(advanceId);
    expect([view.balance, view.status]).toEqual(['-500.00', 'paid_off']);

    await pay(advanceId, '100.00', '2026-03-03');
    expect((await show(advanceId)).balance).toBe('-600.00');
  });

  it('shows a negative balance under a dollar with its sign', async () => {
    const advanceId = await fundBakery({ fundedAmount: '10.00', factorRate: '1.5' });
    await pay(advanceId, '15.50', '2026-03-02');
    expect((await show(advanceId)).balance).toBe('-0.50');
  });
});

describe('today is the Eastern date', () => {
  it.each([
    ['2026-03-16T03:00:00', 10, 'paying'],
    ['2026-03-16T04:00:00', 11, 'behind'],
  ])('in summer, at %sZ it is %i days since payment: %s', async (utcNow, days, status) => {
    const { advanceId } = await paidBakery();
    at(utcNow);
    const view = await show(advanceId);
    expect([view.daysSinceLastPayment, view.status]).toEqual([days, status]);
  });

  it.each([
    ['2026-01-16T04:59:00', 10, 'paying'],
    ['2026-01-16T05:00:00', 11, 'behind'],
  ])('in winter, at %sZ it is %i days since funding: %s', async (utcNow, days, status) => {
    at('2026-01-05');
    const advanceId = await fundBakery({ fundingDate: '2026-01-05' });
    at(utcNow);
    const view = await show(advanceId);
    expect([view.daysSinceLastPayment, view.status]).toEqual([days, status]);
  });

  it.each([
    ['2026-03-16T03:00:00', 400],
    ['2026-03-16T04:00:00', 201],
  ])('at %sZ a payment dated Mar 16 gets %i', async (utcNow, code) => {
    const { advanceId } = await paidBakery();
    at(utcNow);
    const response = await request(api)
      .post(`/advances/${advanceId}/payments`)
      .send({ amount: '1.00', date: '2026-03-16' });
    expect(response.status).toBe(code);
  });
});

describe('the behind-after-days setting', () => {
  it.each([
    ['2026-03-05', 'paying'],
    ['2026-03-06', 'behind'],
  ])('with a setting of 3, on %s it is %s', async (day, status) => {
    api = newApp(3);
    const advanceId = await fundBakery();
    at(day);
    expect((await show(advanceId)).status).toBe(status);
  });

  it('comes from the environment through loadConfig', async () => {
    api = newApp(loadConfig({ BEHIND_AFTER_DAYS: '3' }).behindAfterDays);
    const advanceId = await fundBakery();
    at('2026-03-06');
    expect((await show(advanceId)).status).toBe('behind');
  });
});

describe('money arithmetic', () => {
  it.each([
    ['100.10', '1.25', '125.13'],
    ['0.03', '1.5', '0.05'],
  ])('rounds %s x %s up to the cent as %s', async (fundedAmount, factorRate, payback) => {
    const advanceId = await fundBakery({ fundedAmount, factorRate });
    expect((await show(advanceId)).payback).toBe(payback);
  });

  it('adds ten payments of 0.1 to exactly 1.00', async () => {
    const advanceId = await fundBakery({ fundedAmount: '10.00', factorRate: '1.5' });
    for (let count = 0; count < 10; count++) await pay(advanceId, 0.1, '2026-03-02');
    const view = await show(advanceId);
    expect([view.totalPaid, view.balance]).toEqual(['1.00', '14.00']);
  });

  it('keeps payments of two advances apart', async () => {
    const first = await fundBakery();
    const second = await fundBakery({ fundedAmount: '2000.00', factorRate: '1.5' });
    at('2026-03-03');
    await pay(first, '100.00', '2026-03-03');
    await pay(second, '250.00', '2026-03-03');
    await pay(second, '50.00', '2026-03-03');

    const list = (await request(api).get('/advances')).body;
    expect(list.map((advance: View) => [advance.id, advance.totalPaid, advance.balance])).toEqual([
      [first, '100.00', '13400.00'],
      [second, '300.00', '2700.00'],
    ]);
  });
});

describe('returning a payment', () => {
  it('counts a payment returned twice only once', async () => {
    const { advanceId, march3 } = await paidBakery();
    const first = await giveBack(march3);
    const second = await giveBack(march3);
    expect(second).toEqual(first);
    expect(second.returned).toBe(true);
    const view = await show(advanceId);
    expect([view.totalPaid, view.balance]).toEqual(['270.00', '13230.00']);
  });
});

describe('rejected requests', () => {
  it.each(['99', 'abc', '-1', '1.5', '2147483648', String(2n ** 70n)])(
    'answers 404 for the unknown id %s',
    async (id) => {
      expectError(await request(api).post(`/businesses/${id}/advances`).send(bakery), 404);
      const payment = { amount: '1.00', date: '2026-03-02' };
      expectError(await request(api).post(`/advances/${id}/payments`).send(payment), 404);
      expectError(await request(api).post(`/payments/${id}/return`), 404);
    },
  );

  it('answers 404 for an unknown route', async () => {
    expectError(await request(api).get('/nothing'), 404);
  });

  it.each([{ name: '' }, { name: '   ' }, {}, { name: 'a\u0000b' }, { name: 5 }, []])(
    'answers 400 for the business body %j',
    async (body) => {
      expectError(await request(api).post('/businesses').send(body), 400);
    },
  );

  it.each([
    { fundedAmount: '0' },
    { fundedAmount: '-1.00' },
    { fundedAmount: '10.001' },
    { fundedAmount: '10000000000.00' },
    { fundedAmount: 'NaN' },
    { fundedAmount: '' },
    { fundedAmount: '1e3' },
    { fundedAmount: 0 },
    { fundedAmount: null },
    { fundedAmount: undefined },
    { factorRate: '1' },
    { factorRate: '1.0000' },
    { factorRate: '0.99' },
    { factorRate: '1.00001' },
    { factorRate: '123.4567' },
    { factorRate: 'abc' },
    { frequency: 'monthly' },
    { fundingDate: '2026-03-03' },
    { fundingDate: '03/02/2026' },
    { fundingDate: '2026-02-30' },
    { fundingDate: '2026-13-01' },
    { fundingDate: '0000-01-01' },
  ])('answers 400 for the advance change %j and stores nothing', async (override) => {
    const business = await request(api).post('/businesses').send({ name: 'Bakery' });
    const response = await request(api)
      .post(`/businesses/${business.body.id}/advances`)
      .send({ ...bakery, ...override });
    expectError(response, 400);
    expect((await request(api).get('/advances')).body).toEqual([]);
  });

  it.each([
    { amount: '0' },
    { amount: '-5.00' },
    { amount: '1.001' },
    { amount: null },
    { date: '2026-03-03' },
    { date: '2026-03-01' },
    { date: '2026-02-30' },
    { date: '0000-01-01' },
    { date: 'tomorrow' },
  ])('answers 400 for the payment change %j and stores nothing', async (override) => {
    const advanceId = await fundBakery();
    const body = { amount: '135.00', date: '2026-03-02', ...override };
    expectError(await request(api).post(`/advances/${advanceId}/payments`).send(body), 400);
    expect((await show(advanceId)).totalPaid).toBe('0.00');
  });

  it('answers 400 for malformed JSON', async () => {
    const response = await request(api)
      .post('/businesses')
      .set('Content-Type', 'application/json')
      .send('{"name": "Bakery"');
    expectError(response, 400);
  });

  it('answers 400 for a bare NaN in the body', async () => {
    const advanceId = await fundBakery();
    const response = await request(api)
      .post(`/advances/${advanceId}/payments`)
      .set('Content-Type', 'application/json')
      .send('{"amount": NaN, "date": "2026-03-02"}');
    expectError(response, 400);
    expect((await show(advanceId)).totalPaid).toBe('0.00');
  });

  it('answers 500 without details when the database fails, and logs the error', async () => {
    const closedPool = new Pool(testPoolOptions);
    await closedPool.end();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createApp({ pool: closedPool, behindAfterDays: 10, now: () => now });

    const response = await request(app).get('/advances');
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'internal error' });
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });
});
