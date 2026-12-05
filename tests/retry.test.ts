import { describe, it, expect, vi } from "vitest";
import { pool } from "../src/db/pool.js";
import { createShortLink } from "../src/services/links.service.js";

describe("createShortLink code collisions", () => {
    it("gives up after MAX_ATTEMPTS collisions", async () => {
        await pool.query(
            "INSERT INTO links (short_code, original_url) VALUES ($1, $2)",
            ["COLLIDE", "https://existing.com"],
        );

        // every generated code collides with the row above
        const generateCode = vi.fn().mockReturnValue("COLLIDE");

        await expect(
            createShortLink("https://example.com", undefined, generateCode),
        ).rejects.toThrow("Max Attempts Reached!!");

        expect(generateCode).toHaveBeenCalledTimes(5); // MAX_ATTEMPTS from .env.test
    });
});
