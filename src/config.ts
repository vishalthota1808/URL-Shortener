import "dotenv/config";
import { z } from "zod";

//importing the env variables here and validating them..

// z.coerce.boolean() treats every non-empty string as true ("false" included),
// so parse the two accepted values explicitly.
const booleanFromEnv = z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true");

const envSchema = z
    .object({
        PORT: z.coerce.number().int().positive().default(3000),
        MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
        DB_USER: z.string().min(1),
        DB_HOST: z.string().min(1),
        DB_NAME: z.string().min(1),
        DB_PASSWORD: z.string(),
        DB_PORT: z.coerce.number().int().positive(),
        JWT_SECRET: z.string().min(1),
        APP_BASE_URL: z.url().default("http://localhost:3000"),
        EMAIL_PROVIDER: z.enum(["console", "resend"]).default("console"),
        RESEND_API_KEY: z.string().optional(),
        MAIL_FROM: z.string().optional(),
        REDIS_URL: z.url().default("redis://localhost:6379/0"),
        CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(3600),
        NOT_FOUND_TTL_SECONDS: z.coerce.number().int().positive().default(30),
        CLICK_QUEUE_ENABLED: booleanFromEnv,
        CLICK_QUEUE_BATCH_SIZE: z.coerce.number().int().positive().default(500),
        CLICK_QUEUE_BLOCK_MS: z.coerce.number().int().positive().default(100),
    })
    .superRefine((env, ctx) => {
        if (env.EMAIL_PROVIDER !== "resend") {
            return;
        }
        if (!env.RESEND_API_KEY) {
            ctx.addIssue({
                code: "custom",
                path: ["RESEND_API_KEY"],
                message: "RESEND_API_KEY is required when EMAIL_PROVIDER=resend",
            });
        }
        if (!env.MAIL_FROM) {
            ctx.addIssue({
                code: "custom",
                path: ["MAIL_FROM"],
                message: "MAIL_FROM is required when EMAIL_PROVIDER=resend",
            });
        }
    });

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
    console.error("Invalid environment configuration:", parsedEnv.error.message);
    throw new Error("Invalid environment configuration");
}

const env = parsedEnv.data;

export const config = {
    port: env.PORT,
    maxAttempts: env.MAX_ATTEMPTS,
    jwtSecret: env.JWT_SECRET,
    appBaseUrl: env.APP_BASE_URL,
    email: {
        provider: env.EMAIL_PROVIDER,
        resendApiKey: env.RESEND_API_KEY,
        from: env.MAIL_FROM,
    },
    db: {
        user: env.DB_USER,
        host: env.DB_HOST,
        name: env.DB_NAME,
        password: env.DB_PASSWORD,
        port: env.DB_PORT,
    },
    redis: {
        url: env.REDIS_URL,
        ttlSeconds: env.CACHE_TTL_SECONDS,
        notFoundTtlSeconds: env.NOT_FOUND_TTL_SECONDS,
    },
    clickQueue: {
        enabled: env.CLICK_QUEUE_ENABLED,
        batchSize: env.CLICK_QUEUE_BATCH_SIZE,
        blockMs: env.CLICK_QUEUE_BLOCK_MS,
    },
};
