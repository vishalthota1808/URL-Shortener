import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { setEmailSender, type EmailMessage } from "../src/lib/email/sender.js";
import { registerUser } from "./helpers/auth.js";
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

describe("email verification", () => {
    it("blocks login until the email is verified, then allows it", async () => {
        const { email, password } = await registerUser();

        expect(inbox).toHaveLength(1);
        expect(inbox[0]!.subject).toBe("Verify your email");

        const blocked = await request(app)
            .post("/auth/login")
            .send({ email, password });
        expect(blocked.status).toBe(403);
        expect(blocked.body).toEqual({ message: "Email not verified" });

        const token = tokenFromEmail(inbox[0]!);
        const verified = await request(app)
            .get("/auth/verify-email")
            .query({ token });
        expect(verified.status).toBe(200);

        const login = await request(app)
            .post("/auth/login")
            .send({ email, password });
        expect(login.status).toBe(200);
        expect(typeof login.body.accessToken).toBe("string");
    });

    it("rejects an unknown or already used token", async () => {
        const unknown = await request(app)
            .get("/auth/verify-email")
            .query({ token: "deadbeef" });
        expect(unknown.status).toBe(400);

        await registerUser();
        const token = tokenFromEmail(inbox[0]!);

        const first = await request(app)
            .get("/auth/verify-email")
            .query({ token });
        expect(first.status).toBe(200);

        const reuse = await request(app)
            .get("/auth/verify-email")
            .query({ token });
        expect(reuse.status).toBe(400);
    });
});
