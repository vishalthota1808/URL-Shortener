import dotenv from "dotenv";
import { beforeEach, afterAll } from "vitest";

dotenv.config({ path: ".env.test", override: true }); // must run before app/pool modules are imported

const { pool } = await import("../src/db/pool.js");

beforeEach(async () => {
    await pool.query(
        "TRUNCATE clicks, links, refresh_tokens, email_verifications, password_resets, users RESTART IDENTITY CASCADE",
    );
});

afterAll(async () => {
    await pool.end();
});
