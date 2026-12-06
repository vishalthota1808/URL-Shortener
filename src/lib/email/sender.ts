export interface EmailMessage {
    to: string;
    subject: string;
    text: string;
}

export interface EmailSender {
    send(message: EmailMessage): Promise<void>;
}

// Dev implementation: logs the email instead of sending it.
// Swap this for an SMTP/Resend sender implementing EmailSender later.
export const consoleEmailSender: EmailSender = {
    async send({ to, subject, text }) {
        console.log(`[email] to=${to} subject="${subject}"\n${text}`);
    },
};

let activeSender: EmailSender = consoleEmailSender;

// Replace the delivery implementation. Production can plug in SMTP/Resend;
// tests plug in a tiny in-memory collector so they can read the token.
export function setEmailSender(sender: EmailSender): void {
    activeSender = sender;
}

export async function sendEmail(message: EmailMessage): Promise<void> {
    await activeSender.send(message);
}
