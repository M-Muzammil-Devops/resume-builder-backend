"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const feed_1 = require("./feed");
const providers_1 = require("./providers");
const feed_fixture_1 = require("./feed.fixture");
const advanced_1 = require("../ats/advanced");
const advanced_fixture_1 = require("../ats/advanced.fixture");
const env = {};
const signal = new AbortController().signal;
(0, node_test_1.default)("RemoteOK adapter: skips the legal row and non-https links, normalizes salary/tags/dates", async () => {
    const { impl } = (0, feed_fixture_1.mockFetch)({ "https://remoteok.com/api": { body: feed_fixture_1.REMOTEOK_PAYLOAD } });
    const jobs = await providers_1.remoteOk.fetchJobs(impl, signal, env);
    strict_1.default.equal(jobs.filter((j) => j.externalId === "1003").length, 0, "http:// apply link dropped");
    const j = jobs.find((x) => x.externalId === "1001" && x.company === "Acme Cloud");
    strict_1.default.equal(j.source, "remoteok");
    strict_1.default.equal(j.title, "Senior DevOps Engineer");
    strict_1.default.equal(j.remote, true);
    strict_1.default.equal(j.salary, "$120k – $160k");
    strict_1.default.deepEqual(j.tags, ["devops", "aws", "kubernetes", "terraform"]);
    strict_1.default.equal(j.postedAt?.toISOString(), "2026-11-26T15:40:28.000Z");
    strict_1.default.ok(j.applyUrl.startsWith("https://"));
    strict_1.default.ok(!/[<>]/.test(j.description), "HTML stripped");
    strict_1.default.match(j.description, /• Terraform & Helm/);
    const sales = jobs.find((x) => x.externalId === "1002");
    strict_1.default.equal(sales.location, "Remote");
    strict_1.default.equal(sales.salary, null);
});
(0, node_test_1.default)("Arbeitnow + Remotive adapters: double-encoded HTML, remote flag, zone-less dates", async () => {
    const a = await providers_1.arbeitnow.fetchJobs((0, feed_fixture_1.mockFetch)({ "https://www.arbeitnow.com": { body: feed_fixture_1.ARBEITNOW_PAYLOAD } }).impl, signal, env);
    strict_1.default.equal(a.length, 2);
    strict_1.default.equal(a[0].source, "arbeitnow");
    strict_1.default.equal(a[0].externalId, "platform-engineer-berlin-319876");
    strict_1.default.equal(a[0].remote, false);
    strict_1.default.equal(a[0].postedAt?.toISOString(), new Date(1795805730 * 1000).toISOString());
    strict_1.default.ok(!/&lt;|<strong>/.test(a[0].description), a[0].description);
    strict_1.default.match(a[0].description, /Linux, AWS, Docker/);
    strict_1.default.deepEqual(a[0].tags, ["Technology", "Full Time"]);
    const r = await providers_1.remotive.fetchJobs((0, feed_fixture_1.mockFetch)({ "https://remotive.com": { body: feed_fixture_1.REMOTIVE_PAYLOAD } }).impl, signal, env);
    strict_1.default.equal(r.length, 1);
    strict_1.default.equal(r[0].company, "Creative Force");
    strict_1.default.equal(r[0].postedAt?.toISOString(), "2026-11-25T11:26:35.000Z");
    strict_1.default.equal(r[0].salary, "$70k - $90k");
    strict_1.default.ok(r[0].tags.includes("Software Development"));
});
(0, node_test_1.default)("helpers: https-only URLs, safe text, dedupe keys", () => {
    strict_1.default.equal((0, providers_1.safeHttpsUrl)("http://x.com/a"), null);
    strict_1.default.equal((0, providers_1.safeHttpsUrl)("javascript:alert(1)"), null);
    strict_1.default.equal((0, providers_1.safeHttpsUrl)("https://user:pw@x.com"), null);
    strict_1.default.equal((0, providers_1.safeHttpsUrl)("https://jobs.example.com/a?b=1"), "https://jobs.example.com/a?b=1");
    strict_1.default.equal((0, providers_1.cleanText)("<script>alert(1)</script><p>Hi&nbsp;there â\u0080\u00a6</p>"), "Hi there …");
    strict_1.default.equal((0, providers_1.dedupeKey)("Acme Cloud Inc", "Senior DevOps Engineer (m/w/d)"), (0, providers_1.dedupeKey)("Acme Cloud", "Senior DevOps Engineer"));
    const base = { location: "", remote: true, salary: null, tags: [], description: "", applyUrl: "https://a.b/c", postedAt: null };
    const out = (0, providers_1.dedupeJobs)([
        { ...base, source: "remoteok", externalId: "1", title: "Dev", company: "A" },
        { ...base, source: "remoteok", externalId: "1", title: "Other", company: "B" },
        { ...base, source: "arbeitnow", externalId: "9", title: "Dev", company: "A GmbH" },
        { ...base, source: "arbeitnow", externalId: "10", title: "QA", company: "A" },
    ]);
    strict_1.default.deepEqual(out.map((j) => j.externalId), ["1", "10"]);
    strict_1.default.equal(providers_1.jsearch.enabled({}), false);
    strict_1.default.equal(providers_1.jooble.enabled({ JOOBLE_API_KEY: "k" }), true);
});
(0, node_test_1.default)("feed: all providers in parallel, cross-source dedupe, keywords extracted, TTL cache", async () => {
    let now = new Date("2026-11-28T00:00:00Z");
    const { impl, calls } = (0, feed_fixture_1.mockFetch)(feed_fixture_1.LIVE_ROUTES);
    const { store } = (0, feed_fixture_1.memoryStore)();
    const feed = new feed_1.JobFeedService({ store, fetch: impl, env, now: () => now });
    const list = await feed.list();
    strict_1.default.equal(calls.length, 3, "RemoteOK + Arbeitnow + Remotive fetched (JSearch / Jooble have no key)");
    // 2 RemoteOK + 2 Arbeitnow + 1 Remotive, minus the Acme duplicate.
    strict_1.default.equal(list.length, 4);
    strict_1.default.equal(list.filter((j) => j.title === "Senior DevOps Engineer").length, 1);
    strict_1.default.ok(list.every((j) => j.applyUrl.startsWith("https://")));
    const devops = list.find((j) => j.title === "Senior DevOps Engineer");
    strict_1.default.equal(devops.source, "remoteok", "newest copy wins");
    for (const k of ["kubernetes", "terraform", "aws"])
        strict_1.default.ok([...devops.keywords, ...devops.niceKeywords].includes(k), k);
    const sales = list.find((j) => j.company === "Snowflake");
    strict_1.default.ok(![...sales.keywords, ...sales.niceKeywords].includes("snowflake"), "employer name is not a skill");
    strict_1.default.ok(![...sales.keywords, ...sales.niceKeywords].includes("golang"), "Go-To-Market is not Go");
    const st = feed.status();
    strict_1.default.equal(st.total, 4);
    strict_1.default.ok(st.lastRefreshedAt);
    strict_1.default.deepEqual(st.providers.map((p) => p.status), ["fetched", "fetched", "fetched", "disabled", "disabled"]);
    now = new Date(now.getTime() + 10 * 60_000);
    await feed.list();
    strict_1.default.equal(calls.length, 3, "inside the 30 min TTL nothing is fetched");
    now = new Date(now.getTime() + 25 * 60_000);
    await feed.list();
    await feed.refresh(); // join the background refresh
    strict_1.default.equal(calls.length, 5, "after the TTL RemoteOK + Arbeitnow refresh; Remotive waits 6h");
});
(0, node_test_1.default)("feed: a failing / slow provider does not block the others, and last good jobs stay", async () => {
    const now = new Date("2026-11-28T00:00:00Z");
    const { impl } = (0, feed_fixture_1.mockFetch)({
        "https://remoteok.com/api": { status: 503 },
        "https://www.arbeitnow.com/api/job-board-api": { body: feed_fixture_1.ARBEITNOW_PAYLOAD, delayMs: 500 },
        "https://remotive.com/api/remote-jobs": { body: feed_fixture_1.REMOTIVE_PAYLOAD },
    });
    const { store } = (0, feed_fixture_1.memoryStore)();
    const feed = new feed_1.JobFeedService({ store, fetch: impl, env, now: () => now, timeoutMs: 50 });
    const t0 = Date.now();
    const reports = await feed.refresh();
    strict_1.default.ok(Date.now() - t0 < 400, "timeout cut the slow provider");
    const by = Object.fromEntries(reports.map((r) => [r.source, r]));
    strict_1.default.equal(by.remoteok.status, "failed");
    strict_1.default.match(by.remoteok.error, /503/);
    strict_1.default.equal(by.arbeitnow.status, "failed");
    strict_1.default.match(by.arbeitnow.error, /timed out/);
    strict_1.default.equal(by.remotive.status, "fetched");
    strict_1.default.equal((await feed.list()).length, 1);
    // A later failure of Remotive keeps its cached jobs listed.
    const { store: s2 } = (0, feed_fixture_1.memoryStore)();
    let t = new Date("2026-11-28T00:00:00Z");
    const ok = (0, feed_fixture_1.mockFetch)(feed_fixture_1.LIVE_ROUTES);
    const f2 = new feed_1.JobFeedService({ store: s2, fetch: ok.impl, env, now: () => t });
    strict_1.default.equal((await f2.list()).length, 4);
    const broken = new feed_1.JobFeedService({ store: s2, fetch: (0, feed_fixture_1.mockFetch)({ "https://": { throws: "ECONNRESET" } }).impl, env, now: () => t });
    t = new Date(t.getTime() + 7 * 60 * 60_000);
    await broken.refresh({ force: true });
    strict_1.default.equal((await broken.list()).length, 4, "failed refresh keeps the last good jobs");
});
(0, node_test_1.default)("feed: forced refresh is throttled per provider; jobs that left a feed are hidden", async () => {
    let now = new Date("2026-11-28T00:00:00Z");
    const routes = { ...feed_fixture_1.LIVE_ROUTES };
    const { impl, calls } = (0, feed_fixture_1.mockFetch)(routes);
    const { store } = (0, feed_fixture_1.memoryStore)();
    const feed = new feed_1.JobFeedService({ store, fetch: impl, env, now: () => now });
    await feed.refresh({ force: true });
    strict_1.default.equal(calls.length, 3);
    await feed.refresh({ force: true });
    strict_1.default.equal(calls.length, 3, "a second forced refresh right away fetches nothing");
    strict_1.default.ok(feed.nextRefreshInSec() > 0);
    now = new Date(now.getTime() + 3 * 60_000);
    routes["https://remoteok.com/api"] = { body: [feed_fixture_1.REMOTEOK_PAYLOAD[0], feed_fixture_1.REMOTEOK_PAYLOAD[1]] };
    await feed.refresh({ force: true });
    strict_1.default.equal(calls.length, 5, "RemoteOK + Arbeitnow after 2 min; Remotive keeps its 6h limit");
    const list = await feed.list();
    strict_1.default.equal(list.some((j) => j.company === "Snowflake"), false, "job removed from RemoteOK is no longer listed");
    strict_1.default.equal(providers_1.PROVIDERS.find((p) => p.source === "remotive").minIntervalMs, 6 * 60 * 60_000);
});
(0, node_test_1.default)("ATS match %: strong DevOps resume beats weak one; matched / missing skills", () => {
    const kw = (0, advanced_1.jobKeywordTerms)("Senior DevOps Engineer", (0, providers_1.cleanText)(feed_fixture_1.REMOTEOK_PAYLOAD[1].description), ["devops", "aws", "kubernetes", "terraform"], "Acme Cloud");
    const strong = (0, advanced_1.matchJobTerms)((0, advanced_1.buildModel)(advanced_fixture_1.STRONG_RESUME), kw.required, kw.nice, "Senior DevOps Engineer");
    const weak = (0, advanced_1.matchJobTerms)((0, advanced_1.buildModel)(advanced_fixture_1.WEAK_RESUME), kw.required, kw.nice, "Senior DevOps Engineer");
    strict_1.default.equal(strong.basis, "keywords");
    strict_1.default.ok(strong.score >= 70 && strong.score <= 100, `strong ${strong.score}`);
    strict_1.default.ok(weak.score < strong.score - 30, `weak ${weak.score} vs ${strong.score}`);
    strict_1.default.ok(strong.matched.includes("Kubernetes") && strong.matched.includes("Terraform"), strong.matched.join());
    strict_1.default.ok(weak.missing.includes("Kubernetes"));
    for (const r of [strong, weak])
        strict_1.default.ok(Number.isInteger(r.score) && r.score >= 0 && r.score <= 100);
    // Few skills in the post -> title relevance, capped at 60.
    const t = (0, advanced_1.matchJobTerms)((0, advanced_1.buildModel)(advanced_fixture_1.STRONG_RESUME), [], [], "DevOps Engineer");
    strict_1.default.equal(t.basis, "title");
    strict_1.default.ok(t.score > 0 && t.score <= 60);
});
