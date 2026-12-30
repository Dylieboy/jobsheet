const { isAuthenticated } = require("../lib/auth");
const { getRedis } = require("../lib/redis");
const { getSupabase } = require("../lib/supabase");

const SAVE_JOB_SCRIPT = `
  local saved = redis.call("HGET", KEYS[1], ARGV[1])
  local revision = 0
  if saved then
    local ok, existing = pcall(cjson.decode, saved)
    if ok then revision = tonumber(existing.revision) or 0 end
  end
  local expectedRevision = tonumber(ARGV[2])
  if expectedRevision == nil or expectedRevision ~= revision then
    return {0, tostring(revision)}
  end
  local job = cjson.decode(ARGV[3])
  job.revision = revision + 1
  job.updatedAt = ARGV[4]
  local encoded = cjson.encode(job)
  redis.call("HSET", KEYS[1], ARGV[1], encoded)
  redis.call("HDEL", KEYS[2], ARGV[1])
  return {1, tostring(job.revision), encoded}
`;

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (!isAuthenticated(req)) return res.status(401).json({ error: "Please sign in." });
    const provider = process.env.JOB_STORAGE_PROVIDER || "redis";
    if (!["redis", "supabase"].includes(provider)) throw new Error("Unsupported Job Card storage provider.");
    const useSupabase = provider === "supabase";
    const client = useSupabase ? getSupabase() : await getRedis();
    const environment = process.env.VERCEL_ENV || "development";
    const key = environment === "production" ? "vectra:jobs:vectraadmin" : `vectra:jobs:vectraadmin:${environment}`;

    if (req.method === "GET") {
      if (useSupabase) {
        const { data, error } = await client
          .from("job_cards")
          .select("payload")
          .order("updated_at", { ascending: false });
        if (error) throw error;
        return res.status(200).json({ jobs: data.map((row) => row.payload) });
      }
      const saved = await client.hGetAll(key);
      const jobs = Object.values(saved).map((value) => { try { return JSON.parse(value); } catch { return null; } }).filter(Boolean);
      jobs.sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
      return res.status(200).json({ jobs });
    }

    if (req.method === "POST" && req.body?.action === "next-invoice") {
      if (useSupabase) {
        const jobId = String(req.body.jobId || "");
        if (!/^[\w-]{1,80}$/.test(jobId)) return res.status(400).json({ error: "Invalid Job Card ID." });
        const { data: invoice, error } = await client.rpc("reserve_next_invoice", { p_job_id: jobId });
        if (error) throw error;
        return res.status(200).json({ invoice });
      }
      const saved = await client.hGetAll(key);
      const jobs = Object.values(saved).map((value) => {
        try { return JSON.parse(value); } catch { return null; }
      }).filter(Boolean);
      const samples = jobs
        .map((job) => job.pages?.["new-submission.html"]?.fields?.invoice)
        .filter((value) => typeof value === "string" && value.trim())
        .map((value) => value.trim());
      const parsed = samples.map((value) => {
        const match = value.match(/^([^\d]*)(\d+)([^\d]*)$/);
        return match ? { prefix: match[1], number: Number(match[2]), suffix: match[3], width: match[2].length } : null;
      }).filter(Boolean);
      const reservationKey = `${key}:invoice-reservations`;
      const reservationJobIds = new Set(jobs.map((job) => String(job.id)));
      const reservationEntries = await client.hGetAll(reservationKey);
      const activeReservations = Object.entries(reservationEntries)
        .filter(([id]) => reservationJobIds.has(id))
        .map(([, value]) => value);
      const used = new Set([...parsed.map((item) => item.number), ...activeReservations.map((value) => {
        const match = String(value).match(/^([^\d]*)(\d+)([^\d]*)$/);
        return match ? Number(match[2]) : null;
      }).filter((number) => Number.isFinite(number))]);
      let next = 1;
      while (used.has(next)) next += 1;
      const style = parsed.find((item) => item.number === Math.max(...parsed.map((entry) => entry.number))) || parsed[0];
      const width = style?.width || 3;
      const prefix = style?.prefix || "";
      const suffix = style?.suffix || "";
      const invoice = `${prefix}${String(next).padStart(width, "0")}${suffix}`;
      const jobId = String(req.body.jobId || "");
      if (/^[\w-]{1,80}$/.test(jobId)) await client.hSet(reservationKey, jobId, invoice);
      return res.status(200).json({ invoice });
    }

    if (req.method === "PUT") {
      const job = req.body && req.body.job;
      if (!job || !/^[\w-]{1,80}$/.test(String(job.id || ""))) return res.status(400).json({ error: "Invalid Job Card." });
      const expectedRevision = Number(req.body.expectedRevision ?? job.revision ?? 0);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) return res.status(400).json({ error: "Invalid Job Card revision." });
      if (useSupabase) {
        const { data: result, error } = await client.rpc("save_job", {
          p_job: job,
          p_expected_revision: expectedRevision
        });
        if (error) throw error;
        if (!result?.ok) {
          return res.status(409).json({ error: "This Job Card changed elsewhere. Reload it before saving more changes." });
        }
        return res.status(200).json({ ok: true, job: result.job });
      }
      const result = await client.eval(SAVE_JOB_SCRIPT, {
        keys: [key, `${key}:invoice-reservations`],
        arguments: [String(job.id), String(expectedRevision), JSON.stringify(job), new Date().toISOString()]
      });
      if (Number(result[0]) !== 1) {
        return res.status(409).json({ error: "This Job Card changed elsewhere. Reload it before saving more changes." });
      }
      const savedJob = JSON.parse(result[2]);
      return res.status(200).json({ ok: true, job: savedJob });
    }

    if (req.method === "DELETE") {
      const id = String((req.query && req.query.id) || "");
      if (!/^[\w-]{1,80}$/.test(id)) return res.status(400).json({ error: "Invalid Job Card ID." });
      if (useSupabase) {
        const { error } = await client.rpc("delete_job", { p_job_id: id });
        if (error) throw error;
        return res.status(200).json({ ok: true });
      }
      await client.hDel(key, id);
      await client.hDel(`${key}:invoice-reservations`, id);
      return res.status(200).json({ ok: true });
    }
    res.setHeader("Allow", "GET, POST, PUT, DELETE");
    return res.status(405).json({ error: "Method not allowed" });
  } catch (error) {
    console.error("Job Card request failed:", error);
    return res.status(500).json({ error: "Could not access Job Cards." });
  }
};
