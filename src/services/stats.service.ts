import { pool } from "../db/pool.js";
import type { ClickJobData } from "../lib/clickQueue.js";
import { buildShortUrl } from "../lib/url.js";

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

// The insert and the counter update are one atomic statement, so no manual
// transaction is needed: a single query commits or rolls back as a unit.
export async function recordClick(
    linkId: string,
    referrer: string | null,
    userAgent: string | null,
): Promise<void> {
    //here instead of basic statements line BEGIN, INSERT, UPDATE, COMMIT we are using a single query with CTE to ensure atomicity of the operation. This is more efficient and ensures that the click count is only incremented if the click is successfully recorded.
    await pool.query(
        `WITH inserted AS (
             INSERT INTO clicks (link_id, referrer, user_agent)
             VALUES ($1, $2, $3)
             RETURNING link_id
         )
         UPDATE links
            SET click_count = click_count + 1
          WHERE id = (SELECT link_id FROM inserted)`,
        [linkId, referrer, userAgent],
    );
}
//instead of inserting row by row we are using a batch. That is we group the rows before and insert them as one SQL statement. This reduces the number of round trips to the database and improves performance. 
export async function writeClickBatch(clicks: ClickJobData[]): Promise<void> {
    if (clicks.length === 0) {
        return;
    }

    await pool.query(
        `WITH inserted AS (
             INSERT INTO clicks (link_id, referrer, user_agent, clicked_at)
             SELECT link_id, referrer, user_agent, clicked_at
               FROM UNNEST($1::bigint[], $2::text[], $3::text[], $4::timestamptz[])
                    AS t(link_id, referrer, user_agent, clicked_at)
             RETURNING link_id
         )
         UPDATE links
            SET click_count = click_count + counts.n
           FROM (
               SELECT link_id, COUNT(*) AS n
                 FROM inserted
                GROUP BY link_id
           ) AS counts
          WHERE links.id = counts.link_id`,
        [
            clicks.map((click) => click.linkId),
            clicks.map((click) => click.referrer),
            clicks.map((click) => click.userAgent),
            clicks.map((click) => new Date(click.clickedAt).toISOString()),
        ],
    );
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
