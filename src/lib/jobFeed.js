const jobDate = (job) =>
  Date.parse(job.publishedAt ?? job.createdDate) || 0;

const newestUniqueJobs = (jobs) => {
  const seen = new Set();
  return jobs
    .filter((job) => job?.title && job.fullLink)
    .sort((a, b) => jobDate(b) - jobDate(a))
    .filter(({ fullLink }) => {
      if (seen.has(fullLink)) return false;
      seen.add(fullLink);
      return true;
    });
};

module.exports = { newestUniqueJobs };
