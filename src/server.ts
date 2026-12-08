import { app } from "./app.js";
import { config } from "./config.js";
import { createEmailSender } from "./lib/email/factory.js";
import { setEmailSender } from "./lib/email/sender.js";
import { redis } from "./lib/cache.js";
import { pool } from "./db/pool.js";

setEmailSender(createEmailSender());

const server = app.listen(config.port, () => {
    console.log(`Server is running at http://localhost:${config.port}`);
});
//This below code is for graceful shutdown of the server, and cleanup of resources like database connections and Redis connections. It listens for termination signals (SIGINT and SIGTERM) and performs necessary cleanup before exiting the process.
async function shutdown(signal: string) {
    console.log(`${signal} received, shutting down`);
    server.close();
    // disconnect() is safe even when Redis is down; quit() rejects while offline.
    redis.disconnect();
    await pool.end();
    process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
