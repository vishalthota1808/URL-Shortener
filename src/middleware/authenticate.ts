// Authenticates a request from its Bearer access token and exposes req.userId.

import type { NextFunction, Request, Response } from "express";
import { verifyAccessToken } from "../lib/tokens.js";

type AuthResult =
    | { ok: true; userId: string }
    | { ok: false; status: number; message: string };

function authenticate(req: Request): AuthResult {
    const authHeader = req.get("Authorization");
    const match = authHeader?.match(/^Bearer\s+(.+)$/i);

    if (!match) {
        return {
            ok: false,
            status: 401,
            message: "Invalid Authorization header format",
        };
    }

    const decoded = verifyAccessToken(match[1] as string);
    if (!decoded.success) {
        return { ok: false, status: 401, message: decoded.error };
    }
    if (!decoded.data?.userId) {
        return { ok: false, status: 401, message: "Invalid token" };
    }

    return { ok: true, userId: decoded.data.userId as string };
}

export function jwtMiddleware(req: Request, res: Response, next: NextFunction) {
    const result = authenticate(req);
    if (!result.ok) {
        return res.status(result.status).json({ message: result.message });
    }

    req.userId = result.userId;
    return next();
}

// Like jwtMiddleware, but a missing Authorization header means "anonymous".
// A present-but-invalid token is still rejected so clients know to refresh.
export function optionalAuth(req: Request, res: Response, next: NextFunction) {
    if (!req.get("Authorization")) {
        return next();
    }

    const result = authenticate(req);
    if (!result.ok) {
        return res.status(result.status).json({ message: result.message });
    }

    req.userId = result.userId;
    return next();
}
