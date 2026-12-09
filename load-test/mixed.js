import http from "k6/http";
import { check, sleep } from "k6";

const BASE = __ENV.BASE_URL || "http://localhost:3100";
const TOKEN = __ENV.ACCESS_TOKEN || "";
const LINK_ID = __ENV.LINK_ID || "";
const AUTH_READY = TOKEN !== "" && LINK_ID !== "";

const JSON_HEADERS = { "Content-Type": "application/json" };
const AUTH_HEADERS = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${TOKEN}`,
};

// Treat intentional 404s as expected so they do not inflate http_req_failed.
http.setResponseCallback(http.expectedStatuses(200, 302, 404));

export const options = {
    stages: [
        { duration: "10s", target: 20 },
        { duration: "60s", target: 50 },
        { duration: "20s", target: 0 },
    ],
    maxRedirects: 0,
    thresholds: {
        http_req_failed: ["rate<0.01"],
        "http_req_duration{name:redirect_hot}": ["p(95)<250"],
        "http_req_duration{name:redirect_tail}": ["p(95)<300"],
        "http_req_duration{name:redirect_404}": ["p(95)<250"],
        "http_req_duration{name:shorten_anonymous}": ["p(95)<500"],
        "http_req_duration{name:shorten_alias}": ["p(95)<500"],
        "http_req_duration{name:links_list}": ["p(95)<400"],
        "http_req_duration{name:link_stats}": ["p(95)<400"],
        "http_req_duration{name:overview}": ["p(95)<400"],
    },
    summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "max"],
};

// Runs once before the stages: creates the pool of codes that redirect traffic uses.
export function setup() {
    const codes = [];

    for (let i = 0; i < 100; i++) {
        const res = http.post(
            `${BASE}/shorten`,
            JSON.stringify({ url: `https://example.com/target/${i}` }),
            { headers: JSON_HEADERS, tags: { name: "seed_shorten" } },
        );
        if (res.status === 200) {
            codes.push(res.json("shortcode"));
        }
    }

    return { codes };
}

function redirect(code, name) {
    const res = http.get(`${BASE}/${code}`, { tags: { name } });
    check(res, { "status is 302": (r) => r.status === 302 });
}

function notFound() {
    const code = `missing-${Math.floor(Math.random() * 20)}`;
    const res = http.get(`${BASE}/${code}`, { tags: { name: "redirect_404" } });
    check(res, { "status is 404": (r) => r.status === 404 });
}

function createAnonymous() {
    const res = http.post(
        `${BASE}/shorten`,
        JSON.stringify({ url: "https://example.com/anonymous" }),
        { headers: JSON_HEADERS, tags: { name: "shorten_anonymous" } },
    );
    check(res, { "status is 200": (r) => r.status === 200 });
}

function createAlias() {
    const alias = `lt${Math.random().toString(36).slice(2, 10)}`;
    const res = http.post(
        `${BASE}/shorten?alias=${alias}`,
        JSON.stringify({ url: "https://example.com/alias" }),
        { headers: AUTH_HEADERS, tags: { name: "shorten_alias" } },
    );
    check(res, { "status is 200": (r) => r.status === 200 });
}

function dashboard() {
    const pick = Math.floor(Math.random() * 3);

    if (pick === 0) {
        const res = http.get(`${BASE}/links`, {
            headers: AUTH_HEADERS,
            tags: { name: "links_list" },
        });
        check(res, { "status is 200": (r) => r.status === 200 });
    } else if (pick === 1) {
        const res = http.get(`${BASE}/links/${LINK_ID}/stats`, {
            headers: AUTH_HEADERS,
            tags: { name: "link_stats" },
        });
        check(res, { "status is 200": (r) => r.status === 200 });
    } else {
        const res = http.get(`${BASE}/stats/overview`, {
            headers: AUTH_HEADERS,
            tags: { name: "overview" },
        });
        check(res, { "status is 200": (r) => r.status === 200 });
    }
}

export default function (data) {
    const codes = data.codes;

    if (!codes || codes.length === 0) {
        sleep(1); // setup produced no codes; do not hammer undefined URLs
        return;
    }

    const roll = Math.random();

    if (roll < 0.45) {
        redirect(codes[0], "redirect_hot");
    } else if (roll < 0.70) {
        redirect(codes[Math.floor(Math.random() * codes.length)], "redirect_tail");
    } else if (roll < 0.75) {
        notFound();
    } else if (roll < 0.85) {
        createAnonymous();
    } else if (roll < 0.90) {
        if (AUTH_READY) createAlias();
        else redirect(codes[1], "redirect_hot");
    } else {
        if (AUTH_READY) dashboard();
        else redirect(codes[2] || codes[0], "redirect_hot");
    }

    sleep(0.2 + Math.random());
}
