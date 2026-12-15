const assert = require("node:assert/strict");
const test = require("node:test");
const { dedupeAndRankJobs, getJobMatchScore } = require("../src/lib/jobRanking");
const { getProviderJobs } = require("../src/lib/providers");
const { md5 } = require("../src/util/md5");

test("ranks leadership and preserves distinct URLs and existing identities", () => {
  const old = { title: "Senior Engineering Manager", company: "Example",
    fullLink: "https://example.com/jobs/1", fullLinkMD5: "original" };
  const duplicate = { ...old, fullLinkMD5: "duplicate" };
  const distinct = { ...old, fullLink: "https://example.com/jobs/2", fullLinkMD5: "distinct" };
  const junior = { title: "Junior Developer", fullLink: "https://example.com/jobs/3" };
  const ranked = dedupeAndRankJobs([junior, old, duplicate, distinct]);
  assert.deepEqual(ranked.map((job) => job.fullLinkMD5), ["original", "distinct", undefined]);
  assert.equal(old.matchScore, undefined);
  assert.equal(getJobMatchScore({ title: "Contractor Portal Developer" }), 0);
});

test("pilot is opt-in, isolates failures, validates rows and shares requests", async (t) => {
  const previous = process.env.JOB_SOURCE_PILOT;
  t.after(() => {
    if (previous === undefined) delete process.env.JOB_SOURCE_PILOT;
    else process.env.JOB_SOURCE_PILOT = previous;
  });

  const url = "https://jobicy.com/jobs/123";
  const calls = [];
  t.mock.method(globalThis, "fetch", async (target, options) => {
    assert.ok(options.signal instanceof AbortSignal);
    calls.push(target);
    if (target.includes("jobicy.com")) {
      return { ok: true, json: async () => ({ jobs: [
        null,
        { id: 123, jobTitle: "Engineering Manager", url, pubDate: "bad date" },
        { id: 124, jobTitle: "Bad link", url: "javascript:alert(1)" },
      ] }) };
    }
    if (target.includes("himalayas.app")) {
      if (target.includes("engineering+manager")) {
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

  process.env.JOB_SOURCE_PILOT = "false";
  assert.deepEqual(await getProviderJobs(), []);
  assert.equal(calls.length, 0);

  process.env.JOB_SOURCE_PILOT = "true";
  const [first, second] = await Promise.all([getProviderJobs(), getProviderJobs()]);
  assert.deepEqual(first, second);
  assert.equal(calls.filter((url) => url.includes("jobicy.com")).length, 1);
  assert.equal(calls.filter((url) => url.includes("himalayas.app")).length, 4);
  assert.deepEqual(first.map((job) => job.source), ["Jobicy", "Himalayas"]);
  assert.equal(first[0].fullLinkMD5, md5(url));
  assert.equal(first[0].createdDate, undefined);
  assert.equal(first[1].salaryPeriod, "hourly");
  assert.equal(first[1].publishedAt, new Date(1760000000000).toISOString());
});

test("controller refreshes metadata, preserves saved state, and keeps new providers out of legacy notifications", async (t) => {
  const fs = require("node:fs");
  const vm = require("node:vm");
  const previous = { title: "Old title", fullLinkMD5: "legacy", emailed: true };
  const legacy = { title: "Refreshed title", fullLinkMD5: "legacy", fullLink: "https://example.com/legacy" };
  const provider = { title: "Principal Engineer", fullLinkMD5: "pilot", fullLink: "https://example.com/pilot" };
  const modules = {
    "../lib/braintrust": { getOpenEngineeringJobs: async () => [legacy] },
    "../lib/feeds": { getFeedsResults: async () => [] },
    "../lib/providers": { getProviderJobs: async () => [provider] },
    "../lib/jobRanking": { dedupeAndRankJobs },
    "../util/isUUID": { isUUID: () => true },
    "../lib/storage": {
      getFile: async (path) => ({ ok: true, json: async () =>
        path.includes("by-user-uuid") ? [{ fullLinkMD5: "pilot", applied: true }] : [previous] }),
      saveFile: t.mock.fn(),
    },
    "../lib/emailer": { emailUnemailedJobs: t.mock.fn() },
    "../lib/texter": { textRandomJob: t.mock.fn() },
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve("../src/controllers/jobs"), "utf8"), {
    module, require: (id) => modules[id], process: { env: { JOB_SOURCE_PILOT: "true" } },
  });
  const response = { send: t.mock.fn() };
  await module.exports.getJobs({ headers: { "x-useruuid": "fixture" }, query: {} }, response);
  const { jobs } = response.send.mock.calls[0].arguments[0];
  assert.equal(jobs[0].fullLinkMD5, "pilot");
  assert.equal(jobs[0].applied, true);
  assert.equal(jobs[1].title, "Refreshed title");
  assert.equal(jobs[1].emailed, true);
  assert.equal(modules["../lib/emailer"].emailUnemailedJobs.mock.calls[0].arguments[0].length, 1);
  assert.equal(modules["../lib/texter"].textRandomJob.mock.calls[0].arguments[0].length, 0);
  assert.equal(JSON.parse(modules["../lib/storage"].saveFile.mock.calls[0].arguments[1])[0].applied, undefined);
});
