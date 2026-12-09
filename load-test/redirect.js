// Hot-redirect capacity test.
//
// Purpose: find the ceiling of GET /:code. Unlike mixed.js, this does not sleep
// between iterations and every virtual user hits the same short code. If
// throughput stops rising while VUs keep climbing, we have found the ceiling
// (for now, the hot-row click write).
//
// Run with: ./load-test/run.sh redirect

import http from "k6/http";
import { check } from "k6";

const BASE = __ENV.BASE_URL || "http://localhost:3100";
const TARGET_URL = __ENV.TARGET_URL || "https://example.com/hot";
const NAME = "redirect_hot_ceiling";

// 200 is for the setup create; 302 is the redirect we expect and do not follow.
http.setResponseCallback(http.expectedStatuses(200, 302));

export const options = {
    scenarios: {
        redirect_ceiling: {
            executor: "ramping-vus",
            startVUs: 0,
            stages: [
                { duration: "10s", target: 20 },
                { duration: "30s", target: 50 },
                { duration: "30s", target: 100 },
                { duration: "10s", target: 0 },
            ],
            gracefulRampDown: "10s",
        },
    },
    maxRedirects: 0,
    thresholds: {
        http_req_failed: ["rate<0.01"],
        [`http_req_duration{name:${NAME}}`]: ["p(95)<1000"],
    },
    summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
};

// Create one link and return its code. Every VU redirects to this same code,
// which is what makes the test hot. Creating it also warms the read cache via
// the existing write-through in createShortLink.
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
