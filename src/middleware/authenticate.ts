// Authenticates a request from its Bearer access token and exposes req.userId.

import type { NextFunction, Request, Response } from "express";
import { verifyAccessToken } from "../lib/tokens.js";

export function jwtMiddleware(req: Request, res: Response, next: NextFunction) {
    const authHeader = req.get("Authorization");
    const match = authHeader?.match(/^Bearer\s+(.+)$/i);

    if (!match) {
        return res.status(401).json({ message: "Invalid Authorization header format" });
    }

    const token = match[1] as string;
    const decoded = verifyAccessToken(token);

    if (!decoded.success) {
        return res.status(401).json({ message: decoded.error });
    }
    if (!decoded.data?.userId) {
        return res.status(401).json({ message: "Invalid token" });
    }

    req.userId = decoded.data.userId;
    return next();
}
