import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "../../src/app.js";
import { pool } from "../../src/db/pool.js";
import { createShortLink } from "../../src/services/links.service.js";
import { createTestUser } from "../helpers/auth.js";
import { SHORT_CODE, shortenAs, insertLinkRow } from "../helpers/links.js";

describe("POST /shorten", () => {
    it("creates a link with a generated short code", async () => {
        const user = await createTestUser();
        const originalUrl = "https://example.com/articles/123?ref=test#section";

        const response = await shortenAs(user.accessToken, { url: originalUrl });

        expect(response.status).toBe(200);
        expect(response.body.shortcode).toMatch(SHORT_CODE);
        expect(response.body.short_url.endsWith(response.body.shortcode)).toBe(true);

        const result = await pool.query(
            "SELECT short_code, original_url, expires_at, user_id FROM links WHERE short_code = $1",
            [response.body.shortcode],
        );

        expect(result.rows).toHaveLength(1);
        expect(result.rows[0].original_url).toBe(originalUrl);
        expect(result.rows[0].expires_at).toBeNull();
        expect(result.rows[0].user_id).toBe(user.userId);
    });

    it("creates a link with a custom alias", async () => {
        const user = await createTestUser();

        const response = await shortenAs(
            user.accessToken,
            { url: "https://example.com" },
            { alias: "my-link_1" },
        );

        expect(response.status).toBe(200);
        expect(response.body.alias).toBe("my-link_1");
        expect(response.body.short_url.endsWith("/my-link_1")).toBe(true);

        const result = await pool.query("SELECT short_code FROM links");

        // regression: an alias request must not also insert a generated code
        expect(result.rows).toHaveLength(1);
        expect(result.rows[0].short_code).toBe("my-link_1");
    });

    it("persists the expiry date", async () => {
        const user = await createTestUser();
        const expiry = new Date(Date.now() + 60 * 60 * 1000);

        const response = await shortenAs(
            user.accessToken,
            { url: "https://example.com" },
            { expiry: expiry.toISOString() },
        );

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
        const user = await createTestUser();
        const payload = { url: "https://example.com" };

        await shortenAs(user.accessToken, payload, { alias: "taken" });

        const response = await shortenAs(user.accessToken, payload, {
            alias: "taken",
        });

        expect(response.status).toBe(409);
        expect(response.body).toEqual({ message: "alias already taken" });
    });

    it("rejects reserved aliases regardless of case", async () => {
        const user = await createTestUser();

        const response = await shortenAs(
            user.accessToken,
            { url: "https://example.com" },
            { alias: "Admin" },
        );

        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: "Validation error" });
    });

    it("rejects malformed aliases", async () => {
        const user = await createTestUser();

        const tooShort = await shortenAs(
            user.accessToken,
            { url: "https://example.com" },
            { alias: "ab" },
        );

        const badCharacters = await shortenAs(
            user.accessToken,
            { url: "https://example.com" },
            { alias: "bad alias" },
        );

        expect(tooShort.status).toBe(400);
        expect(badCharacters.status).toBe(400);
    });

    it("rejects invalid URLs", async () => {
        const user = await createTestUser();

        const missingUrl = await shortenAs(user.accessToken, {});

        const wrongProtocol = await shortenAs(user.accessToken, {
            url: "ftp://example.com/file",
        });

        const tooLong = await shortenAs(user.accessToken, {
            url: "https://example.com/" + "a".repeat(2049),
        });

        for (const response of [missingUrl, wrongProtocol, tooLong]) {
            expect(response.status).toBe(400);
            expect(response.body).toEqual({ error: "Validation error" });
        }
    });
});

describe("custom aliases require login", () => {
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
});

describe("createShortLink code collisions", () => {
    it("gives up after MAX_ATTEMPTS collisions", async () => {
        const user = await createTestUser();
        await insertLinkRow("COLLIDE", { userId: user.userId });

        // Every generated code collides with the row above.
        let calls = 0;
        const alwaysCollide = () => {
            calls += 1;
            return "COLLIDE";
        };

        await expect(
            createShortLink("https://example.com", user.userId, undefined, alwaysCollide),
        ).rejects.toThrow("Max Attempts Reached!!");

        expect(calls).toBe(5); // MAX_ATTEMPTS from .env.test
    });
});
