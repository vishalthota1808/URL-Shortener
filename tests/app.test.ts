import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";

describe("unknown routes", () => {
    it("returns 404 for a route that does not exist", async () => {
        const response = await request(app).post("/not-a-real-route");

        expect(response.status).toBe(404);
        expect(response.body).toEqual({ error: "404 Not found" });
    });
});

describe("invalid json", () => {
    it("returns 400 when the body is not valid JSON", async () => {
        const response = await request(app)
            .post("/shorten")
            .set("Content-Type", "application/json")
            .send('{"url":');

        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: "Invalid json" });
    });
});
