const { md5 } = require("../util/md5");

const SEARCH_TERMS = [
  "engineering manager",
  "solutions architect",
  "ai consultant",
  "principal engineer",
];

const splitEnvList = (value) =>
  value
    ? value
        .split("|")
        .map((item) => item.trim())
        .filter(Boolean)
    : [];

const providerCache = new Map();
const PROVIDER_CACHE_MS = 60 * 60 * 1000;

const rows = (value) =>
  Array.isArray(value)
    ? value.filter((row) => row && typeof row === "object")
    : [];

const normalizeJob = ({
  source,
  sourceId,
  title,
  company,
  location,
  employmentType,
  seniority,
  salaryMin,
  salaryMax,
  salaryCurrency,
  salaryPeriod,
  publishedAt,
  fullLink,
}) => {
  if (typeof title !== "string" || !title.trim() || typeof fullLink !== "string") {
    return null;
  }
  const url = URL.parse(fullLink);
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    return null;
  }
  const date = publishedAt == null ? null : new Date(publishedAt);
  const validDate = date && Number.isFinite(date.getTime()) ? date : null;
  return {
    source,
    sourceId: sourceId?.toString(),
    title,
    company,
    location,
    employmentType,
    seniority,
    salaryMin,
    salaryMax,
    salaryCurrency,
    salaryPeriod,
    publishedAt: validDate?.toISOString(),
    createdDate: validDate?.toLocaleDateString(),
    fullLink,
    fullLinkMD5: md5(fullLink),
  };
};

const requestJson = (url, source) => {
  const cached = providerCache.get(url);
  if (cached && cached.expiresAt > Date.now()) return cached.result;

  const result = (async () => {
    try {
      const response = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
      return await response.json();
    } catch {
      console.warn("Could not load jobs from " + source);
      return null;
    }
  })();
  providerCache.set(url, { expiresAt: Date.now() + PROVIDER_CACHE_MS, result });
  return result;
};

const getJobicyJobs = async () => {
  const params = new URLSearchParams({ count: 100, geo: "usa", tag: "engineering" });
  const response = await requestJson(`https://jobicy.com/api/jobs?${params}`, "Jobicy");
  return rows(response?.jobs)
    .map((job) =>
      normalizeJob({
        source: "Jobicy",
        sourceId: job.id,
        title: job.jobTitle,
        company: job.companyName,
        location: job.jobGeo,
        employmentType: job.jobType,
        seniority: job.jobLevel,
        salaryMin: job.salaryMin,
        salaryMax: job.salaryMax,
        salaryCurrency: job.salaryCurrency,
        salaryPeriod: job.salaryPeriod,
        publishedAt: job.pubDate,
        fullLink: job.url,
      }),
    );
};

const getHimalayasJobs = async () => {
  const urls = SEARCH_TERMS.map((q) => {
    const params = new URLSearchParams({ q, country: "US", sort: "recent" });
    return `https://himalayas.app/jobs/api/search?${params}`;
  });
  const responses = await Promise.all(
    urls.map((url) => requestJson(url, "Himalayas")),
  );
  return responses
    .flatMap((response) => rows(response?.jobs))
    .map((job) =>
      normalizeJob({
        source: "Himalayas",
        sourceId: job.guid,
        title: job.title,
        company: job.companyName,
        location: rows(job.locationRestrictions).map(({ name }) => name).filter(Boolean).join(", "),
        employmentType: job.employmentType,
        seniority: Array.isArray(job.seniority) ? job.seniority.join(", ") : job.seniority,
        salaryMin: job.minSalary,
        salaryMax: job.maxSalary,
        salaryCurrency: job.currency,
        salaryPeriod: job.salaryPeriod,
        publishedAt: Number.isFinite(job.pubDate) ? job.pubDate * 1000 : undefined,
        fullLink: job.applicationLink,
      }),
    );
};

const getAdzunaJobs = async () => {
  const { ADZUNA_APP_ID, ADZUNA_APP_KEY } = process.env;
  if (!ADZUNA_APP_ID || !ADZUNA_APP_KEY) {
    return [];
  }
  const urls = SEARCH_TERMS.map((what) => {
    const params = new URLSearchParams({
      app_id: ADZUNA_APP_ID,
      app_key: ADZUNA_APP_KEY,
      results_per_page: 50,
      what,
      where: "remote",
      sort_by: "date",
      "content-type": "application/json",
    });
    return `https://api.adzuna.com/v1/api/jobs/us/search/1?${params}`;
  });
  const responses = await Promise.all(
    urls.map((url) => requestJson(url, "Adzuna")),
  );
  return responses
    .flatMap((response) => rows(response?.results))
    .map((job) =>
      normalizeJob({
        source: "Adzuna",
        sourceId: job.id,
        title: job.title,
        company: job.company?.display_name,
        location: job.location?.display_name,
        employmentType: [job.contract_time, job.contract_type]
          .filter(Boolean)
          .join(" / "),
        salaryMin: job.salary_min,
        salaryMax: job.salary_max,
        publishedAt: job.created,
        fullLink: job.redirect_url,
      }),
    );
};

const getGreenhouseJobs = async () => {
  const boards = splitEnvList(process.env.GREENHOUSE_BOARDS);
  const responses = await Promise.all(
    boards.map(async (board) => ({
      board,
      response: await requestJson(
        `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(
          board,
        )}/jobs?content=true`,
        `Greenhouse:${board}`,
      ),
    })),
  );
  return responses.flatMap(({ board, response }) =>
    rows(response?.jobs).map((job) =>
      normalizeJob({
        source: `Greenhouse:${board}`,
        sourceId: job.id,
        title: job.title,
        company: board,
        location: job.location?.name,
        publishedAt: job.updated_at,
        fullLink: job.absolute_url,
      }),
    ),
  );
};

const getLeverJobs = async () => {
  const sites = splitEnvList(process.env.LEVER_SITES);
  const responses = await Promise.all(
    sites.map(async (site) => ({
      site,
      response: await requestJson(
        `https://api.lever.co/v0/postings/${encodeURIComponent(site)}?mode=json`,
        `Lever:${site}`,
      ),
    })),
  );
  return responses.flatMap(({ site, response }) =>
    rows(response).map((job) =>
      normalizeJob({
        source: `Lever:${site}`,
        sourceId: job.id,
        title: job.text,
        company: site,
        location: job.categories?.location,
        employmentType: job.categories?.commitment,
        publishedAt: job.createdAt,
        fullLink: job.hostedUrl || job.applyUrl,
      }),
    ),
  );
};

const getAshbyJobs = async () => {
  const boards = splitEnvList(process.env.ASHBY_BOARDS);
  const responses = await Promise.all(
    boards.map(async (board) => ({
      board,
      response: await requestJson(
        `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(
          board,
        )}?includeCompensation=true`,
        `Ashby:${board}`,
      ),
    })),
  );
  return responses.flatMap(({ board, response }) =>
    rows(response?.jobs).map((job) =>
      normalizeJob({
        source: `Ashby:${board}`,
        sourceId: job.jobUrl || job.applyUrl,
        title: job.title,
        company: board,
        location: job.location,
        employmentType: job.employmentType,
        salaryMin: job.compensation?.minValue,
        salaryMax: job.compensation?.maxValue,
        salaryCurrency: job.compensation?.currencyCode,
        publishedAt: job.publishedAt || job.updatedAt,
        fullLink: job.jobUrl || job.applyUrl,
      }),
    ),
  );
};

const getProviderJobs = async () => {
  if (process.env.JOB_SOURCE_PILOT !== "true") return [];
  const results = await Promise.allSettled([
    getJobicyJobs(),
    getHimalayasJobs(),
    getAdzunaJobs(),
    getGreenhouseJobs(),
    getLeverJobs(),
    getAshbyJobs(),
  ]);
  return results.flatMap((result) =>
    result.status === "fulfilled" ? result.value.filter(Boolean) : [],
  );
};

module.exports = {
  getProviderJobs,
};
