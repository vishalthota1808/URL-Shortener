// Auth routes: register, login, refresh, me, logout.
// Email verification and password reset are added in a later phase.

import { Router } from "express";
import * as argon2 from "argon2";
import type { PoolClient } from "pg";
import { pool } from "../db/pool.js";
import { registerBodySchema } from "../schemas/registerbody.schema.js";
import { loginBodySchema } from "../schemas/loginbody.schema.js";
import {
    generateAccessToken,
    generateRefreshToken,
    hashToken,
    REFRESH_TOKEN_TTL_MS,
} from "../lib/tokens.js";
import { jwtMiddleware } from "../middleware/authenticate.js";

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
        await client.query("COMMIT");

        return res.status(201).json({
            message: "User registered successfully",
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
            `SELECT id, email, password_hash FROM users WHERE email = $1`,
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
