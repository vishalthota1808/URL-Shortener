import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "../../src/app.js";
import { createTestUser } from "../helpers/auth.js";

describe("POST /auth/refresh", () => {
    it("rotates the refresh token and rejects reuse of the old one", async () => {
        const user = await createTestUser();

        const refreshed = await request(app)
            .post("/auth/refresh")
            .send({ refreshToken: user.refreshToken });

        expect(refreshed.status).toBe(200);
        expect(refreshed.body.refreshToken).not.toBe(user.refreshToken);
        expect(typeof refreshed.body.accessToken).toBe("string");

        const reused = await request(app)
            .post("/auth/refresh")
            .send({ refreshToken: user.refreshToken });

        expect(reused.status).toBe(401);

        const nextRefresh = await request(app)
            .post("/auth/refresh")
            .send({ refreshToken: refreshed.body.refreshToken });

        expect(nextRefresh.status).toBe(200);
    });

    it("requires a refresh token", async () => {
        const response = await request(app).post("/auth/refresh").send({});

        expect(response.status).toBe(400);
    });
});

describe("POST /auth/logout", () => {
    it("revokes the refresh token", async () => {
        const user = await createTestUser();

        const logout = await request(app)
            .post("/auth/logout")
            .send({ refreshToken: user.refreshToken });

        expect(logout.status).toBe(200);

        const refresh = await request(app)
            .post("/auth/refresh")
            .send({ refreshToken: user.refreshToken });

        expect(refresh.status).toBe(401);
    });

    it("requires a refresh token", async () => {
        const response = await request(app).post("/auth/logout").send({});

        expect(response.status).toBe(400);
    });
});
