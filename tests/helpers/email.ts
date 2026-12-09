import {
    setEmailSender,
    type EmailMessage,
} from "../../src/lib/email/sender.js";

// In-memory inbox: during tests the app "sends" here instead of logging.
// installInbox() is imported by the auth tests that assert on emails.
export const inbox: EmailMessage[] = [];

setEmailSender({
    async send(message) {
        inbox.push(message);
    },
});

export function resetInbox(): void {
    inbox.length = 0;
}

export function tokenFromEmail(message: EmailMessage): string {
    const match = message.text.match(/token=([0-9a-f]+)/);
    if (!match?.[1]) {
        throw new Error(`No token found in email: ${message.text}`);
    }
    return match[1];
}
