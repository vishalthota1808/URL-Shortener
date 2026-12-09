import dotenv from "dotenv";
import { beforeEach, afterAll } from "vitest";

dotenv.config({ path: ".env.test", override: true }); // must run before app/pool modules are imported

// Tests use the synchronous click path: no worker runs during the suite.
process.env.CLICK_QUEUE_ENABLED = "false";

const { pool } = await import("../src/db/pool.js");
const { redis } = await import("../src/lib/cache.js");
//here most importantly we are using a separate index for testing in Redis, so that the test data does not interfere with the production data. By changing the redis url path to use a different database index (e.g., 1 instead of 0), we ensure that the test data is isolated from the production data. 

// With the offline queue disabled, commands issued before the socket is ready
// would reject, so wait once for the connection (tests require Redis running).
if (redis.status !== "ready") {
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
            () => reject(new Error("Redis not ready (is it running?)")),
            3000,
        );
        redis.once("ready", () => {
            clearTimeout(timer);
            resolve();
        });
    });
}

beforeEach(async () => {
    await pool.query(
        "TRUNCATE clicks, links, refresh_tokens, email_verifications, password_resets, users RESTART IDENTITY CASCADE",
    );
    await redis.flushdb(); // clears ONLY the test DB index
});

afterAll(async () => {
    await pool.end();
    await redis.quit();
});
