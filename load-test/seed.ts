// Seeds a verified user and one owned link, then logs in to obtain an access
// token. Writes ACCESS_TOKEN and LINK_ID to load-test/.env.seed for run.sh.

import * as argon2 from "argon2";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { config } from "../src/config.js";
import { pool } from "../src/db/pool.js";

const BASE_URL = `http://localhost:${config.port}`;
const EMAIL = "loadtest@example.com";
const PASSWORD = "password123";

async function main(): Promise<void> {
    const passwordHash = await argon2.hash(PASSWORD);

    const user = await pool.query(
        `INSERT INTO users (name, email, password_hash, is_email_verified)
         VALUES ($1, $2, $3, TRUE)
         RETURNING id`,
        ["Load Test", EMAIL, passwordHash],
    );
    const userId = user.rows[0].id as string;

    const link = await pool.query(
        `INSERT INTO links (short_code, original_url, user_id)
         VALUES ($1, $2, $3)
         RETURNING id`,
        ["lt-owned", "https://example.com/owned", userId],
    );
    const linkId = link.rows[0].id as string;

    const login = await fetch(`${BASE_URL}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
    if (!login.ok) {
        throw new Error(`login failed: ${login.status} ${await login.text()}`);
    }

    const body = (await login.json()) as { accessToken: string };
    const outPath = fileURLToPath(new URL("./.env.seed", import.meta.url));
    writeFileSync(outPath, `ACCESS_TOKEN=${body.accessToken}\nLINK_ID=${linkId}\n`);

    console.log(`seeded user ${userId} and link ${linkId}`);
}

try {
    await main();
} catch (error) {
    console.error(error);
    process.exitCode = 1;
} finally {
    await pool.end();
}
