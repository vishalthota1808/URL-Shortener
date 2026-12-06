import "dotenv/config";
import { z } from "zod";

//importing the env variables here and validating them..

const envSchema = z.object({
    PORT: z.coerce.number().int().positive().default(3000),
    MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
    DB_USER: z.string().min(1),
    DB_HOST: z.string().min(1),
    DB_NAME: z.string().min(1),
    DB_PASSWORD: z.string(),
    DB_PORT: z.coerce.number().int().positive(),
    JWT_SECRET: z.string().min(1),
    APP_BASE_URL: z.url().default("http://localhost:3000"),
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
    db: {
        user: env.DB_USER,
        host: env.DB_HOST,
        name: env.DB_NAME,
        password: env.DB_PASSWORD,
        port: env.DB_PORT,
    },
};
