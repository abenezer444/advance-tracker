# Advance tracker

A small HTTP API that tracks cash advances to businesses. For each advance it reports the payback, the total paid, the balance, the days since the last payment, and the status.

It uses TypeScript, Express, and Postgres.

## Run it

You need Node 22.18 or later, and Docker for Postgres.

```sh
npm ci
docker compose up -d --wait
npm start
```

The API listens on http://localhost:3000. The server creates its tables when it starts. There is no build step, because Node runs the TypeScript files directly.

## Run the tests

Start Postgres first, as shown above. You do not need to start the API.

```sh
npm test
npm run typecheck
```

The tests call the API against the real Postgres with a fixed clock. They use their own schema, `advance_tracker_test`, so they do not touch your data. The bakery example is the first test in `tests/api.test.ts`.

## Settings

Set these environment variables before you start the server.

| Variable | Default | Meaning |
| --- | --- | --- |
| `BEHIND_AFTER_DAYS` | `10` | An advance is behind when more than this many days have passed without a payment. The server refuses to start if the value is not a whole number of 0 or more. |
| `DATABASE_URL` | the database in `docker-compose.yml`, on port 5433 | The Postgres connection string. The tests use it too. |
| `PORT` | `3000` | The port that the API listens on. |

## Endpoints

| Request | Body | Result |
| --- | --- | --- |
| `POST /businesses` | `name` | Adds a business. |
| `POST /businesses/:id/advances` | `fundedAmount`, `factorRate`, `fundingDate`, `frequency` (`daily` or `weekly`) | Adds an advance. |
| `POST /advances/:id/payments` | `amount`, `date` | Records a payment. The response contains the payment `id`. |
| `POST /payments/:id/return` | none | Marks a payment returned. A repeated call changes nothing. |
| `GET /advances` | none | Lists every advance with its current figures. |

Dates are `YYYY-MM-DD`. Requests accept amounts as strings or numbers. Responses send amounts as strings, such as `"13500.00"`, so that a client does not read them as floating-point values by accident. Bad input gets a 400 and an unknown id gets a 404, both with an `error` message.

This example adds the bakery and records one payment. Run it in a POSIX shell, such as Git Bash on Windows.

```sh
curl -X POST localhost:3000/businesses -H 'Content-Type: application/json' \
  -d '{"name": "Bakery"}'
curl -X POST localhost:3000/businesses/1/advances -H 'Content-Type: application/json' \
  -d '{"fundedAmount": "10000.00", "factorRate": "1.35", "fundingDate": "2026-03-02", "frequency": "daily"}'
curl -X POST localhost:3000/advances/1/payments -H 'Content-Type: application/json' \
  -d '{"amount": "135.00", "date": "2026-03-03"}'
curl localhost:3000/advances
```

The list shows a balance of `13365.00`. The days and the status depend on the day you run it, because the server uses the real date.

## How it works

The database stores only facts: businesses, advances, and payments with a returned flag. Each request calculates the paid total, the balance, the days, and the status from those facts. When a payment is returned, the server sets one flag and every figure follows from it.

- `src/rules.ts` holds the payback, Eastern date, day count, and status rules. It does not use Express or Postgres.
- `src/store.ts` holds the SQL. One query adds up the payments and skips the returned ones.
- `src/app.ts` holds the endpoints and the input checks.
- `src/config.ts` reads the settings, and `src/server.ts` starts the server.

Money is whole cents, as `BIGINT` in Postgres and `bigint` in TypeScript. It never passes through a floating-point calculation. Dates stay as `YYYY-MM-DD` text, because the Postgres driver otherwise turns them into local times that can move to another day.

## Choices the brief left open

- **Rounding.** The payback rounds half a cent up, so 100.10 at 1.25 is 125.13.
- **Returned latest payment.** The day count goes back to the previous payment that was not returned, or to the funding date if there is none.
- **Returned payment on a paid-off advance.** The advance becomes `paying` or `behind` again.
- **No payments yet.** `daysSinceLastPayment` counts from the funding date and `lastPaymentDate` is `null`.
- **Overpayment.** The API accepts it. The balance goes below zero and the status is `paid_off`.
- **Weekly advances.** They use the same `BEHIND_AFTER_DAYS` value as daily ones. With a value under 7, a weekly advance that pays on time shows as behind before each payment.
- **Rejected input.** The API rejects a factor rate of 1 or less, a date in the future, and a payment dated before the funding date.

## Not included

- There is no login. Do not expose the server to the internet as it is.
- The API does not detect duplicates. If a client sends the same payment twice, it counts twice.
- No endpoint lists individual payments. Keep the payment `id` from the response, because you need it to mark the payment returned.
- There are no migrations. The server creates missing tables but does not change existing ones.

## How I used AI

I built this with Claude Code, running a staged agent workflow (the pstack plugin) which prioritizes design, correctness and verification.

1. **Design.** The lead agent (Claude Opus) chose to store only facts and calculate the rest, instead of storing a running balance. A return then changes one flag and no stored total has to be corrected. It kept the rules in TypeScript instead of one large SQL query, so that a new rule has one obvious place to go.
2. **Separate writer and reviewer.** A second agent (Claude Sonnet) wrote the code and the tests from a written specification. The lead agent then read all of it and ran its own checks.
3. **Checks on the running server.** The review found two bugs that the tests had missed. The server said it was listening when its port was already taken, and it crashed when the database restarted. Both are fixed.
4. **Breaking the code on purpose.** A script broke 15 rules, one at a time, and ran the tests after each change. The tests failed all 15 times.
