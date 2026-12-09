import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "../../src/app.js";
import { pool } from "../../src/db/pool.js";
import { createTestUser } from "../helpers/auth.js";
import { SHORT_CODE, getLinkId } from "../helpers/links.js";

describe("link ownership", () => {
    it("creates anonymously, stores no owner, and keeps the link out of a user's list", async () => {
        const created = await request(app)
            .post("/shorten")
            .send({ url: "https://example.com/anon" });

        expect(created.status).toBe(200);
        expect(created.body.shortcode).toMatch(SHORT_CODE);

        const stored = await pool.query(
            "SELECT user_id FROM links WHERE short_code = $1",
            [created.body.shortcode],
        );
        expect(stored.rows[0].user_id).toBeNull();

        // Listing links requires auth ...
        const anonymousList = await request(app).get("/links");
        expect(anonymousList.status).toBe(401);

        // ... and an authenticated user still cannot see anonymous links.
        const user = await createTestUser();
        const list = await request(app)
            .get("/links")
            .set("Authorization", `Bearer ${user.accessToken}`);

        expect(list.status).toBe(200);
        expect(list.body.links).toHaveLength(0);
    });

    it("records the owner and lists only that user's links", async () => {
        const alice = await createTestUser();
        const bob = await createTestUser();

        await request(app)
            .post("/shorten")
            .set("Authorization", `Bearer ${alice.accessToken}`)
            .send({ url: "https://alice.example.com" });

        await request(app)
            .post("/shorten")
            .set("Authorization", `Bearer ${bob.accessToken}`)
            .send({ url: "https://bob.example.com" });

        const stored = await pool.query(
            "SELECT user_id FROM links WHERE original_url = $1",
            ["https://alice.example.com"],
        );
        expect(stored.rows[0].user_id).toBe(alice.userId);

        const aliceLinks = await request(app)
            .get("/links")
            .set("Authorization", `Bearer ${alice.accessToken}`);

        expect(aliceLinks.status).toBe(200);
        expect(aliceLinks.body.links).toHaveLength(1);
        expect(aliceLinks.body.links[0].originalUrl).toBe("https://alice.example.com");
    });

    it("only lets the owner delete a link", async () => {
        const alice = await createTestUser();
        const bob = await createTestUser();

        const created = await request(app)
            .post("/shorten")
            .set("Authorization", `Bearer ${alice.accessToken}`)
            .send({ url: "https://alice.example.com" });

        const id = await getLinkId(created.body.shortcode);

        const bobDelete = await request(app)
            .delete(`/links/${id}`)
            .set("Authorization", `Bearer ${bob.accessToken}`);
        expect(bobDelete.status).toBe(404);

        const stillThere = await pool.query("SELECT 1 FROM links WHERE id = $1", [id]);
        expect(stillThere.rowCount).toBe(1);

        const aliceDelete = await request(app)
            .delete(`/links/${id}`)
            .set("Authorization", `Bearer ${alice.accessToken}`);
        expect(aliceDelete.status).toBe(204);

        const gone = await pool.query("SELECT 1 FROM links WHERE id = $1", [id]);
        expect(gone.rowCount).toBe(0);
    });

    it("rejects an invalid link id", async () => {
        const user = await createTestUser();

        const response = await request(app)
            .delete("/links/not-a-number")
            .set("Authorization", `Bearer ${user.accessToken}`);

        expect(response.status).toBe(400);
    });
});
