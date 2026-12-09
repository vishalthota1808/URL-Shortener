import { app } from "./app.js";
import { config } from "./config.js";
import { createEmailSender } from "./lib/email/factory.js";
import { setEmailSender } from "./lib/email/sender.js";
import { redis } from "./lib/cache.js";
import { closeClickQueue, waitForClickQueue } from "./lib/clickQueue.js";
import { pool } from "./db/pool.js";

setEmailSender(createEmailSender());

// Open the click-queue connection up front so the first redirect does not race
// it. This is deliberately not awaited: Redis is optional, and a failure just
// leaves the fail-fast guard (and the Postgres fallback) in charge.
if (config.clickQueue.enabled) {
    void waitForClickQueue().catch((error: unknown) => {
        console.error("Click queue not ready at startup:", error);
    });
}

const server = app.listen(config.port, () => {
    console.log(`Server is running at http://localhost:${config.port}`);
});
//This below code is for graceful shutdown of the server, and cleanup of resources like database connections and Redis connections. It listens for termination signals (SIGINT and SIGTERM) and performs necessary cleanup before exiting the process.
async function shutdown(signal: string) {
    console.log(`${signal} received, shutting down`);
    server.close();
    await closeClickQueue();
    // disconnect() is safe even when Redis is down; quit() rejects while offline.
    redis.disconnect();
    await pool.end();
    process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
