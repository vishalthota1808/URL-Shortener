import { config } from "../../config.js";
import { consoleEmailSender, type EmailSender } from "./sender.js";
import { createResendSender } from "./resend.js";

export function createEmailSender(): EmailSender {
    if (config.email.provider === "resend") {
        const { resendApiKey, from } = config.email;
        if (!resendApiKey || !from) {
            throw new Error(
                "RESEND_API_KEY and MAIL_FROM are required when EMAIL_PROVIDER=resend",
            );
        }
        return createResendSender(resendApiKey, from);
    }

    return consoleEmailSender;
}
