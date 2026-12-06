import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { createTestUser, registerUser } from "./helpers/auth.js";

describe("POST /auth/register", () => {
    it("creates a user and never returns the password hash", async () => {
        const { response, email } = await registerUser();

        expect(response.status).toBe(201);
        expect(response.body.data.email).toBe(email);
        expect(response.body.data).not.toHaveProperty("password_hash");
    });

    it("rejects a duplicate email with 409", async () => {
        const { email } = await registerUser();

        const response = await request(app)
            .post("/auth/register")
            .send({ name: "Other", email, password: "password123" });

        expect(response.status).toBe(409);
        expect(response.body).toEqual({ error: "Email already registered" });
    });

    it("rejects invalid input", async () => {
        const badEmail = await request(app)
            .post("/auth/register")
            .send({ name: "A", email: "not-an-email", password: "password123" });

        const shortPassword = await request(app)
            .post("/auth/register")
            .send({ name: "A", email: "a@example.com", password: "short" });

        expect(badEmail.status).toBe(400);
        expect(shortPassword.status).toBe(400);
    });
});

describe("POST /auth/login", () => {
    it("returns access and refresh tokens", async () => {
        const user = await createTestUser();

        const response = await request(app)
            .post("/auth/login")
            .send({ email: user.email, password: user.password });

        expect(response.status).toBe(200);
        expect(typeof response.body.accessToken).toBe("string");
        expect(typeof response.body.refreshToken).toBe("string");
        expect(response.body.user).toEqual({ id: user.userId, email: user.email });
    });

    it("rejects a wrong password and an unknown email identically", async () => {
        const user = await createTestUser();

        const wrongPassword = await request(app)
            .post("/auth/login")
            .send({ email: user.email, password: "wrong-password" });

        const unknownEmail = await request(app)
            .post("/auth/login")
            .send({ email: "nobody@example.com", password: "password123" });

        expect(wrongPassword.status).toBe(401);
        expect(unknownEmail.status).toBe(401);
        expect(wrongPassword.body).toEqual(unknownEmail.body);
    });
});

describe("GET /auth/me", () => {
    it("returns the user id for a valid access token", async () => {
        const user = await createTestUser();

        const response = await request(app)
            .get("/auth/me")
            .set("Authorization", `Bearer ${user.accessToken}`);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ userId: user.userId });
    });

    it("rejects missing, malformed, and invalid tokens", async () => {
        const missing = await request(app).get("/auth/me");
        const malformed = await request(app)
            .get("/auth/me")
            .set("Authorization", "Token abc");
        const invalid = await request(app)
            .get("/auth/me")
            .set("Authorization", "Bearer not-a-jwt");

        expect(missing.status).toBe(401);
        expect(malformed.status).toBe(401);
        expect(invalid.status).toBe(401);
    });
});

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
