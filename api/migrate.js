const { isAuthenticated } = require("../lib/auth");
const { getRedis } = require("../lib/redis");
const { getSupabase } = require("../lib/supabase");

const PRODUCTION_JOBS_KEY = "vectra:jobs:vectraadmin";

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (!isAuthenticated(req)) return res.status(401).json({ error: "Please sign in." });
    if (process.env.ENABLE_REDIS_TO_SUPABASE_MIGRATION !== "true") {
      return res.status(404).json({ error: "Migration endpoint is disabled." });
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ error: "Method not allowed." });
    }
    if (req.body?.confirm !== "copy-production-redis") {
      return res.status(400).json({ error: "Explicit migration confirmation is required." });
    }

    const redis = await getRedis();
    const [saved, reservations] = await redis.multi()
      .hGetAll(PRODUCTION_JOBS_KEY)
      .hGetAll(`${PRODUCTION_JOBS_KEY}:invoice-reservations`)
      .exec();
    const jobs = Object.entries(saved).map(([id, value]) => {
      const job = JSON.parse(value);
      if (!job || String(job.id) !== id) throw new Error("Redis snapshot contains an invalid Job Card identity.");
      return job;
    });

    const supabase = getSupabase();
    const { data, error } = await supabase.rpc("import_redis_snapshot", {
      p_jobs: jobs,
      p_reservations: reservations
    });
    if (error) throw error;
    if (!data?.ok) {
      return res.status(409).json({ error: "Supabase already contains data; migration was not applied." });
    }

    return res.status(200).json({
      ok: true,
      migratedJobs: data.record_count,
      migratedReservations: data.reservation_count
    });
  } catch (error) {
    console.error("Redis-to-Supabase migration failed:", error);
    return res.status(500).json({ error: "Migration failed. Source Redis records were not deleted." });
  }
};
