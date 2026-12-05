import crypto from "crypto";
import { config } from "../config.js";
import { pool } from "../db/pool.js";

const PG_UNIQUE_VIOLATION = "23505";

function codeGenerate(): string {
    let shortcode: string = "";
    const chars = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    for (let i = 0; i < 7; i++) {
        let randByte = crypto.randomBytes(1);
        while ((randByte as any)[0] >= 248) {
            randByte = crypto.randomBytes(1);
        }
        shortcode += chars[(randByte as any)[0] % 62];
    }
    return shortcode;
}

function isUniqueViolation(error: unknown): boolean {
    return (
        typeof error === "object" &&
        error !== null &&
        (error as { code?: string }).code === PG_UNIQUE_VIOLATION
    );
}

export interface ShortLink {
    shortCode: string;
    shortUrl: string;
}

export type ResolveResult =
    | { status: "found"; originalUrl: string }
    | { status: "not_found" }
    | { status: "expired" };

function buildShortUrl(shortCode: string): string {
    return `http://localhost:${config.port}/${shortCode}`;
}

async function insertLink(shortCode: string, originalUrl: string, expiresAt: Date | null) {
    await pool.query(
        `INSERT INTO links (short_code, original_url, expires_at)
         VALUES ($1, $2, $3)`,
        [shortCode, originalUrl, expiresAt],
    );
}

export async function createAliasLink(
    alias: string,
    originalUrl: string,
    expiry?: Date,
): Promise<ShortLink | null> {
    try {
        await insertLink(alias, originalUrl, expiry ?? null);
    } catch (error) {
        if (isUniqueViolation(error)) {
            return null;
        }
        throw error;
    }

    return { shortCode: alias, shortUrl: buildShortUrl(alias) };
}

export async function createShortLink(
    originalUrl: string,
    expiry?: Date,
    generateCode: () => string = codeGenerate,
): Promise<ShortLink> {
    const expiresAt = expiry ?? null;

    for (let attempt = 0; attempt < config.maxAttempts; attempt++) {
        const shortCode = generateCode();

        try {
            await insertLink(shortCode, originalUrl, expiresAt);
            return { shortCode, shortUrl: buildShortUrl(shortCode) };
        } catch (error) {
            if (!isUniqueViolation(error)) {
                throw error;
            }
        }
    }

    throw new Error("Max Attempts Reached!!");
}

export async function resolveLink(shortCode: string): Promise<ResolveResult> {
    const result = await pool.query(
        "SELECT original_url, expires_at FROM links WHERE short_code = $1",
        [shortCode],
    );

    const link = result.rows[0];
    if (!link) {
        return { status: "not_found" };
    }

    if (link.expires_at && link.expires_at < new Date()) {
        return { status: "expired" };
    }

    return { status: "found", originalUrl: link.original_url };
}
