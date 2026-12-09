// Steady-state capacity test.
//
// `redirect.js` ramps 20 → 100 VUs and stops, so its average reflects the ramp,
// not a ceiling. This profile holds one constant concurrency for a fixed
// duration. `run.sh capacity` runs it three times (100, 200, 300 VUs) and the
// per-run summary gives the throughput and tail latency for each stage.
//
// Run with: DRAIN_TIMEOUT_SECONDS=600 ./load-test/run.sh capacity

import http from "k6/http";
import { check } from "k6";

const BASE = __ENV.BASE_URL || "http://localhost:3100";
const TARGET_URL = __ENV.TARGET_URL || "https://example.com/hot";
const VUS = Number(__ENV.VUS || "100");
const DURATION = __ENV.DURATION || "40s";
const NAME = `capacity_${VUS}`;

// 200 is for the setup create; 302 is the redirect we expect and do not follow.
http.setResponseCallback(http.expectedStatuses(200, 302));

export const options = {
    scenarios: {
        [`capacity_${VUS}`]: {
            executor: "constant-vus",
            vus: VUS,
            duration: DURATION,
            gracefulStop: "5s",
        },
    },
    maxRedirects: 0,
    // Loose limits: this profile is for finding the knee, so a slow stage should
    // still report its numbers instead of aborting the run.
    thresholds: {
        http_req_failed: ["rate<0.05"],
        [`http_req_duration{name:${NAME}}`]: ["p(95)<10000"],
    },
    summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
};

// Create one link and return its code; every VU hits the same code.
export function setup() {
    const response = http.post(
        `${BASE}/shorten`,
        JSON.stringify({ url: TARGET_URL }),
        {
            headers: { "Content-Type": "application/json" },
            tags: { name: "seed_hot_link" },
        },
    );

    const code = response.status === 200 ? response.json("shortcode") : undefined;
    if (!code) {
        throw new Error(
            `setup: could not create hot link (status ${response.status})`,
        );
    }

    return { code };
}

export default function (data) {
    const response = http.get(`${BASE}/${data.code}`, {
        tags: { name: NAME },
    });

    check(response, { "status is 302": (r) => r.status === 302 });
}
