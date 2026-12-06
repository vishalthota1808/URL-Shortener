// Token helpers: access tokens are JWTs, refresh tokens are opaque and stored hashed.

import { createHash, randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import type { JwtPayload } from "jsonwebtoken";
import { config } from "../config.js";

export const ACCESS_TOKEN_TTL = "15m";
export const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface GeneratedRefreshToken {
    token: string;
    tokenHash: string;
}

export type VerifyAccessTokenResult =
    | { success: true; data: JwtPayload }
    | { success: false; error: string };

// Pure token generation: no DB access, so it can never hold a pooled connection.
export function generateOpaqueToken(): string {
    return randomBytes(32).toString("hex");
}

export function hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
}

export function generateRefreshToken(): GeneratedRefreshToken {
    const token = generateOpaqueToken();
    return { token, tokenHash: hashToken(token) };
}

export function generateAccessToken(userId: string): string {
    return jwt.sign({ userId }, config.jwtSecret, { expiresIn: ACCESS_TOKEN_TTL });
}

export function verifyAccessToken(jwtString: string): VerifyAccessTokenResult {
    try {
        const payload = jwt.verify(jwtString, config.jwtSecret) as JwtPayload;
        return { success: true, data: payload };
    } catch (err) {
        if (err instanceof jwt.TokenExpiredError) {
            return { success: false, error: "Token expired" };
        }
        return { success: false, error: "Invalid token" };
    }
}
