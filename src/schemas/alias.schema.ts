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
export const aliasSchema = z.object({
    
    alias: z.string().min(3).max(20).refine((val) => !RESERVED_WORDS.includes(val))
})