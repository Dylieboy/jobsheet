const { createClient } = require("redis");

const redis = createClient({ url: process.env.REDIS_URL });
redis.on("error", (error) => console.error("Redis client error:", error));

let connection;
async function getRedis() {
  if (!process.env.REDIS_URL) throw new Error("REDIS_URL is not configured.");
  if (!redis.isOpen) {
    connection ||= redis.connect().catch((error) => { connection = null; throw error; });
    await connection;
  }
  return redis;
}

module.exports = { getRedis };
