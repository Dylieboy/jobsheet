const assert = require("node:assert/strict");
const test = require("node:test");
const auth = require("../lib/auth");
const redis = require("../lib/redis");
const supabase = require("../lib/supabase");

let supabaseClient;
auth.isAuthenticated = () => true;
redis.getRedis = async () => {
  throw new Error("Redis should not be used by the Supabase provider.");
};
supabase.getSupabase = () => supabaseClient;

const handleJobs = require("../api/jobs");

function createResponse() {
  return {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

async function withSupabaseProvider(client, callback) {
  const previousProvider = process.env.JOB_STORAGE_PROVIDER;
  supabaseClient = client;
  process.env.JOB_STORAGE_PROVIDER = "supabase";
  try {
    await callback();
  } finally {
    if (previousProvider === undefined) delete process.env.JOB_STORAGE_PROVIDER;
    else process.env.JOB_STORAGE_PROVIDER = previousProvider;
  }
}

test("Supabase GET returns persisted Job Card payloads", async () => {
  const jobs = [{ id: "draft-1", revision: 3, pages: {} }];
  await withSupabaseProvider({
    from(table) {
      assert.equal(table, "job_cards");
      return {
        select(columns) {
          assert.equal(columns, "payload");
          return {
            async order(column, options) {
              assert.equal(column, "updated_at");
              assert.deepEqual(options, { ascending: false });
              return { data: jobs.map((payload) => ({ payload })), error: null };
            }
          };
        }
      };
    }
  }, async () => {
    const response = createResponse();
    await handleJobs({ method: "GET" }, response);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { jobs });
  });
});

test("Supabase PUT uses the revision-checked save RPC", async () => {
  const job = { id: "draft-1", revision: 4, pages: {} };
  let call;
  await withSupabaseProvider({
    async rpc(name, parameters) {
      call = { name, parameters };
      return { data: { ok: true, job }, error: null };
    }
  }, async () => {
    const response = createResponse();
    await handleJobs({ method: "PUT", body: { job, expectedRevision: 3 } }, response);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { ok: true, job });
    assert.deepEqual(call, {
      name: "save_job",
      parameters: { p_job: job, p_expected_revision: 3 }
    });
  });
});

test("Supabase PUT reports stale revisions without claiming a save", async () => {
  await withSupabaseProvider({
    async rpc() {
      return { data: { ok: false, revision: 4 }, error: null };
    }
  }, async () => {
    const response = createResponse();
    await handleJobs({
      method: "PUT",
      body: { job: { id: "draft-1", revision: 3 }, expectedRevision: 3 }
    }, response);
    assert.equal(response.statusCode, 409);
    assert.equal(response.body.ok, undefined);
    assert.match(response.body.error, /changed elsewhere/);
  });
});
