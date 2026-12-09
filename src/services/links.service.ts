import crypto from "crypto";
import { config } from "../config.js";
import { redis } from "../lib/cache.js";
import { buildShortUrl } from "../lib/url.js";
import { pool } from "../db/pool.js";

const PG_UNIQUE_VIOLATION = "23505";

//just a interface to represent  the Found cached link object.
type CachedFoundLink = {
    status: "found";
    id: string;
    originalUrl: string;
    expiresAt: number | null;
};

type CachedLink = CachedFoundLink | { status: "not_found" };

//returns the dynamic cache key.
function linkCacheKey(shortCode: string): string {
    return `link:${shortCode}`;
}

async function readCachedLink(shortCode: string): Promise<CachedLink | null> {
    try {
        const raw = await redis.get(linkCacheKey(shortCode));
        if (!raw) {
            return null;
        }
        return JSON.parse(raw) as CachedLink;
    } catch (error) {
        console.error("Redis read failed:", error);
        return null; // treat as a cache miss
    }
}

// Found links are cached unconditionally, with the TTL clamped so the entry
// never outlives the link itself.
async function cacheFoundLink(shortCode: string, link: CachedFoundLink): Promise<void> {
    try {
        let ttl = config.redis.ttlSeconds;
        //check the link expiry and set the ttl accordingly so that the cache does not outlive the link.
        if (link.expiresAt !== null) {
            const secondsLeft = Math.ceil((link.expiresAt - Date.now()) / 1000);
            if (secondsLeft <= 0) {
                return; // already expired: do not cache
            }
            ttl = Math.min(ttl, secondsLeft);
        }

        await redis.set(linkCacheKey(shortCode), JSON.stringify(link), "EX", ttl);
    } catch (error) {
        console.error("Redis write failed:", error);
    }
}

// Unknown codes get a short-lived marker. NX means we never overwrite a real
// entry that may have been written by a concurrent create.
async function cacheNotFound(shortCode: string): Promise<void> {
    try {
        await redis.set(
            linkCacheKey(shortCode),
            JSON.stringify({ status: "not_found" }),
            "EX",
            config.redis.notFoundTtlSeconds,
            "NX",
        );
    } catch (error) {
        console.error("Redis write failed:", error);
    }
}

async function cacheDel(...keys: string[]): Promise<void> {
    try {
        await redis.del(...keys);
    } catch (error) {
        console.error("Redis delete failed:", error);
    }
}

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

async function insertLink(
    shortCode: string,
    originalUrl: string,
    expiresAt: Date | null,
    userId: string | null,
): Promise<string> {
    const result = await pool.query(
        `INSERT INTO links (short_code, original_url, expires_at, user_id)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [shortCode, originalUrl, expiresAt, userId],
    );
    return result.rows[0].id as string; // BIGSERIAL comes back as a string
}

export async function createAliasLink(
    alias: string,
    originalUrl: string,
    userId: string,
    expiry?: Date,
): Promise<ShortLink | null> {
    const expiresAt = expiry ?? null;

    let id: string;
    try {
        id = await insertLink(alias, originalUrl, expiresAt, userId);
    } catch (error) {
        if (isUniqueViolation(error)) {
            return null; // alias taken, nothing to cache
        }
        throw error;
    }

    // Warm the cache so the alias resolves on the first click, and overwrite
    // any stale "not_found" entry written before the alias existed.
    await cacheFoundLink(alias, {
        status: "found",
        id,
        originalUrl,
        expiresAt: expiresAt ? expiresAt.getTime() : null,
    });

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

        let id: string;
        try {
            id = await insertLink(shortCode, originalUrl, expiresAt, userId);
        } catch (error) {
            if (!isUniqueViolation(error)) {
                throw error;
            }
            continue; // collision: try another code
        }

        await cacheFoundLink(shortCode, {
            status: "found",
            id,
            originalUrl,
            expiresAt: expiresAt ? expiresAt.getTime() : null,
        });

        return { shortCode, shortUrl: buildShortUrl(shortCode) };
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
        `DELETE FROM links WHERE id = $1 AND user_id = $2 RETURNING short_code`,
        [id, userId],
    );

    const deleted = result.rows[0];
    if (!deleted) {
        return false;
    }

    await cacheDel(linkCacheKey(deleted.short_code));
    return true;
}

export async function resolveLink(shortCode: string): Promise<ResolveResult> {
    // Fast path: try the cache first.
    const cached = await readCachedLink(shortCode);
    if (cached) {
        if (cached.status === "not_found") { //this is just a cached entry for a non-existent link, so we can return not found.
            return { status: "not_found" };
        }

        // Re-check expiry on every hit; the entry may have been written just before the link expired.
        if (cached.expiresAt !== null && cached.expiresAt < Date.now()) {
            await cacheDel(linkCacheKey(shortCode));
            return { status: "expired" };
        }

        return { status: "found", linkId: cached.id, originalUrl: cached.originalUrl };
    }

    // Slow path: cache miss, ask Postgres.
    const result = await pool.query(
        "SELECT id, original_url, expires_at FROM links WHERE short_code = $1",
        [shortCode],
    );

    const link = result.rows[0];
    if (!link) {
        await cacheNotFound(shortCode); //mark as not found for future requests.
        return { status: "not_found" };
    }

    if (link.expires_at && link.expires_at < new Date()) {
        return { status: "expired" }; // expired links are never cached
    }

    const found: CachedFoundLink = {
        status: "found",
        id: link.id,
        originalUrl: link.original_url,
        expiresAt: link.expires_at ? link.expires_at.getTime() : null,
    };
    await cacheFoundLink(shortCode, found); //now add it into the cache for future requests.

    return { status: "found", linkId: found.id, originalUrl: found.originalUrl };
}
