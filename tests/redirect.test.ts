import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { pool } from "../src/db/pool.js";

describe("GET /:code", () => {
    it("redirects a generated short code to the original URL", async () => {
        const originalUrl = "https://example.com/target";

        const shortened = await request(app)
            .post("/shorten")
            .send({ url: originalUrl });

        const response = await request(app).get(`/${shortened.body.shortcode}`);

        expect(response.status).toBe(302);
        expect(response.headers.location).toBe(originalUrl);
    });

    it("redirects a custom alias", async () => {
        await request(app)
            .post("/shorten")
            .query({ alias: "my-alias" })
            .send({ url: "https://example.com/aliased" });

        const response = await request(app).get("/my-alias");

        expect(response.status).toBe(302);
        expect(response.headers.location).toBe("https://example.com/aliased");
    });

    it("returns 404 for an unknown code", async () => {
        const response = await request(app).get("/does-not-exist");

        expect(response.status).toBe(404);
        expect(response.body).toEqual({
            message: "No Corresponding URL exists",
        });
    });

    it("returns 410 for an expired link", async () => {
        await pool.query(
            `INSERT INTO links (short_code, original_url, expires_at)
             VALUES ($1, $2, NOW() - interval '1 hour')`,
            ["expired1", "https://example.com"],
        );

        const response = await request(app).get("/expired1");

        expect(response.status).toBe(410);
        expect(response.body).toEqual({ message: "URL expired" });
        expect(response.headers.location).toBeUndefined();
    });
});
