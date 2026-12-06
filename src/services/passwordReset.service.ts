import type { PoolClient } from "pg";
import { config } from "../config.js";
import { sendEmail } from "../lib/email/sender.js";
import { generateOpaqueToken, hashToken } from "../lib/tokens.js";

export const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000; // 1 hour

/**
 * Creates a single-use password reset token for the user and stores only its hash.
 * Any previously unused reset tokens for this user are invalidated.
 * Returns the raw token to put into the reset link (never stored).
 */
export async function issuePasswordReset(
    client: PoolClient,
    userId: string,
): Promise<string> {
    const token = generateOpaqueToken();
    const tokenHash = hashToken(token);

    await client.query(
        `UPDATE password_resets SET used_at = NOW()
          WHERE user_id = $1 AND used_at IS NULL`,
        [userId],
    );

    await client.query(
        `INSERT INTO password_resets (user_id, token_hash, expires_at)
         VALUES ($1, $2, $3)`,
        [userId, tokenHash, new Date(Date.now() + PASSWORD_RESET_TTL_MS)],
    );

    return token;
}

/**
 * Atomically claims a reset token. Returns the user id, or undefined
 * when the token is unknown, expired, or already used.
 */
export async function consumePasswordReset(
    client: PoolClient,
    rawToken: string,
): Promise<string | undefined> {
    const result = await client.query(
        `UPDATE password_resets
            SET used_at = NOW()
          WHERE token_hash = $1
            AND used_at IS NULL
            AND expires_at > NOW()
        RETURNING user_id`,
        [hashToken(rawToken)],
    );

    return result.rows[0]?.user_id as string | undefined;
}

export function buildPasswordResetLink(token: string): string {
    return `${config.appBaseUrl}/auth/reset-password?token=${token}`;
}

export async function sendPasswordResetEmail(
    to: string,
    token: string,
): Promise<void> {
    await sendEmail({
        to,
        subject: "Reset your password",
        text: `Reset your password (link valid for 1 hour): ${buildPasswordResetLink(token)}`,
    });
}
