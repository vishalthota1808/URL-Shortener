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
    | { status: "found"; linkId: string; originalUrl: string }
    | { status: "not_found" }
    | { status: "expired" };

export function buildShortUrl(shortCode: string): string {
    return `http://localhost:${config.port}/${shortCode}`;
}

async function insertLink(
    shortCode: string,
    originalUrl: string,
    expiresAt: Date | null,
    userId: string | null,
) {
    await pool.query(
        `INSERT INTO links (short_code, original_url, expires_at, user_id)
         VALUES ($1, $2, $3, $4)`,
        [shortCode, originalUrl, expiresAt, userId],
    );
}

export async function createAliasLink(
    alias: string,
    originalUrl: string,
    userId: string,
    expiry?: Date,
): Promise<ShortLink | null> {
    try {
        await insertLink(alias, originalUrl, expiry ?? null, userId);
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
    userId: string | null,
    expiry?: Date,
    generateCode: () => string = codeGenerate,
): Promise<ShortLink> {
    const expiresAt = expiry ?? null;

    for (let attempt = 0; attempt < config.maxAttempts; attempt++) {
        const shortCode = generateCode();

        try {
            await insertLink(shortCode, originalUrl, expiresAt, userId);
            return { shortCode, shortUrl: buildShortUrl(shortCode) };
        } catch (error) {
            if (!isUniqueViolation(error)) {
                throw error;
            }
        }
    }

    throw new Error("Max Attempts Reached!!");
}

export interface LinkSummary {
    id: string;
    shortCode: string;
    shortUrl: string;
    originalUrl: string;
    createdAt: Date;
    expiresAt: Date | null;
    clickCount: string;
    isActive: boolean;
}

export async function listLinks(userId: string): Promise<LinkSummary[]> {
    const result = await pool.query(
        `SELECT id, short_code, original_url, created_at, expires_at, click_count, is_active
           FROM links
          WHERE user_id = $1
          ORDER BY created_at DESC`,
        [userId],
    );

    return result.rows.map((row) => ({
        id: row.id,
        shortCode: row.short_code,
        shortUrl: buildShortUrl(row.short_code),
        originalUrl: row.original_url,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        clickCount: row.click_count,
        isActive: row.is_active,
    }));
}

export async function deleteLink(id: string, userId: string): Promise<boolean> {
    const result = await pool.query(
        `DELETE FROM links WHERE id = $1 AND user_id = $2 RETURNING id`,
        [id, userId],
    );
    return result.rowCount === 1;
}

export async function resolveLink(shortCode: string): Promise<ResolveResult> {
    const result = await pool.query(
        "SELECT id, original_url, expires_at FROM links WHERE short_code = $1",
        [shortCode],
    );

    const link = result.rows[0];
    if (!link) {
        return { status: "not_found" };
    }

    if (link.expires_at && link.expires_at < new Date()) {
        return { status: "expired" };
    }

    return { status: "found", linkId: link.id, originalUrl: link.original_url };
}
