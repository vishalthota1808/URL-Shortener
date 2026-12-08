import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { pool } from "../src/db/pool.js";
import { createTestUser } from "./helpers/auth.js";

async function shorten(accessToken: string, url: string): Promise<string> {
    const response = await request(app)
        .post("/shorten")
        .set("Authorization", `Bearer ${accessToken}`)
        .send({ url });
    return response.body.shortcode as string;
}

describe("redirect caching", () => {
    it("serves later redirects from the cache, not Postgres", async () => {
        const user = await createTestUser();
        const code = await shorten(user.accessToken, "https://example.com/first");

        // Changing the row directly would be visible if the redirect re-queried
        // Postgres; a cached hit must still return the original URL.
        await pool.query("UPDATE links SET original_url = $1 WHERE short_code = $2", [
            "https://example.com/second",
            code,
        ]);

        const response = await request(app).get(`/${code}`);

        expect(response.status).toBe(302);
        expect(response.headers.location).toBe("https://example.com/first");
    });

    it("lets a newly created alias replace a cached not-found entry", async () => {
        const user = await createTestUser();

        const miss = await request(app).get("/brand-new");
        expect(miss.status).toBe(404);

        const created = await request(app)
            .post("/shorten")
            .set("Authorization", `Bearer ${user.accessToken}`)
            .query({ alias: "brand-new" })
            .send({ url: "https://example.com/new" });
        expect(created.status).toBe(200);

        const response = await request(app).get("/brand-new");
        expect(response.status).toBe(302);
        expect(response.headers.location).toBe("https://example.com/new");
    });

    it("invalidates the cached redirect when a link is deleted", async () => {
        const user = await createTestUser();
        const code = await shorten(user.accessToken, "https://example.com/gone");

        const link = await pool.query("SELECT id FROM links WHERE short_code = $1", [code]);
        const id = link.rows[0].id as string;

        // Warm the cache first.
        const warm = await request(app).get(`/${code}`);
        expect(warm.status).toBe(302);

        const deleted = await request(app)
            .delete(`/links/${id}`)
            .set("Authorization", `Bearer ${user.accessToken}`);
        expect(deleted.status).toBe(204);

        const response = await request(app).get(`/${code}`);
        expect(response.status).toBe(404);
    });
});
