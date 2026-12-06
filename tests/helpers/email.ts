import type { EmailMessage } from "../../src/lib/email/sender.js";

export function tokenFromEmail(message: EmailMessage): string {
    const match = message.text.match(/token=([0-9a-f]+)/);
    if (!match?.[1]) {
        throw new Error(`No token found in email: ${message.text}`);
    }
    return match[1];
}
