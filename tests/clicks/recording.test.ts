import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "../../src/app.js";
import { pool } from "../../src/db/pool.js";
import { createTestUser } from "../helpers/auth.js";
import { createLinkAs, insertExpiredLink } from "../helpers/links.js";

describe("click recording", () => {
    it("records a click with its referrer and user agent, and increments the counter", async () => {
        const user = await createTestUser();
        const code = await createLinkAs(user.accessToken);

        const response = await request(app)
            .get(`/${code}`)
            .set("Referer", "https://google.com")
            .set("User-Agent", "vitest-agent");

        expect(response.status).toBe(302);

        const link = await pool.query(
            "SELECT id, click_count FROM links WHERE short_code = $1",
            [code],
        );
        const clicks = await pool.query(
            "SELECT link_id, referrer, user_agent FROM clicks WHERE link_id = $1",
            [link.rows[0].id],
        );

        expect(clicks.rowCount).toBe(1);
        expect(clicks.rows[0].referrer).toBe("https://google.com");
        expect(clicks.rows[0].user_agent).toBe("vitest-agent");
        expect(Number(link.rows[0].click_count)).toBe(1);
    });

    it("does not record clicks for unknown codes", async () => {
        await request(app).get("/does-not-exist");

        const clicks = await pool.query("SELECT COUNT(*)::int AS count FROM clicks");
        expect(clicks.rows[0].count).toBe(0);
    });

    it("does not record clicks for expired links", async () => {
        await insertExpiredLink("expired1");

        const response = await request(app).get("/expired1");

        expect(response.status).toBe(410);
        const clicks = await pool.query("SELECT COUNT(*)::int AS count FROM clicks");
        expect(clicks.rows[0].count).toBe(0);
    });
});
