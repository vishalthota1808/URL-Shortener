import { describe, it, expect } from "vitest";
import { pool } from "../src/db/pool.js";
import { createShortLink } from "../src/services/links.service.js";

describe("createShortLink code collisions", () => {
    it("gives up after MAX_ATTEMPTS collisions", async () => {
        const user = await pool.query(
            `INSERT INTO users (name, email, password_hash)
             VALUES ($1, $2, $3)
             RETURNING id`,
            ["Retry User", "retry@example.com", "unused-password-hash"],
        );
        const userId = user.rows[0].id;

        await pool.query(
            "INSERT INTO links (short_code, original_url, user_id) VALUES ($1, $2, $3)",
            ["COLLIDE", "https://existing.com", userId],
        );

        // every generated code collides with the row above
        let calls = 0;
        const alwaysCollide = () => {
            calls += 1;
            return "COLLIDE";
        };

        await expect(
            createShortLink("https://example.com", userId, undefined, alwaysCollide),
        ).rejects.toThrow("Max Attempts Reached!!");

        expect(calls).toBe(5); // MAX_ATTEMPTS from .env.test
    });
});
