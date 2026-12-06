// Auth routes: register, login, refresh, me, logout.
// Email verification and password reset are added in a later phase.

import { Router } from "express";
import * as argon2 from "argon2";
import { z } from "zod";
import type { PoolClient } from "pg";
import { pool } from "../db/pool.js";
import { registerBodySchema } from "../schemas/registerbody.schema.js";
import { loginBodySchema } from "../schemas/loginbody.schema.js";
import {
    forgotPasswordBodySchema,
    resetPasswordBodySchema,
} from "../schemas/passwordreset.schema.js";
import {
    generateAccessToken,
    generateRefreshToken,
    hashToken,
    REFRESH_TOKEN_TTL_MS,
} from "../lib/tokens.js";
import { jwtMiddleware } from "../middleware/authenticate.js";
import {
    consumeEmailVerification,
    issueEmailVerification,
    sendVerificationEmail,
} from "../services/emailVerification.service.js";
import {
    consumePasswordReset,
    issuePasswordReset,
    sendPasswordResetEmail,
} from "../services/passwordReset.service.js";

export const authRouter = Router();

authRouter.post("/register", async (req, res, next) => {
    let client: PoolClient | undefined;
    try {
        const parsedBody = registerBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(parsedBody.error);
        }

        const { name, email, password } = parsedBody.data;
        const hashedPassword = await argon2.hash(password);

        client = await pool.connect();
        await client.query("BEGIN");
        const result = await client.query(
            `INSERT INTO users (name, email, password_hash)
             VALUES ($1, $2, $3)
             RETURNING id, name, email, created_at`,
            [name, email, hashedPassword],
        );
        const userId = result.rows[0].id as string;
        const verificationToken = await issueEmailVerification(client, userId);
        await client.query("COMMIT");

        // After commit: a mail failure must not undo a successful registration.
        sendVerificationEmail(email, verificationToken).catch((err) => {
            console.error("Failed to send verification email:", err);
        });

        return res.status(201).json({
            message: "User registered successfully. Check your email to verify.",
            data: result.rows[0],
        });
    } catch (err) {
        if (client) {
            try {
                await client.query("ROLLBACK");
            } catch {}
        }
        return next(err);
    } finally {
        client?.release();
    }
});

const verifyEmailQuerySchema = z.object({
    token: z.string().min(1),
});

authRouter.get("/verify-email", async (req, res, next) => {
    let client: PoolClient | undefined;
    try {
        const parsedQuery = verifyEmailQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
            return res
                .status(400)
                .json({ message: "Invalid or expired verification token" });
        }

        client = await pool.connect();
        await client.query("BEGIN");
        const userId = await consumeEmailVerification(client, parsedQuery.data.token);
        if (!userId) {
            await client.query("ROLLBACK");
            return res
                .status(400)
                .json({ message: "Invalid or expired verification token" });
        }

        await client.query(
            `UPDATE users SET is_email_verified = TRUE, updated_at = NOW() WHERE id = $1`,
            [userId],
        );
        await client.query("COMMIT");

        return res.status(200).json({ message: "Email verified successfully" });
    } catch (err) {
        if (client) {
            try {
                await client.query("ROLLBACK");
            } catch {}
        }
        return next(err);
    } finally {
        client?.release();
    }
});

authRouter.post("/login", async (req, res, next) => {
    let client: PoolClient | undefined;
    try {
        const parsedBody = loginBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(parsedBody.error);
        }

        const { email, password } = parsedBody.data;

        client = await pool.connect();
        const result = await client.query(
            `SELECT id, email, password_hash, is_email_verified
               FROM users WHERE email = $1`,
            [email],
        );
        const user = result.rows[0];

        // Same response for unknown email and wrong password: no account enumeration.
        if (!user) {
            return res.status(401).json({ message: "Invalid email or password" });
        }
        const passwordMatches = await argon2.verify(user.password_hash, password);
        if (!passwordMatches) {
            return res.status(401).json({ message: "Invalid email or password" });
        }

        // Checked after the password so unverified status never leaks to strangers.
        if (user.is_email_verified !== true) {
            return res.status(403).json({ message: "Email not verified" });
        }

        const { token: refreshToken, tokenHash } = generateRefreshToken();
        await client.query("BEGIN");
        await client.query(
            `INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
             VALUES ($1, $2, $3)`,
            [user.id, tokenHash, new Date(Date.now() + REFRESH_TOKEN_TTL_MS)],
        );
        await client.query("COMMIT");

        const accessToken = generateAccessToken(user.id);
        return res.status(200).json({
            message: "Login successful",
            user: { id: user.id, email: user.email },
            accessToken,
            refreshToken,
        });
    } catch (err) {
        if (client) {
            try {
                await client.query("ROLLBACK");
            } catch {}
        }
        return next(err);
    } finally {
        client?.release();
    }
});

authRouter.post("/refresh", async (req, res, next) => {
    let client: PoolClient | undefined;
    try {
        const refreshToken: unknown =
            req.body?.refreshToken ?? req.body?.refresh_token;
        if (typeof refreshToken !== "string" || refreshToken.length === 0) {
            return res.status(400).json({ message: "refreshToken is required" });
        }
        const tokenHash = hashToken(refreshToken);

        client = await pool.connect();
        await client.query("BEGIN");
        // Rotate atomically: only a non-revoked, unexpired token can be claimed.
        const rotated = await client.query(
            `UPDATE refresh_tokens
                SET revoked_at = NOW()
              WHERE token_hash = $1
                AND revoked_at IS NULL
                AND expires_at > NOW()
          RETURNING user_id`,
            [tokenHash],
        );
        const userId = rotated.rows[0]?.user_id as string | undefined;
        if (!userId) {
            await client.query("ROLLBACK");
            return res.status(401).json({
                message: "Invalid, expired, or already revoked refresh token",
            });
        }

        const { token: newRefreshToken, tokenHash: newTokenHash } =
            generateRefreshToken();
        await client.query(
            `INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
             VALUES ($1, $2, $3)`,
            [userId, newTokenHash, new Date(Date.now() + REFRESH_TOKEN_TTL_MS)],
        );
        await client.query("COMMIT");

        const accessToken = generateAccessToken(userId);
        return res.status(200).json({ accessToken, refreshToken: newRefreshToken });
    } catch (err) {
        if (client) {
            try {
                await client.query("ROLLBACK");
            } catch {}
        }
        return next(err);
    } finally {
        client?.release();
    }
});

authRouter.get("/me", jwtMiddleware, (req, res) => {
    return res.status(200).json({ userId: req.userId });
});

authRouter.post("/logout", async (req, res, next) => {
    try {
        const refreshToken: unknown =
            req.body?.refreshToken ?? req.body?.refresh_token;
        if (typeof refreshToken !== "string" || refreshToken.length === 0) {
            return res.status(400).json({ message: "refreshToken is required" });
        }

        await pool.query(
            `UPDATE refresh_tokens
                SET revoked_at = NOW()
              WHERE token_hash = $1
                AND revoked_at IS NULL`,
            [hashToken(refreshToken)],
        );

        return res.status(200).json({ message: "Logout successful" });
    } catch (err) {
        return next(err);
    }
});

authRouter.post("/forgot-password", async (req, res, next) => {
    let client: PoolClient | undefined;
    try {
        const parsedBody = forgotPasswordBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(parsedBody.error);
        }

        // Same response whether or not the account exists: no account enumeration.
        const genericResponse = {
            message: "If that email exists, a reset link has been sent",
        };

        const result = await pool.query(
            `SELECT id, email, is_email_verified FROM users WHERE email = $1`,
            [parsedBody.data.email],
        );
        const user = result.rows[0];
        if (!user || user.is_email_verified !== true) {
            return res.status(200).json(genericResponse);
        }

        client = await pool.connect();
        await client.query("BEGIN");
        const token = await issuePasswordReset(client, user.id);
        await client.query("COMMIT");

        sendPasswordResetEmail(user.email, token).catch((err) => {
            console.error("Failed to send password reset email:", err);
        });

        return res.status(200).json(genericResponse);
    } catch (err) {
        if (client) {
            try {
                await client.query("ROLLBACK");
            } catch {}
        }
        return next(err);
    } finally {
        client?.release();
    }
});

authRouter.post("/reset-password", async (req, res, next) => {
    let client: PoolClient | undefined;
    try {
        const parsedBody = resetPasswordBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(parsedBody.error);
        }

        client = await pool.connect();
        await client.query("BEGIN");
        const userId = await consumePasswordReset(client, parsedBody.data.token);
        if (!userId) {
            await client.query("ROLLBACK");
            return res
                .status(400)
                .json({ message: "Invalid or expired reset token" });
        }

        const passwordHash = await argon2.hash(parsedBody.data.newPassword);
        await client.query(
            `UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2`,
            [passwordHash, userId],
        );
        // Revoke every active refresh token: the user must log in again.
        await client.query(
            `UPDATE refresh_tokens SET revoked_at = NOW()
              WHERE user_id = $1 AND revoked_at IS NULL`,
            [userId],
        );
        // Invalidate any other outstanding reset tokens for this user.
        await client.query(
            `UPDATE password_resets SET used_at = NOW()
              WHERE user_id = $1 AND used_at IS NULL`,
            [userId],
        );
        await client.query("COMMIT");

        return res
            .status(200)
            .json({ message: "Password reset successful. Please log in again." });
    } catch (err) {
        if (client) {
            try {
                await client.query("ROLLBACK");
            } catch {}
        }
        return next(err);
    } finally {
        client?.release();
    }
});
