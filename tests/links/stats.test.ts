import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "../../src/app.js";
import { pool } from "../../src/db/pool.js";
import { createTestUser } from "../helpers/auth.js";
import { createLinkAs, getLinkId, insertExpiredLink } from "../helpers/links.js";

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
        const code = await createLinkAs(alice.accessToken);
        const id = await getLinkId(code);

        const response = await request(app)
            .get(`/links/${id}/stats`)
            .set("Authorization", `Bearer ${bob.accessToken}`);

        expect(response.status).toBe(404);
        expect(response.body).toEqual({ message: "Link not found" });
    });

    it("returns the owner's click total", async () => {
        const user = await createTestUser();
        const code = await createLinkAs(user.accessToken);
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

        const aliceCode = await createLinkAs(alice.accessToken);
        await request(app).get(`/${aliceCode}`);
        await request(app).get(`/${aliceCode}`);

        await insertExpiredLink("expired-a", alice.userId);

        const bobCode = await createLinkAs(bob.accessToken);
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
        const code = await createLinkAs(user.accessToken);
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
