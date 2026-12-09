// Single shared Redis client. Redis is optional: if it is unreachable, every
// command fails fast and callers fall back to Postgres (see links.service.ts).

import { Redis } from "ioredis";
import { config } from "../config.js";

export const redis = new Redis(config.redis.url, {
    maxRetriesPerRequest: 1, // retry a failing command at most once
    enableOfflineQueue: false, // it allows to offload the failed commands to the offline queue, but we want to fail fast instead.
    connectTimeout: 1000, // max time to wait for a connection before giving up
});

// Without a listener an unhandled "error" event can crash the process.
redis.on("error", (error) => {
    console.error("Redis error:", error.message || "connection failed");
});
