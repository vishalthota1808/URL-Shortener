import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { pool } from "../src/db/pool.js";
import { createTestUser } from "./helpers/auth.js";

describe("anonymous link creation", () => {
    it("creates a generated link without a token", async () => {
        const response = await request(app)
            .post("/shorten")
            .send({ url: "https://example.com/anon" });

        expect(response.status).toBe(200);
        expect(response.body.shortcode).toMatch(/^[0-9A-Za-z]{7}$/);

        const stored = await pool.query(
            "SELECT user_id FROM links WHERE short_code = $1",
            [response.body.shortcode],
        );
        expect(stored.rows[0].user_id).toBeNull();
    });

    it("redirects an anonymous link", async () => {
        const created = await request(app)
            .post("/shorten")
            .send({ url: "https://example.com/anon-target" });

        const response = await request(app).get(`/${created.body.shortcode}`);

        expect(response.status).toBe(302);
        expect(response.headers.location).toBe("https://example.com/anon-target");
    });

    it("rejects a custom alias without a token", async () => {
        const response = await request(app)
            .post("/shorten")
            .query({ alias: "anon-alias" })
            .send({ url: "https://example.com" });

        expect(response.status).toBe(401);
        expect(response.body).toEqual({
            message: "Login required to use a custom alias",
        });
    });

    it("rejects an invalid token instead of treating it as anonymous", async () => {
        const response = await request(app)
            .post("/shorten")
            .set("Authorization", "Bearer not-a-jwt")
            .send({ url: "https://example.com" });

        expect(response.status).toBe(401);
    });

    it("does not include anonymous links in a user's list", async () => {
        await request(app).post("/shorten").send({ url: "https://example.com/anon" });

        const user = await createTestUser();
        const response = await request(app)
            .get("/links")
            .set("Authorization", `Bearer ${user.accessToken}`);

        expect(response.status).toBe(200);
        expect(response.body.links).toHaveLength(0);
    });
});
