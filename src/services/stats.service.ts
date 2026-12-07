import { pool } from "../db/pool.js";
import { buildShortUrl } from "./links.service.js";

export interface LinkStats {
    id: string;
    shortCode: string;
    shortUrl: string;
    originalUrl: string;
    expiresAt: Date | null;
    isActive: boolean;
    totalClicks: number;
}

export interface UserOverview {
    totalLinks: number;
    activeLinks: number;
    totalClicks: number;
}

// A click insert and its link counter update are one unit of work: both
// statements commit together or neither does.
export async function recordClick(
    linkId: string,
    referrer: string | null,
    userAgent: string | null,
): Promise<void> {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");
        await client.query(
            `INSERT INTO clicks (link_id, referrer, user_agent) VALUES ($1, $2, $3)`,
            [linkId, referrer, userAgent],
        );
        await client.query(
            `UPDATE links SET click_count = click_count + 1 WHERE id = $1`,
            [linkId],
        );
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function getLinkStats(linkId: string, userId: string): Promise<LinkStats | null> {
    const result = await pool.query(
        `SELECT id, short_code, original_url, expires_at, is_active, click_count
           FROM links
          WHERE id = $1 AND user_id = $2`,
        [linkId, userId],
    );

    const link = result.rows[0];
    if (!link) {
        return null;
    }

    return {
        id: link.id,
        shortCode: link.short_code,
        shortUrl: buildShortUrl(link.short_code),
        originalUrl: link.original_url,
        expiresAt: link.expires_at,
        isActive: link.is_active,
        totalClicks: Number(link.click_count),
    };
}

export async function getUserOverview(userId: string): Promise<UserOverview> {
    //single most imp sql query to aggregate the stats
    const result = await pool.query(
        `SELECT COUNT(*) AS total_links,
                COUNT(*) FILTER (
                    WHERE is_active = TRUE
                      AND (expires_at IS NULL OR expires_at > NOW())
                ) AS active_links,
                COALESCE(SUM(click_count), 0) AS total_clicks
           FROM links
          WHERE user_id = $1`,
        [userId],
    );

    const row = result.rows[0];
    return {
        totalLinks: Number(row.total_links),
        activeLinks: Number(row.active_links),
        totalClicks: Number(row.total_clicks),
    };
}
