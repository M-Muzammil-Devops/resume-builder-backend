"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.run = run;
const node_child_process_1 = require("node:child_process");
const MAX_CAPTURE = 2 * 1024 * 1024;
/**
 * Run a binary with an args ARRAY (never a shell string). stdout/stderr are captured (capped).
 * The process is killed on timeout or when `signal` aborts.
 */
function run(bin, args, opts = {}) {
    return new Promise((resolve) => {
        let stdout = "";
        const bufs = [];
        let bufLen = 0;
        let stderr = "";
        let timedOut = false;
        let aborted = false;
        let settled = false;
        const child = (0, node_child_process_1.spawn)(bin, args, { shell: false, windowsHide: true, cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] });
        const finish = (code) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            opts.signal?.removeEventListener("abort", onAbort);
            resolve({ code, stdout, stderr, timedOut, aborted, stdoutBuf: opts.binary ? Buffer.concat(bufs) : undefined });
        };
        const kill = () => {
            try {
                child.kill("SIGKILL");
            }
            catch {
                /* already gone */
            }
        };
        const onAbort = () => {
            aborted = true;
            kill();
        };
        const timer = setTimeout(() => {
            timedOut = true;
            kill();
        }, opts.timeoutMs ?? 120_000);
        if (opts.signal?.aborted)
            onAbort();
        opts.signal?.addEventListener("abort", onAbort, { once: true });
        child.stdout.on("data", (d) => {
            if (opts.onStdout) {
                opts.onStdout(d.toString("utf8"));
                return;
            }
            if (opts.binary) {
                if (bufLen < (opts.maxBinary ?? 8 * 1024 * 1024)) {
                    bufs.push(d);
                    bufLen += d.length;
                }
            }
            else if (stdout.length < MAX_CAPTURE)
                stdout += d.toString("utf8");
        });
        child.stderr.on("data", (d) => {
            if (stderr.length < MAX_CAPTURE)
                stderr += d.toString("utf8");
            else
                stderr = stderr.slice(-MAX_CAPTURE / 2) + d.toString("utf8");
        });
        child.on("error", (err) => {
            stderr += `\n${err.message}`;
            finish(-1);
        });
        child.on("close", (code) => finish(code));
    });
}
