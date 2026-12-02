import { describe, it, expect, vi } from "vitest";
import request from "supertest";

vi.mock("../src/utilities/codeGenerator.js", () => ({
    codeGenerate: vi.fn(),
}));

import { app } from "../src/app.js";
import { codeGenerate } from "../src/utilities/codeGenerator.js";
import { pool } from "../src/db/pool.js";

describe("POST /shorten code collisions", () => {
    it("gives up after MAX_ATTEMPTS collisions", async () => {
        await pool.query(
            "INSERT INTO links (short_code, original_url) VALUES ($1, $2)",
            ["COLLIDE", "https://existing.com"],
        );

        // every generated code collides with the row above
        vi.mocked(codeGenerate).mockReturnValue("COLLIDE");

        const response = await request(app)
            .post("/shorten")
            .send({ url: "https://example.com" });

        expect(response.status).toBe(500);
        expect(response.body).toEqual({ error: "Max Attempts Reached!!" });
        expect(codeGenerate).toHaveBeenCalledTimes(5); // MAX_ATTEMPTS from .env.test
    });
});
