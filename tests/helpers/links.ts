import request from "supertest";
import { app } from "../../src/app.js";
import { pool } from "../../src/db/pool.js";

export const SHORT_CODE = /^[0-9A-Za-z]{7}$/;

// Creates a link through the API as the given user.
export function shortenAs(
    accessToken: string,
    payload: Record<string, unknown>,
    query: Record<string, string> = {},
) {
    return request(app)
        .post("/shorten")
        .set("Authorization", `Bearer ${accessToken}`)
        .query(query)
        .send(payload);
}

export async function createLinkAs(
    accessToken: string,
    url = "https://example.com/target",
): Promise<string> {
    const response = await shortenAs(accessToken, { url });
    return response.body.shortcode as string;
}

export async function getLinkId(shortCode: string): Promise<string> {
    const result = await pool.query(
        "SELECT id FROM links WHERE short_code = $1",
        [shortCode],
    );
    return result.rows[0].id as string;
}

// Inserts a link directly, bypassing the API. Used when a test needs a row
// that the API cannot create (e.g. an expired link, or a forced collision).
export async function insertLinkRow(
    shortCode: string,
    options: { originalUrl?: string; userId?: string } = {},
): Promise<string> {
    const originalUrl = options.originalUrl ?? "https://example.com/target";

    if (options.userId) {
        const result = await pool.query(
            `INSERT INTO links (short_code, original_url, user_id)
             VALUES ($1, $2, $3)
             RETURNING id`,
            [shortCode, originalUrl, options.userId],
        );
        return result.rows[0].id as string;
    }

    const result = await pool.query(
        "INSERT INTO links (short_code, original_url) VALUES ($1, $2) RETURNING id",
        [shortCode, originalUrl],
    );
    return result.rows[0].id as string;
}

export async function insertExpiredLink(
    shortCode: string,
    userId?: string,
): Promise<void> {
    if (userId) {
        await pool.query(
            `INSERT INTO links (short_code, original_url, user_id, expires_at)
             VALUES ($1, $2, $3, NOW() - interval '1 hour')`,
            [shortCode, "https://example.com/expired", userId],
        );
        return;
    }

    await pool.query(
        `INSERT INTO links (short_code, original_url, expires_at)
         VALUES ($1, $2, NOW() - interval '1 hour')`,
        [shortCode, "https://example.com/expired"],
    );
}
