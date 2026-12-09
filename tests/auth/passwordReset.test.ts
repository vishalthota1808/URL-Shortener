import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { setEmailSender, type EmailMessage } from "../src/lib/email/sender.js";
import { createTestUser, registerUser } from "./helpers/auth.js";
import { tokenFromEmail } from "./helpers/email.js";

// Simple in-memory inbox: during tests the app "sends" here instead of logging.
const inbox: EmailMessage[] = [];
setEmailSender({
    async send(message) {
        inbox.push(message);
    },
});

beforeEach(() => {
    inbox.length = 0;
});

describe("POST /auth/forgot-password", () => {
    it("emails a reset link to a verified user", async () => {
        const user = await createTestUser();
        inbox.length = 0; // ignore the verification email from registration

        const response = await request(app)
            .post("/auth/forgot-password")
            .send({ email: user.email });

        expect(response.status).toBe(200);
        expect(inbox).toHaveLength(1);
        expect(inbox[0]!.subject).toBe("Reset your password");
        expect(tokenFromEmail(inbox[0]!)).toMatch(/^[0-9a-f]{64}$/);
    });

    it("responds identically for unknown and unverified emails without sending mail", async () => {
        const unverified = await registerUser();
        inbox.length = 0; // ignore the verification email from registration

        const unknown = await request(app)
            .post("/auth/forgot-password")
            .send({ email: "ghost@example.com" });
        const notVerified = await request(app)
            .post("/auth/forgot-password")
            .send({ email: unverified.email });

        expect(unknown.status).toBe(200);
        expect(notVerified.status).toBe(200);
        expect(unknown.body).toEqual(notVerified.body);
        expect(inbox).toHaveLength(0);
    });
});

describe("POST /auth/reset-password", () => {
    it("changes the password, revokes sessions, and is single-use", async () => {
        const user = await createTestUser();
        inbox.length = 0; // ignore the verification email from registration

        await request(app)
            .post("/auth/forgot-password")
            .send({ email: user.email });
        const token = tokenFromEmail(inbox[0]!);

        const reset = await request(app)
            .post("/auth/reset-password")
            .send({ token, newPassword: "newpassword123" });
        expect(reset.status).toBe(200);

        // Old password no longer works; new one does.
        const oldLogin = await request(app)
            .post("/auth/login")
            .send({ email: user.email, password: user.password });
        expect(oldLogin.status).toBe(401);

        const newLogin = await request(app)
            .post("/auth/login")
            .send({ email: user.email, password: "newpassword123" });
        expect(newLogin.status).toBe(200);

        // The refresh token issued before the reset is revoked.
        const refresh = await request(app)
            .post("/auth/refresh")
            .send({ refreshToken: user.refreshToken });
        expect(refresh.status).toBe(401);

        // The reset token cannot be reused.
        const reuse = await request(app)
            .post("/auth/reset-password")
            .send({ token, newPassword: "another123" });
        expect(reuse.status).toBe(400);
    });

    it("rejects invalid tokens and weak passwords", async () => {
        const invalid = await request(app)
            .post("/auth/reset-password")
            .send({ token: "nope", newPassword: "password123" });
        expect(invalid.status).toBe(400);

        const weak = await request(app)
            .post("/auth/reset-password")
            .send({ token: "nope", newPassword: "short" });
        expect(weak.status).toBe(400);
    });
});
