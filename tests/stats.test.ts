import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { pool } from "../src/db/pool.js";
import { createTestUser } from "./helpers/auth.js";

async function createLink(accessToken: string, url = "https://example.com/target"): Promise<string> {
    const response = await request(app)
        .post("/shorten")
        .set("Authorization", `Bearer ${accessToken}`)
        .send({ url });

    return response.body.shortcode as string;
}

async function getLinkId(shortCode: string): Promise<string> {
    const result = await pool.query("SELECT id FROM links WHERE short_code = $1", [shortCode]);
    return result.rows[0].id as string;
}

describe("click recording", () => {
    it("records a click with its referrer and user agent, and increments the counter", async () => {
        const user = await createTestUser();
        const code = await createLink(user.accessToken);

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
        await pool.query(
            `INSERT INTO links (short_code, original_url, expires_at)
             VALUES ($1, $2, NOW() - interval '1 hour')`,
            ["expired1", "https://example.com"],
        );

        const response = await request(app).get("/expired1");

        expect(response.status).toBe(410);
        const clicks = await pool.query("SELECT COUNT(*)::int AS count FROM clicks");
        expect(clicks.rows[0].count).toBe(0);
    });
});

describe("GET /links/:id/stats", () => {
    it("requires authentication", async () => {
        const response = await request(app).get("/links/1/stats");

        expect(response.status).toBe(401);
    });

    it("rejects an invalid link id", async () => {
        const user = await createTestUser();

        const response = await request(app)
            .get("/links/not-a-number/stats")
            .set("Authorization", `Bearer ${user.accessToken}`);

        expect(response.status).toBe(400);
        expect(response.body).toEqual({ message: "Invalid link id" });
    });

    it("hides links owned by another user", async () => {
        const alice = await createTestUser();
        const bob = await createTestUser();
        const code = await createLink(alice.accessToken);
        const id = await getLinkId(code);

        const response = await request(app)
            .get(`/links/${id}/stats`)
            .set("Authorization", `Bearer ${bob.accessToken}`);

        expect(response.status).toBe(404);
        expect(response.body).toEqual({ message: "Link not found" });
    });

    it("returns the owner's click total", async () => {
        const user = await createTestUser();
        const code = await createLink(user.accessToken);
        const id = await getLinkId(code);

        await request(app).get(`/${code}`);
        await request(app).get(`/${code}`);

        const response = await request(app)
            .get(`/links/${id}/stats`)
            .set("Authorization", `Bearer ${user.accessToken}`);

        expect(response.status).toBe(200);
        expect(response.body.stats).toMatchObject({
            id,
            shortCode: code,
            originalUrl: "https://example.com/target",
            isActive: true,
            totalClicks: 2,
        });
    });
});

describe("GET /stats/overview", () => {
    it("requires authentication", async () => {
        const response = await request(app).get("/stats/overview");

        expect(response.status).toBe(401);
    });

    it("summarizes only the caller's links", async () => {
        const alice = await createTestUser();
        const bob = await createTestUser();

        const aliceCode = await createLink(alice.accessToken);
        await request(app).get(`/${aliceCode}`);
        await request(app).get(`/${aliceCode}`);

        await pool.query(
            `INSERT INTO links (short_code, original_url, user_id, expires_at)
             VALUES ($1, $2, $3, NOW() - interval '1 hour')`,
            ["expired-a", "https://alice.example.com/old", alice.userId],
        );

        const bobCode = await createLink(bob.accessToken);
        await request(app).get(`/${bobCode}`);

        const response = await request(app)
            .get("/stats/overview")
            .set("Authorization", `Bearer ${alice.accessToken}`);

        expect(response.status).toBe(200);
        expect(response.body.overview).toEqual({
            totalLinks: 2,
            activeLinks: 1,
            totalClicks: 2,
        });
    });
});

describe("deleting a link", () => {
    it("removes its clicks with it", async () => {
        const user = await createTestUser();
        const code = await createLink(user.accessToken);
        const id = await getLinkId(code);

        await request(app).get(`/${code}`);

        const deleted = await request(app)
            .delete(`/links/${id}`)
            .set("Authorization", `Bearer ${user.accessToken}`);

        expect(deleted.status).toBe(204);

        const clicks = await pool.query(
            "SELECT COUNT(*)::int AS count FROM clicks WHERE link_id = $1",
            [id],
        );
        expect(clicks.rows[0].count).toBe(0);
    });
});
