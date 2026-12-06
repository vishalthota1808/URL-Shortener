import { Resend } from "resend";
import type { EmailSender } from "./sender.js";

export function createResendSender(apiKey: string, from: string): EmailSender {
    const resend = new Resend(apiKey);

    return {
        async send({ to, subject, text }) {
            const { error } = await resend.emails.send({ from, to, subject, text });
            if (error) {
                throw new Error(error.message);
            }
        },
    };
}
