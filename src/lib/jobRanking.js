const HIGH_VALUE_TERMS = [
  "ai consultant",
  "artificial intelligence consultant",
  "generative ai",
  "genai",
  "ai transformation",
  "ai solutions architect",
  "solutions architect",
  "enterprise architect",
  "software architect",
  "engineering manager",
  "director of engineering",
  "principal engineer",
  "staff engineer",
  "fractional cto",
  "technical advisor",
  "professional services",
  "forward deployed",
];

const SIDE_GIG_TERMS = [
  "contract",
  "consultant",
  "consulting",
  "fractional",
  "part time",
  "project based",
  "1099",
];

const normalizeText = (value) =>
  (value || "")
    .toString()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const getJobMatchScore = (job) => {
  const title = normalizeText(job.title);
  const searchable = normalizeText(
    [job.title, job.description, job.employmentType, job.seniority].join(" "),
  );
  return (
    HIGH_VALUE_TERMS.reduce((score, term) => {
      const normalizedTerm = normalizeText(term);
      return (
        score +
        ((` ${title} `).includes(` ${normalizedTerm} `)
          ? 8
          : (` ${searchable} `).includes(` ${normalizedTerm} `)
            ? 3
            : 0)
      );
    }, 0) +
    SIDE_GIG_TERMS.reduce((score, term) => {
      const normalizedTerm = normalizeText(term);
      return score + ((` ${searchable} `).includes(` ${normalizedTerm} `) ? 4 : 0);
    }, 0)
  );
};

const dedupeAndRankJobs = (jobs) => {
  const seenLinks = new Set();
  return jobs
    .filter((job) => {
      if (!job?.fullLink || !job?.title) {
        return false;
      }
      if (seenLinks.has(job.fullLink)) return false;
      seenLinks.add(job.fullLink);
      return true;
    })
    .map((job) => ({ ...job, matchScore: getJobMatchScore(job) }))
    .sort(
      (a, b) =>
        b.matchScore - a.matchScore ||
        (Date.parse(b.publishedAt ?? b.createdDate) || 0) -
          (Date.parse(a.publishedAt ?? a.createdDate) || 0),
    );
};

module.exports = {
  dedupeAndRankJobs,
  getJobMatchScore,
};
