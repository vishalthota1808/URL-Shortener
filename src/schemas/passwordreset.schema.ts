import { z } from "zod";

export const forgotPasswordBodySchema = z.object({
    email: z.email().max(255),
});

export const resetPasswordBodySchema = z.object({
    token: z.string().min(1),
    newPassword: z.string().min(8).max(128),
});
