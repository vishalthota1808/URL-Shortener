import request from "supertest";
import { app } from "../../src/app.js";
import { pool } from "../../src/db/pool.js";

let counter = 0;

export interface TestUser {
    userId: string;
    name: string;
    email: string;
    password: string;
    accessToken: string;
    refreshToken: string;
}

export interface RegisteredUser {
    email: string;
    password: string;
    name: string;
    response: request.Response;
}

export async function registerUser(
    overrides: Partial<{ name: string; email: string; password: string }> = {},
): Promise<RegisteredUser> {
    counter += 1;
    const name = overrides.name ?? `User ${counter}`;
    const email = overrides.email ?? `user${counter}@example.com`;
    const password = overrides.password ?? "password123";

    const response = await request(app).post("/auth/register").send({ name, email, password });

    return { name, email, password, response };
}

// Registers, marks the email verified (bypassing the email round-trip for tests),
// then logs in to return usable tokens.
export async function createTestUser(): Promise<TestUser> {
    const { name, email, password, response } = await registerUser();
    if (response.status !== 201) {
        throw new Error(`Test user registration failed: ${response.status} ${JSON.stringify(response.body)}`);
    }

    await pool.query(`UPDATE users SET is_email_verified = TRUE WHERE email = $1`, [email]);

    const login = await request(app).post("/auth/login").send({ email, password });
    if (login.status !== 200) {
        throw new Error(`Test user login failed: ${login.status} ${JSON.stringify(login.body)}`);
    }

    return {
        userId: response.body.data.id,
        name,
        email,
        password,
        accessToken: login.body.accessToken,
        refreshToken: login.body.refreshToken,
    };
}
