import { z } from 'zod';

const wholeNumber = z
  .string()
  .regex(/^\d+$/, 'must be a whole number, 0 or more')
  .transform(Number);

const configSchema = z.object({
  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgres://postgres:postgres@localhost:5433/advance_tracker'),
  PORT: wholeNumber.pipe(z.number().min(1).max(65535)).default(3000),
  BEHIND_AFTER_DAYS: wholeNumber.default(10),
});

export function loadConfig(env: Record<string, string | undefined>) {
  const result = configSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`invalid configuration\n${z.prettifyError(result.error)}`);
  }
  const { DATABASE_URL, PORT, BEHIND_AFTER_DAYS } = result.data;
  return { databaseUrl: DATABASE_URL, port: PORT, behindAfterDays: BEHIND_AFTER_DAYS };
}
