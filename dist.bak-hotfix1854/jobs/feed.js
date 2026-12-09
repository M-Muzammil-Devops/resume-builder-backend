"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.JobFeedService = void 0;
exports.prismaFeedStore = prismaFeedStore;
/**
 * Batch 4: cached live job feed. Providers are fetched in parallel (Promise.allSettled, strict
 * per-provider timeout), normalized, de-duplicated and stored in the Job table with a TTL, so
 * user requests read the cache and never hammer the external APIs.
 */
const advanced_1 = require("../ats/advanced");
const providers_1 = require("./providers");
const MIN = 60_000;
class JobFeedService {
    store;
    fetchImpl;
    env;
    providers;
    ttlMs;
    timeoutMs;
    minForceMs;
    retryMs;
    now;
    log;
    cache = null;
    states = new Map();
    statesLoaded = false;
    inflight = null;
    lastReport = new Map();
    /** Bumped whenever the cached job list changes (lets callers cache per-resume matches). */
    version = 0;
    constructor(opts) {
        this.store = opts.store;
        this.fetchImpl = opts.fetch ?? ((url, init) => fetch(url, init));
        this.env = opts.env ?? process.env;
        this.providers = opts.providers ?? providers_1.PROVIDERS;
        this.ttlMs = opts.ttlMs ?? 30 * MIN;
        this.timeoutMs = opts.timeoutMs ?? 9000;
        this.minForceMs = opts.minForceMs ?? 2 * MIN;
        this.retryMs = opts.retryMs ?? 5 * MIN;
        this.now = opts.now ?? (() => new Date());
        this.log = opts.log ?? (() => { });
    }
    enabled() {
        return this.providers.filter((p) => p.enabled(this.env));
    }
    async loadStates() {
        if (this.statesLoaded)
            return;
        for (const s of await this.store.states())
            this.states.set(s.source, s);
        this.statesLoaded = true;
    }
    due(p, force) {
        const st = this.states.get(p.source);
        if (!st)
            return true;
        const age = this.now().getTime() - st.fetchedAt.getTime();
        if (!st.ok)
            return age >= this.failWait(p, force);
        if (age < Math.max(p.minIntervalMs, force ? this.minForceMs : 0))
            return false;
        return force || age >= this.ttlMs;
    }
    /** After a failure: retry soon, but never faster than a quarter of the provider's own interval. */
    failWait(p, force) {
        return Math.max(force ? this.minForceMs : this.retryMs, p.minIntervalMs / 4);
    }
    async fetchOne(p) {
        const ctrl = new AbortController();
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => {
                ctrl.abort();
                reject(new Error(`timed out after ${Math.round(this.timeoutMs / 1000)}s`));
            }, this.timeoutMs);
        });
        try {
            return await Promise.race([p.fetchJobs(this.fetchImpl, ctrl.signal, this.env), timeout]);
        }
        finally {
            clearTimeout(timer);
        }
    }
    /** Fetch every provider that is due. Single-flight: concurrent callers share one run. */
    refresh(opts = {}) {
        if (this.inflight)
            return this.inflight;
        this.inflight = this.run(Boolean(opts.force)).finally(() => {
            this.inflight = null;
        });
        return this.inflight;
    }
    async run(force) {
        await this.loadStates();
        const started = this.now();
        const enabled = this.enabled();
        const due = enabled.filter((p) => this.due(p, force));
        const results = await Promise.allSettled(due.map((p) => this.fetchOne(p)));
        let changed = false;
        for (let i = 0; i < due.length; i += 1) {
            const p = due[i];
            const r = results[i];
            const at = this.now();
            if (r.status === "fulfilled" && r.value.length) {
                try {
                    const jobs = (0, providers_1.dedupeJobs)(r.value).map((j) => {
                        const kw = (0, advanced_1.jobKeywordTerms)(j.title, j.description, j.tags, j.company);
                        return { ...j, keywords: kw.required, niceKeywords: kw.nice, dedupeKey: (0, providers_1.dedupeKey)(j.company, j.title) };
                    });
                    await this.store.upsertJobs(jobs, at);
                    await this.store.deactivateMissing(p.source, started);
                    const st = { source: p.source, fetchedAt: at, ok: true, count: jobs.length, error: null };
                    await this.store.saveState(st);
                    this.states.set(p.source, st);
                    this.lastReport.set(p.source, { source: p.source, label: providers_1.SOURCE_LABEL[p.source], status: "fetched", count: jobs.length, fetchedAt: at.toISOString() });
                    changed = true;
                    continue;
                }
                catch (err) {
                    this.log(`job feed ${p.source}: store failed: ${err.message}`);
                    const st = { source: p.source, fetchedAt: at, ok: false, count: 0, error: "Could not save jobs" };
                    this.states.set(p.source, st);
                    await this.store.saveState(st).catch(() => { });
                    this.lastReport.set(p.source, { source: p.source, label: providers_1.SOURCE_LABEL[p.source], status: "failed", count: 0, error: st.error, fetchedAt: at.toISOString() });
                    continue;
                }
            }
            const error = r.status === "rejected" ? String(r.reason?.message ?? r.reason).slice(0, 160) : "No jobs returned";
            this.log(`job feed ${p.source}: ${error}`);
            const prev = this.states.get(p.source);
            // Keep the last good jobs listed; only remember the failure for the retry timer.
            const st = { source: p.source, fetchedAt: at, ok: false, count: prev?.count ?? 0, error };
            this.states.set(p.source, st);
            await this.store.saveState(st).catch(() => { });
            this.lastReport.set(p.source, { source: p.source, label: providers_1.SOURCE_LABEL[p.source], status: "failed", count: 0, error, fetchedAt: at.toISOString() });
        }
        if (changed || !this.cache)
            await this.reload();
        // B4: a provider that was not due this time was not fetched now: report it as cached, so a second
        // Refresh right away says "already up to date" instead of "refreshed" again.
        const ran = new Set(due.map((p) => p.source));
        return this.reports().map((r) => (ran.has(r.source) || r.status !== "fetched" ? r : { ...r, status: "cached" }));
    }
    async reload() {
        const rows = await this.store.loadActive();
        // Cross-source de-duplication: the same company + title on two boards is listed once (newest wins).
        rows.sort((a, b) => (b.postedAt?.getTime() ?? 0) - (a.postedAt?.getTime() ?? 0));
        const seen = new Set();
        const out = [];
        for (const r of rows) {
            const key = r.dedupeKey || (0, providers_1.dedupeKey)(r.company, r.title);
            if (seen.has(key))
                continue;
            seen.add(key);
            out.push(r);
        }
        this.cache = out;
        this.version += 1;
    }
    reports() {
        return this.providers.map((p) => {
            if (!p.enabled(this.env))
                return { source: p.source, label: providers_1.SOURCE_LABEL[p.source], status: "disabled", count: 0, fetchedAt: null };
            const st = this.states.get(p.source);
            const last = this.lastReport.get(p.source);
            const count = (this.cache ?? []).filter((j) => j.source === p.source).length;
            if (last && last.status === "failed")
                return { ...last, count };
            return { source: p.source, label: providers_1.SOURCE_LABEL[p.source], status: last?.status === "fetched" ? "fetched" : "cached", count, fetchedAt: st ? st.fetchedAt.toISOString() : null, ...(st && !st.ok && st.error ? { error: st.error } : {}) };
        });
    }
    /** Cached jobs; fetches synchronously only when nothing is cached yet, otherwise refreshes in the background. */
    async list() {
        await this.loadStates();
        if (!this.cache)
            await this.reload();
        const stale = this.enabled().some((p) => this.due(p, false));
        if (stale) {
            if (!this.cache || this.cache.length === 0)
                await this.refresh().catch(() => []);
            else
                void this.refresh().catch((err) => this.log(`job feed background refresh failed: ${err.message}`));
        }
        return this.cache ?? [];
    }
    status() {
        const ok = [...this.states.values()].filter((s) => s.ok && providers_1.LIVE_SOURCES.includes(s.source));
        const last = ok.reduce((m, s) => (!m || s.fetchedAt > m ? s.fetchedAt : m), null);
        return { lastRefreshedAt: last ? last.toISOString() : null, total: this.cache?.length ?? 0, providers: this.reports(), refreshing: Boolean(this.inflight) };
    }
    /** Seconds until a forced refresh can fetch again (0 when something is due). */
    nextRefreshInSec() {
        const now = this.now().getTime();
        let best = Infinity;
        for (const p of this.enabled()) {
            if (this.due(p, true))
                return 0;
            const st = this.states.get(p.source);
            if (!st)
                return 0;
            const wait = st.ok ? Math.max(p.minIntervalMs, this.minForceMs) : this.failWait(p, true);
            best = Math.min(best, st.fetchedAt.getTime() + wait - now);
        }
        return Number.isFinite(best) ? Math.max(0, Math.ceil(best / 1000)) : 0;
    }
}
exports.JobFeedService = JobFeedService;
/** Prisma-backed cache: Job rows (source != catalog/custom) + JobFeedState. */
function prismaFeedStore(db) {
    return {
        states: () => db.jobFeedState.findMany(),
        async saveState(s) {
            await db.jobFeedState.upsert({ where: { source: s.source }, create: s, update: s });
        },
        async upsertJobs(jobs, at) {
            for (let i = 0; i < jobs.length; i += 40) {
                const chunk = jobs.slice(i, i + 40);
                await db.$transaction(chunk.map((j) => {
                    const data = {
                        title: j.title,
                        company: j.company,
                        location: j.location,
                        remote: j.remote,
                        department: j.tags[0] ?? providers_1.SOURCE_LABEL[j.source],
                        description: j.description,
                        applyUrl: j.applyUrl,
                        keywords: j.keywords,
                        niceKeywords: j.niceKeywords,
                        salary: j.salary,
                        tags: j.tags,
                        postedAt: j.postedAt,
                        fetchedAt: at,
                        active: true,
                        dedupeKey: j.dedupeKey,
                    };
                    return db.job.upsert({
                        where: { source_externalId: { source: j.source, externalId: j.externalId } },
                        create: { ...data, source: j.source, externalId: j.externalId },
                        update: data,
                    });
                }));
            }
        },
        async deactivateMissing(source, before) {
            await db.job.updateMany({ where: { source, active: true, fetchedAt: { lt: before } }, data: { active: false } });
            // Old listings nobody tracks are deleted after a week; tracked ones stay for the tracker.
            await db.job.deleteMany({
                where: { source, active: false, fetchedAt: { lt: new Date(before.getTime() - 7 * 24 * 60 * MIN) }, applications: { none: {} } },
            });
        },
        async loadActive() {
            const rows = await db.job.findMany({
                where: { source: { in: providers_1.LIVE_SOURCES }, active: true },
                select: {
                    id: true, source: true, externalId: true, title: true, company: true, location: true, remote: true, salary: true,
                    tags: true, description: true, applyUrl: true, postedAt: true, keywords: true, niceKeywords: true, dedupeKey: true, fetchedAt: true,
                },
            });
            return rows.map((r) => ({
                id: String(r.id),
                source: r.source,
                externalId: String(r.externalId ?? ""),
                title: String(r.title),
                company: String(r.company),
                location: String(r.location ?? ""),
                remote: Boolean(r.remote),
                salary: r.salary ?? null,
                tags: r.tags ?? [],
                description: String(r.description ?? ""),
                applyUrl: String(r.applyUrl),
                postedAt: r.postedAt ?? null,
                keywords: r.keywords ?? [],
                niceKeywords: r.niceKeywords ?? [],
                dedupeKey: String(r.dedupeKey ?? ""),
                fetchedAt: r.fetchedAt ?? null,
            }));
        },
    };
}
