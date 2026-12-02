import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { pool } from "../src/db/pool.js";

const SHORT_CODE = /^[0-9A-Za-z]{7}$/;

describe("POST /shorten", () => {
    it("creates a link with a generated short code", async () => {
        const originalUrl = "https://example.com/articles/123?ref=test#section";

        const response = await request(app)
            .post("/shorten")
            .send({ url: originalUrl });

        expect(response.status).toBe(200);
        expect(response.body.shortcode).toMatch(SHORT_CODE);
        expect(response.body.short_url.endsWith(response.body.shortcode)).toBe(true);

        const result = await pool.query(
            "SELECT short_code, original_url, expires_at FROM links WHERE short_code = $1",
            [response.body.shortcode],
        );

        expect(result.rows).toHaveLength(1);
        expect(result.rows[0].original_url).toBe(originalUrl);
        expect(result.rows[0].expires_at).toBeNull();
    });

    it("creates a link with a custom alias", async () => {
        const response = await request(app)
            .post("/shorten")
            .query({ alias: "my-link_1" })
            .send({ url: "https://example.com" });

        expect(response.status).toBe(200);
        expect(response.body.alias).toBe("my-link_1");
        expect(response.body.short_url.endsWith("/my-link_1")).toBe(true);

        const result = await pool.query("SELECT short_code FROM links");

        // regression: an alias request must not also insert a generated code
        expect(result.rows).toHaveLength(1);
        expect(result.rows[0].short_code).toBe("my-link_1");
    });

    it("persists the expiry date", async () => {
        const expiry = new Date(Date.now() + 60 * 60 * 1000);

        const response = await request(app)
            .post("/shorten")
            .query({ expiry: expiry.toISOString() })
            .send({ url: "https://example.com" });

        expect(response.status).toBe(200);

        const result = await pool.query(
            "SELECT expires_at FROM links WHERE short_code = $1",
            [response.body.shortcode],
        );

        expect(result.rows).toHaveLength(1);
        expect(result.rows[0].expires_at).not.toBeNull();
        expect(new Date(result.rows[0].expires_at).getTime()).toBe(expiry.getTime());
    });

    it("returns 409 when the alias is already taken", async () => {
        const payload = { url: "https://example.com" };

        await request(app).post("/shorten").query({ alias: "taken" }).send(payload);

        const response = await request(app)
            .post("/shorten")
            .query({ alias: "taken" })
            .send(payload);

        expect(response.status).toBe(409);
        expect(response.body).toEqual({ message: "alias already taken" });
    });

    it("rejects reserved aliases regardless of case", async () => {
        const response = await request(app)
            .post("/shorten")
            .query({ alias: "Admin" })
            .send({ url: "https://example.com" });

        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: "Validation error" });
    });

    it("rejects malformed aliases", async () => {
        const tooShort = await request(app)
            .post("/shorten")
            .query({ alias: "ab" })
            .send({ url: "https://example.com" });

        const badCharacters = await request(app)
            .post("/shorten")
            .query({ alias: "bad alias" })
            .send({ url: "https://example.com" });

        expect(tooShort.status).toBe(400);
        expect(badCharacters.status).toBe(400);
    });

    it("rejects invalid URLs", async () => {
        const missingUrl = await request(app).post("/shorten").send({});

        const wrongProtocol = await request(app)
            .post("/shorten")
            .send({ url: "ftp://example.com/file" });

        const tooLong = await request(app)
            .post("/shorten")
            .send({ url: "https://example.com/" + "a".repeat(2049) });

        for (const response of [missingUrl, wrongProtocol, tooLong]) {
            expect(response.status).toBe(400);
            expect(response.body).toEqual({ error: "Validation error" });
        }
    });
});
