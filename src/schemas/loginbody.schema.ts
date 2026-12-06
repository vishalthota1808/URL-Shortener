import { z } from "zod";

export const loginBodySchema = z.object({
    email: z.email().max(255),
    password: z.string().min(1).max(128),
});
