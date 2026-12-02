import z from "zod";
export const RESERVED_WORDS = [
    "admin",
    "api",
    "login",
    "signup",
    "register",
    "dashboard",
    "settings",
    "shorten",
    "links",
    "health",
    "docs",
    "redoc",
]
export const paramsSchema = z.object({
    
    alias: z.string().regex(/^[0-9a-zA-Z_-]+$/).min(3).max(20).refine((val) => !RESERVED_WORDS.includes(val.toLowerCase())).optional(),
    expiry: z.coerce.date().refine((date) => date.getTime() > Date.now()).optional()
})