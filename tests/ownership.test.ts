import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { pool } from "../src/db/pool.js";
import { createTestUser } from "./helpers/auth.js";

describe("link ownership", () => {
    it("allows anonymous creation but still requires auth to manage", async () => {
        const create = await request(app)
            .post("/shorten")
            .send({ url: "https://example.com" });

        const stored = await pool.query(
            "SELECT user_id FROM links WHERE short_code = $1",
            [create.body.shortcode],
        );

        const list = await request(app).get("/links");

        expect(create.status).toBe(200);
        expect(create.body.shortcode).toMatch(/^[0-9A-Za-z]{7}$/);
        expect(stored.rows[0].user_id).toBeNull();
        expect(list.status).toBe(401);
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

        const stored = await pool.query(
            "SELECT id FROM links WHERE short_code = $1",
            [created.body.shortcode],
        );
        const id = stored.rows[0].id;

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
