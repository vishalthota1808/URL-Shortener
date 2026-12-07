import { z } from "zod";

export const RESERVED_WORDS: readonly string[] = [
    "admin",
    "api",
    "auth",
    "login",
    "signup",
    "register",
    "dashboard",
    "settings",
    "shorten",
    "links",
    "stats",
    "health",
    "docs",
    "redoc",
];

export const urlSchema = z.object({
    url: z.url({ protocol: /^https?$/ }).max(2048),
});

export const paramsSchema = z.object({
    alias: z
        .string()
        .regex(/^[0-9a-zA-Z_-]+$/)
        .min(3)
        .max(20)
        .refine((val) => !RESERVED_WORDS.includes(val.toLowerCase()))
        .optional(),
    expiry: z.coerce.date().refine((date) => date.getTime() > Date.now()).optional(),
});

export const linkIdSchema = z.string().regex(/^\d+$/);
