import { describe, it, expect } from "vitest";
import { pool } from "../../src/db/pool.js";
import type { ClickJobData } from "../../src/lib/clickQueue.js";
import { writeClickBatch } from "../../src/services/stats.service.js";
import { insertLinkRow } from "../helpers/links.js";

function click(
    linkId: string,
    overrides: Partial<ClickJobData> = {},
): ClickJobData {
    return {
        linkId,
        referrer: null,
        userAgent: null,
        clickedAt: Date.now(),
        ...overrides,
    };
}

describe("writeClickBatch", () => {
    it("writes every click and increments each link once", async () => {
        const linkA = await insertLinkRow("batch-a");
        const linkB = await insertLinkRow("batch-b");

        await writeClickBatch([
            click(linkA, {
                referrer: "https://a.example",
                userAgent: "ua-a",
                clickedAt: Date.parse("2026-01-01T10:00:00.000Z"),
            }),
            click(linkA, { clickedAt: Date.parse("2026-01-01T10:00:01.000Z") }),
            click(linkA, { clickedAt: Date.parse("2026-01-01T10:00:02.000Z") }),
            click(linkB, { referrer: "https://b.example", userAgent: "ua-b" }),
            click(linkB),
        ]);

        const rowsA = await pool.query(
            `SELECT referrer, user_agent, clicked_at
               FROM clicks
              WHERE link_id = $1
              ORDER BY clicked_at`,
            [linkA],
        );
        expect(rowsA.rowCount).toBe(3);
        expect(rowsA.rows[0].referrer).toBe("https://a.example");
        expect(rowsA.rows[0].user_agent).toBe("ua-a");
        expect(rowsA.rows[0].clicked_at.toISOString()).toBe(
            "2026-01-01T10:00:00.000Z",
        );
        expect(rowsA.rows[1].clicked_at.toISOString()).toBe(
            "2026-01-01T10:00:01.000Z",
        );
        expect(rowsA.rows[1].referrer).toBeNull();

        const countsA = await pool.query(
            "SELECT click_count FROM links WHERE id = $1",
            [linkA],
        );
        const countsB = await pool.query(
            "SELECT click_count FROM links WHERE id = $1",
            [linkB],
        );
        expect(Number(countsA.rows[0].click_count)).toBe(3);
        expect(Number(countsB.rows[0].click_count)).toBe(2);

        const total = await pool.query(
            "SELECT COUNT(*)::int AS count FROM clicks",
        );
        expect(total.rows[0].count).toBe(5);
    });

    it("does nothing for an empty batch", async () => {
        const linkId = await insertLinkRow("batch-empty");

        await writeClickBatch([]);

        const clicks = await pool.query(
            "SELECT COUNT(*)::int AS count FROM clicks",
        );
        expect(clicks.rows[0].count).toBe(0);

        const link = await pool.query(
            "SELECT click_count FROM links WHERE id = $1",
            [linkId],
        );
        expect(Number(link.rows[0].click_count)).toBe(0);
    });
});
