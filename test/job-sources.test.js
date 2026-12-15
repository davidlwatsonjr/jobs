const assert = require("node:assert/strict");
const test = require("node:test");
const { newestUniqueJobs } = require("../src/lib/jobFeed");
const { getProviderJobs } = require("../src/lib/providers");
const { md5 } = require("../src/util/md5");

test("sorts by date before deduplicating", () => {
  const jobs = Array.from({ length: 105 }, (_, id) => ({
    title: String(id), fullLink: "https://example.com/" + id, createdDate: new Date(2024, 0, id + 1).toISOString(),
  }));
  const newer = { ...jobs[3], title: "newer copy", createdDate: "2025-01-01T00:00:00Z" };
  const result = newestUniqueJobs([...jobs, newer]);
  assert.equal(result.length, 105);
  assert.equal(result[0], newer);
  assert.equal(new Set(result.map((job) => job.fullLink)).size, 105);
  assert.equal(result[1].title, "104");
});

test("provider fetching isolates failures, validates rows and shares requests", async (t) => {
  const url = "https://jobicy.com/jobs/123";
  const calls = [];
  t.mock.method(globalThis, "fetch", async (target, options) => {
    assert.ok(options.signal instanceof AbortSignal);
    calls.push(target);
    if (target.includes("jobicy.com") && new URL(target).searchParams.has("tag")) {
      return { ok: true, json: async () => ({ jobs: [
        { id: 125, jobTitle: "Forward Deployed AI Solutions Architect", url: "https://jobicy.com/jobs/125" },
      ] }) };
    }
    if (target.includes("jobicy.com")) {
      return { ok: true, json: async () => ({ jobs: [
        null,
        { id: 123, jobTitle: "Engineering Manager", url, pubDate: "bad date" },
        { id: 124, jobTitle: "Bad link", url: "javascript:alert(1)" },
      ] }) };
    }
    if (target.includes("himalayas.app")) {
      if (target.includes("/jobs/api?")) {
        return { ok: true, json: async () => ({ jobs: [
          { guid: "1", title: "Engineering Manager", applicationLink: "https://himalayas.app/jobs/1",
            salaryPeriod: "hourly", minSalary: 120, pubDate: 1760000000 },
        ] }) };
      }
      if (target.includes("ai+consultant")) throw new Error("provider unavailable");
      return { ok: true, json: async () => ({ jobs: { invalid: true } }) };
    }
    return { ok: false, status: 503 };
  });

  const [first, second] = await Promise.all([getProviderJobs(), getProviderJobs()]);
  assert.deepEqual(first, second);
  assert.equal(calls.filter((url) => url.includes("jobicy.com")).length, 2);
  assert.equal(calls.filter((url) => url.includes("himalayas.app")).length, 5);
  assert.deepEqual(first.map((job) => job.source), ["Jobicy", "Jobicy", "Himalayas"]);
  assert.equal(first[0].fullLinkMD5, md5(url));
  assert.equal(first[0].createdDate, undefined);
  assert.equal(first[1].title, "Forward Deployed AI Solutions Architect");
  assert.equal(first[2].salaryPeriod, "hourly");
  assert.equal(first[2].publishedAt, new Date(1760000000000).toISOString());
});

test("controller refreshes metadata, preserves saved state, and keeps new providers out of legacy notifications", async (t) => {
  const fs = require("node:fs");
  const vm = require("node:vm");
  const previous = { title: "Old title", fullLinkMD5: "legacy", emailed: true };
  const legacy = { title: "Refreshed title", publishedAt: "2024-02-01", fullLinkMD5: "legacy", fullLink: "https://example.com/legacy" };
  const extras = Array.from({ length: 100 }, (_, id) => ({
    title: "Other role", fullLinkMD5: "extra" + id, fullLink: "https://example.com/" + id,
    publishedAt: "2024-01-01T00:00:00Z",
  }));
  const provider = { title: "Principal Engineer", publishedAt: "2025-01-01T00:00:00Z", fullLinkMD5: "provider", fullLink: "https://example.com/pilot" };
  const modules = {
    "../lib/braintrust": { getOpenJobs: async () => [legacy] },
    "../lib/feeds": { getFeedsResults: async () => [] },
    "../lib/providers": { getProviderJobs: async () => [provider, ...extras] },
    "../lib/jobFeed": { newestUniqueJobs },
    "../util/isUUID": { isUUID: () => true },
    "../lib/storage": {
      getFile: async (path) => ({ ok: true, json: async () =>
        path.includes("by-user-uuid") ? [{ fullLinkMD5: "provider", applied: true }] : [previous] }),
      saveFile: t.mock.fn(),
    },
    "../lib/emailer": { emailUnemailedJobs: t.mock.fn() },
    "../lib/texter": { textRandomJob: t.mock.fn() },
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve("../src/controllers/jobs"), "utf8"), {
    module, require: (id) => modules[id], process: { env: {} },
  });
  const response = { send: t.mock.fn() };
  await module.exports.getJobs({ headers: { "x-useruuid": "fixture" }, query: {} }, response);
  const { jobs } = response.send.mock.calls[0].arguments[0];
  assert.equal(jobs.length, 102);
  assert.equal(jobs[0].fullLinkMD5, "provider");
  assert.equal(jobs[0].applied, true);
  assert.equal(jobs[1].title, "Refreshed title");
  assert.equal(jobs[1].emailed, true);
  assert.equal(modules["../lib/emailer"].emailUnemailedJobs.mock.calls[0].arguments[0].length, 1);
  assert.equal(modules["../lib/texter"].textRandomJob.mock.calls[0].arguments[0].length, 0);
  assert.equal(JSON.parse(modules["../lib/storage"].saveFile.mock.calls[0].arguments[1])[0].applied, undefined);
});
