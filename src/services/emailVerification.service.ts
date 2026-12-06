import type { PoolClient } from "pg";
import { config } from "../config.js";
import { sendEmail } from "../lib/email/sender.js";
import { generateOpaqueToken, hashToken } from "../lib/tokens.js";

export const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Creates a single-use verification token for the user and stores only its hash.
 * Any previously unused tokens for this user are invalidated.
 * Returns the raw token to put into the verification link (never stored).
 */
export async function issueEmailVerification(
    client: PoolClient,
    userId: string,
): Promise<string> {
    const token = generateOpaqueToken();
    const tokenHash = hashToken(token);

    await client.query(
        `UPDATE email_verifications SET used_at = NOW()
          WHERE user_id = $1 AND used_at IS NULL`,
        [userId],
    );

    await client.query(
        `INSERT INTO email_verifications (user_id, token_hash, expires_at)
         VALUES ($1, $2, $3)`,
        [userId, tokenHash, new Date(Date.now() + EMAIL_VERIFICATION_TTL_MS)],
    );

    return token;
}

/**
 * Atomically claims a verification token. Returns the user id, or undefined
 * when the token is unknown, expired, or already used.
 */
export async function consumeEmailVerification(
    client: PoolClient,
    rawToken: string,
): Promise<string | undefined> {
    const result = await client.query(
        `UPDATE email_verifications
            SET used_at = NOW()
          WHERE token_hash = $1
            AND used_at IS NULL
            AND expires_at > NOW()
        RETURNING user_id`,
        [hashToken(rawToken)],
    );

    return result.rows[0]?.user_id as string | undefined;
}

export function buildVerificationLink(token: string): string {
    return `${config.appBaseUrl}/auth/verify-email?token=${token}`;
}

export async function sendVerificationEmail(
    to: string,
    token: string,
): Promise<void> {
    await sendEmail({
        to,
        subject: "Verify your email",
        text: `Click to verify: ${buildVerificationLink(token)}`,
    });
}
