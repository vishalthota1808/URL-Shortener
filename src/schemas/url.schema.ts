import {z} from "zod"

export const URLSchema = z.object({
    url: z.url({protocol: /^https?$/}).max(2048)
})