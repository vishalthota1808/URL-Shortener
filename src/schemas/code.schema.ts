import z, { string } from "zod"
export const codeSchema = z.object({
    code: z.string().length(7).regex(/^[0-9a-zA-Z]+$/)
})