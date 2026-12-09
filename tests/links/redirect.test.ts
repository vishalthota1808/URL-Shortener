import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "../../src/app.js";
import { pool } from "../../src/db/pool.js";
import { createTestUser } from "../helpers/auth.js";
import {
    createLinkAs,
    getLinkId,
    insertExpiredLink,
    shortenAs,
} from "../helpers/links.js";

describe("GET /:code", () => {
    it("redirects a generated short code to the original URL", async () => {
        const user = await createTestUser();
        const originalUrl = "https://example.com/target";

        const code = await createLinkAs(user.accessToken, originalUrl);
        const response = await request(app).get(`/${code}`);

        expect(response.status).toBe(302);
        expect(response.headers.location).toBe(originalUrl);
    });

    it("redirects a custom alias", async () => {
        const user = await createTestUser();

        await shortenAs(
            user.accessToken,
            { url: "https://example.com/aliased" },
            { alias: "my-alias" },
        );

        const response = await request(app).get("/my-alias");

        expect(response.status).toBe(302);
        expect(response.headers.location).toBe("https://example.com/aliased");
    });

    it("redirects an anonymous link", async () => {
        const created = await request(app)
            .post("/shorten")
            .send({ url: "https://example.com/anon-target" });

        const response = await request(app).get(`/${created.body.shortcode}`);

        expect(response.status).toBe(302);
        expect(response.headers.location).toBe("https://example.com/anon-target");
    });

    it("returns 404 for an unknown code", async () => {
        const response = await request(app).get("/does-not-exist");

        expect(response.status).toBe(404);
        expect(response.body).toEqual({
            message: "No Corresponding URL exists",
        });
    });

    it("returns 410 for an expired link", async () => {
        await insertExpiredLink("expired1");

        const response = await request(app).get("/expired1");

        expect(response.status).toBe(410);
        expect(response.body).toEqual({ message: "URL expired" });
        expect(response.headers.location).toBeUndefined();
    });
});

describe("redirect caching", () => {
    it("serves later redirects from the cache, not Postgres", async () => {
        const user = await createTestUser();
        const code = await createLinkAs(user.accessToken, "https://example.com/first");

        // Changing the row directly would be visible if the redirect re-queried
        // Postgres; a cached hit must still return the original URL.
        await pool.query(
            "UPDATE links SET original_url = $1 WHERE short_code = $2",
            ["https://example.com/second", code],
        );

        const response = await request(app).get(`/${code}`);

        expect(response.status).toBe(302);
        expect(response.headers.location).toBe("https://example.com/first");
    });

    it("lets a newly created alias replace a cached not-found entry", async () => {
        const user = await createTestUser();

        const miss = await request(app).get("/brand-new");
        expect(miss.status).toBe(404);

        const created = await shortenAs(
            user.accessToken,
            { url: "https://example.com/new" },
            { alias: "brand-new" },
        );
        expect(created.status).toBe(200);

        const response = await request(app).get("/brand-new");
        expect(response.status).toBe(302);
        expect(response.headers.location).toBe("https://example.com/new");
    });

    it("invalidates the cached redirect when a link is deleted", async () => {
        const user = await createTestUser();
        const code = await createLinkAs(user.accessToken, "https://example.com/gone");
        const id = await getLinkId(code);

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
