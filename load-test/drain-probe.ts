// Isolated click-ingestion probe.
//
// Measures the worker without the HTTP server or k6 in the way:
//   1. seed N clicks straight into the Redis list (setup, not measured)
//   2. start one worker process on the built output
//   3. sample the list length and the row count once a second until drained
//
// Usage (after `npm run build`):
//   DB_NAME=url_shortener_loadtest REDIS_URL=redis://localhost:6379/2 \
//     npx tsx load-test/drain-probe.ts [clickCount]
//
// Add `--sql` to measure writeClickBatch with no queue at all.
//
// Safety: refuses to run unless DB_NAME is the load-test DB and REDIS_URL ends
// in /2, so it can never touch the dev database or Redis /0.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { Redis } from "ioredis";
import { config } from "../src/config.js";
import { pool } from "../src/db/pool.js";
import type { ClickJobData } from "../src/lib/clickQueue.js";
import { writeClickBatch } from "../src/services/stats.service.js";

const QUEUE_KEY = "clicks:queue";
const SHORT_CODE = "drain-probe";
const SQL_MODE = process.argv.includes("--sql");
const TOTAL_CLICKS = Number(
    process.argv.find((arg) => /^\d+$/.test(arg)) ?? "200000",
);
const BATCH_SIZE = 500;

function assertIsolated(): void {
    if (config.db.name !== "url_shortener_loadtest") {
        throw new Error(
            `refusing to run: DB_NAME is "${config.db.name}", expected "url_shortener_loadtest"`,
        );
    }
    if (!config.redis.url.endsWith("/2")) {
        throw new Error(
            "refusing to run: REDIS_URL must use Redis index /2",
        );
    }
    if (!config.clickQueue.enabled) {
        throw new Error("refusing to run: CLICK_QUEUE_ENABLED must be true");
    }
}

async function resetProbeLink(): Promise<string> {
    const link = await pool.query(
        `INSERT INTO links (short_code, original_url)
         VALUES ($1, $2)
         ON CONFLICT (short_code)
         DO UPDATE SET original_url = EXCLUDED.original_url
         RETURNING id`,
        [SHORT_CODE, "https://example.com/drain-probe"],
    );
    const linkId = link.rows[0].id as string;

    await pool.query("DELETE FROM clicks WHERE link_id = $1", [linkId]);
    await pool.query("UPDATE links SET click_count = 0 WHERE id = $1", [linkId]);
    return linkId;
}

function makeClicks(linkId: string, count: number): ClickJobData[] {
    const now = Date.now();
    return Array.from({ length: count }, (_, index) => ({
        linkId,
        referrer: null,
        userAgent: "drain-probe",
        clickedAt: now,
    }));
}

async function seedQueue(redis: Redis, linkId: string): Promise<number> {
    const chunk = 1000;
    const started = Date.now();
    for (let written = 0; written < TOTAL_CLICKS; written += chunk) {
        const size = Math.min(chunk, TOTAL_CLICKS - written);
        const pipeline = redis.pipeline();
        for (const click of makeClicks(linkId, size)) {
            pipeline.rpush(QUEUE_KEY, JSON.stringify(click));
        }
        await pipeline.exec();
    }
    return (Date.now() - started) / 1000;
}

async function waitFor(condition: () => Promise<boolean>, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (await condition()) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("timed out waiting for the worker to start");
}

function median(values: number[]): number {
    if (values.length === 0) {
        return 0;
    }
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0
        ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
        : (sorted[middle] ?? 0);
}

async function countRows(linkId: string): Promise<{ clicks: number; clickCount: number }> {
    const result = await pool.query(
        `SELECT (SELECT COUNT(*) FROM clicks WHERE link_id = $1)::int AS clicks,
                (SELECT click_count FROM links WHERE id = $1)::int AS click_count`,
        [linkId],
    );
    return {
        clicks: result.rows[0].clicks,
        clickCount: result.rows[0].click_count,
    };
}

async function runQueueProbe(): Promise<void> {
    if (!existsSync("dist/workers/clickWorker.js")) {
        throw new Error("dist/workers/clickWorker.js missing: run `npm run build` first");
    }

    const redis = new Redis(config.redis.url, {
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        connectTimeout: 1000,
    });
    redis.on("error", (error) => {
        console.error("probe redis error:", error.message);
    });

    try {
        const linkId = await resetProbeLink();
        await redis.del(QUEUE_KEY);

        const seedSeconds = await seedQueue(redis, linkId);
        console.log(
            `seeded ${TOTAL_CLICKS} clicks in ${seedSeconds.toFixed(1)}s ` +
                `(${Math.round(TOTAL_CLICKS / seedSeconds)}/s, setup only)`,
        );

        const worker = spawn(process.execPath, ["dist/workers/clickWorker.js"], {
            stdio: ["ignore", "pipe", "pipe"],
            env: { ...process.env, CLICK_QUEUE_ENABLED: "true" },
        });
        let workerReady = false;
        let workerLog = "";
        worker.stdout.on("data", (data: Buffer) => {
            workerLog += data.toString();
            if (workerLog.includes("listening")) {
                workerReady = true;
            }
        });
        worker.stderr.on("data", (data: Buffer) => {
            process.stderr.write(`worker: ${data.toString()}`);
        });

        // Wait for the worker to connect before starting the clock, otherwise
        // drain time includes connection setup.
        await waitFor(async () => workerReady, 10_000);
        await new Promise((resolve) => setTimeout(resolve, 500));

        const started = Date.now();
        const samples: Array<{ seconds: number; queue: number; rows: number }> = [];
        let lastRows = 0;
        const rates: number[] = [];

        for (;;) {
            const queue = await redis.llen(QUEUE_KEY);
            const rows = await countRows(linkId);
            const seconds = (Date.now() - started) / 1000;
            samples.push({ seconds, queue, rows: rows.clicks });
            if (samples.length > 1) {
                rates.push(Math.max(0, rows.clicks - lastRows));
            }
            lastRows = rows.clicks;

            if (queue === 0 && rows.clicks >= TOTAL_CLICKS) {
                break;
            }
            if (seconds > 600) {
                throw new Error("drain did not finish within 600s");
            }
            await new Promise((resolve) => setTimeout(resolve, 1000));
        }

        const drainSeconds = (Date.now() - started) / 1000;
        const final = await countRows(linkId);
        const steadyRates = rates.slice(5); // skip warm-up
        const medianRate = Math.round(median(steadyRates));

        worker.kill("SIGTERM");
        await new Promise<void>((resolve) => {
            worker.once("exit", () => resolve());
            setTimeout(() => resolve(), 5000);
        });

        console.log(`drained in ${drainSeconds.toFixed(1)}s (${Math.round(TOTAL_CLICKS / drainSeconds)}/s overall)`);
        console.log(`median steady-state rate (after 5 samples): ${medianRate}/s`);
        console.log(`peak 1s rate: ${Math.max(...rates)}/s`);
        console.log(`rows / click_count: ${final.clicks} / ${final.clickCount}`);
        console.log(
            final.clicks === TOTAL_CLICKS && final.clickCount === TOTAL_CLICKS
                ? "parity: exact"
                : "parity: MISMATCH",
        );
        console.log(
            `samples (s, queue, rows): ${samples.map((s) => `${s.seconds.toFixed(0)}s:${s.queue}/${s.rows}`).join(" ")}`,
        );
    } finally {
        redis.disconnect();
    }
}

async function runSqlProbe(): Promise<void> {
    const linkId = await resetProbeLink();
    const started = Date.now();

    for (let written = 0; written < TOTAL_CLICKS; written += BATCH_SIZE) {
        const size = Math.min(BATCH_SIZE, TOTAL_CLICKS - written);
        await writeClickBatch(makeClicks(linkId, size));
    }

    const seconds = (Date.now() - started) / 1000;
    const final = await countRows(linkId);
    console.log(
        `writeClickBatch: ${TOTAL_CLICKS} rows in ${seconds.toFixed(1)}s ` +
            `(${Math.round(TOTAL_CLICKS / seconds)} rows/s)`,
    );
    console.log(`rows / click_count: ${final.clicks} / ${final.clickCount}`);
}

try {
    assertIsolated();
    if (SQL_MODE) {
        await runSqlProbe();
    } else {
        await runQueueProbe();
    }
} catch (error) {
    console.error(error);
    process.exitCode = 1;
} finally {
    await pool.end();
}
