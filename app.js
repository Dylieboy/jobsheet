const JOBS_KEY = "vectraEngineeringJobCards";
const ACTIVE_JOB_KEY = "vectraEngineeringActiveJob";
const SUBMISSIONS_KEY = "iesJobSheetSubmissions";
let leaving = false;
const JOBS_API = "/api/jobs";
const AUTOSAVE_DELAY = 500;
let autosaveTimer;
let saveQueue = Promise.resolve();
let saveWaiters = [];

if (!window.bootstrap) {
  window.bootstrap = {
    Modal: function(element) {
      return {
        show() {
          element.classList.add("show");
          document.body.style.overflow = "hidden";
          element.dispatchEvent(new Event("shown.bs.modal"));
        },
        hide() {
          element.classList.remove("show");
          document.body.style.overflow = "";
          element.dispatchEvent(new Event("hidden.bs.modal"));
        }
      };
    }
  };
}

document.addEventListener("click", (event) => {
  if (!event.target.closest('[data-bs-dismiss="modal"]')) return;
  const modal = event.target.closest(".modal");
  if (modal) {
    modal.classList.remove("show");
    document.body.style.overflow = "";
  }
});

async function syncJobsFromServer() {
  const response = await fetch(JOBS_API);
  if (response.status === 401) {
    window.location.replace("login.html");
    return null;
  }
  if (!response.ok) throw new Error("Could not load Job Cards.");
  const data = await response.json();
  const serverJobs = data.jobs || [];
  const pendingJobs = readJobs().filter((job) => job.syncPending);
  const jobsById = new Map(serverJobs.map((job) => [job.id, job]));
  pendingJobs.forEach((job) => jobsById.set(job.id, job));
  const jobs = Array.from(jobsById.values()).sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
  localStorage.setItem(JOBS_KEY, JSON.stringify(jobs));
  const activeJob = jobs.find((job) => job.id === currentJobId());
  if (activeJob && !activeJob.syncPending) setSaveStatus("saved");
  window.dispatchEvent(new CustomEvent("vectra-jobs-loaded", { detail: jobs }));
  return jobs;
}

async function saveJobToServer(job, revision) {
  const response = await fetch(JOBS_API, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ job, expectedRevision: revision }),
    credentials: "same-origin"
  });
  if (response.status === 401) {
    window.location.replace("login.html");
  }
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || "Could not save Job Card.");
  }
  return response.json();
}

function setSaveStatus(status, message) {
  const indicator = document.getElementById("jobSaveStatus");
  if (!indicator) return;
  const labels = {
    saving: "Saving...",
    saved: "Saved",
    failed: "Save failed"
  };
  indicator.textContent = message || labels[status];
  indicator.dataset.state = status;
}

function storeJobs(jobs) {
  localStorage.setItem(JOBS_KEY, JSON.stringify(jobs));
}

function persistLocally(job) {
  const jobs = readJobs();
  const existingIndex = jobs.findIndex((item) => item.id === job.id);
  if (existingIndex === -1) jobs.unshift(job);
  else jobs[existingIndex] = job;
  storeJobs(jobs);
}

function drainSaveQueue() {
  if (autosaveTimer) {
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
  }
  if (!saveWaiters.length) return saveQueue;

  const waiters = saveWaiters.splice(0);
  const jobId = waiters[0].jobId;
  const operation = saveQueue.catch(() => {}).then(async () => {
    const job = readJobs().find((item) => item.id === jobId);
    if (!job) throw new Error("The Job Card draft is no longer available.");
    const localVersion = job.localVersion || 0;
    const payload = { ...job };
    delete payload.syncPending;
    delete payload.localVersion;
    const result = await saveJobToServer(payload, job.revision || 0);
    const latest = readJobs().find((item) => item.id === jobId);
    if (latest) {
      latest.revision = result.job?.revision ?? latest.revision ?? 0;
      latest.syncPending = (latest.localVersion || 0) !== localVersion;
      if (!latest.syncPending) latest.updatedAt = result.job?.updatedAt || latest.updatedAt;
      persistLocally(latest);
      if (currentJobId() === jobId) {
        setSaveStatus(latest.syncPending ? "saving" : "saved");
      }
    }
  });
  saveQueue = operation;
  operation.then(
    () => waiters.forEach((waiter) => waiter.resolve()),
    (error) => {
      if (currentJobId() === jobId) setSaveStatus("failed");
      waiters.forEach((waiter) => waiter.reject(error));
    }
  );
  return operation;
}

function scheduleServerSave(jobId, immediate) {
  const promise = new Promise((resolve, reject) => saveWaiters.push({ jobId, resolve, reject }));
  setSaveStatus("saving");
  if (autosaveTimer) clearTimeout(autosaveTimer);
  if (immediate) {
    autosaveTimer = null;
    drainSaveQueue().catch(() => {});
  } else {
    autosaveTimer = setTimeout(() => drainSaveQueue().catch(() => {}), AUTOSAVE_DELAY);
  }
  return promise;
}

async function flushPendingSave() {
  if (saveWaiters.length) {
    await drainSaveQueue();
  } else {
    const job = currentJob();
    if (job?.syncPending) await scheduleServerSave(job.id, true);
    else await saveQueue;
  }
}

function pageKey() {
  return document.body.dataset.page || location.pathname.split("/").pop() || "page";
}

function controlKey(control, index) {
  if (control.type === "radio") {
    return `${control.name || control.id || `radio-${index}`}:${control.value}`;
  }
  return control.name || control.id || `${control.tagName.toLowerCase()}-${index}`;
}

function readJobs() {
  try {
    return JSON.parse(localStorage.getItem(JOBS_KEY) || "[]");
  } catch (error) {
    console.error("Unable to read saved job cards.", error);
    return [];
  }
}

function currentJobId() {
  return new URLSearchParams(location.search).get("job") || localStorage.getItem(ACTIVE_JOB_KEY);
}

function currentJob() {
  return readJobs().find((job) => job.id === currentJobId());
}

function pageSnapshot() {
  const copy = document.querySelector("main")?.cloneNode(true);
  if (!copy) return "";
  copy.querySelectorAll("input, textarea, select").forEach((control) => {
    if (control.dataset.signatureValue && control.value.startsWith("data:image/")) {
      const signature = document.createElement("img");
      signature.src = control.value;
      signature.alt = "Signature";
      signature.style.cssText = "display:block;width:180px;height:70px;object-fit:contain;border:1px solid #777;background:#fff";
      control.replaceWith(signature);
      return;
    }
    if (control.type === "checkbox" || control.type === "radio") {
      if (control.type === "radio") {
        const matchingLabel = control.id
          ? Array.from(copy.querySelectorAll("label")).find((label) => label.htmlFor === control.id)
          : null;
        const labelText = matchingLabel?.textContent.trim();
        if (matchingLabel) matchingLabel.remove();
        if (!control.checked) {
          control.remove();
          return;
        }
        const answer = document.createElement("span");
        answer.textContent = labelText || (control.value === "yes" ? "Yes" : "No");
        answer.style.cssText = "display:inline-block;padding:0 2mm";
        control.replaceWith(answer);
      } else {
        const matchingLabel = control.id
          ? Array.from(copy.querySelectorAll("label")).find((label) => label.htmlFor === control.id)
          : null;
        if (matchingLabel) matchingLabel.remove();
        if (!control.checked) {
          control.remove();
          return;
        }
        const answer = document.createElement("span");
        answer.textContent = "Yes";
        answer.style.cssText = "display:inline-block;padding:0 2mm";
        control.replaceWith(answer);
      }
    } else if (control.tagName === "TEXTAREA") {
      control.textContent = control.value;
    } else if (control.tagName === "SELECT") {
      control.querySelectorAll("option").forEach((option) => option.toggleAttribute("selected", option.selected));
    } else {
      control.setAttribute("value", control.value);
    }
  });
  return copy.outerHTML;
}

function createJob() {
  const existingJobs = readJobs();
  const nextNumber = existingJobs.reduce((highest, item) => {
    const parsed = Number.parseInt(item.jobNumber, 10);
    return Number.isFinite(parsed) ? Math.max(highest, parsed) : highest;
  }, 0) + 1;
  const job = {
    id: window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    jobNumber: nextNumber,
    status: "working",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    localVersion: 0,
    syncPending: true,
    pages: {}
  };
  persistLocally(job);
  localStorage.setItem(ACTIVE_JOB_KEY, job.id);
  return job;
}

function ensureCurrentJob() {
  const existing = currentJob();
  if (existing) {
    localStorage.setItem(ACTIVE_JOB_KEY, existing.id);
    return existing;
  }
  if (currentJobId()) return null;
  return createJob();
}

async function saveDraft() {
  const job = ensureCurrentJob();
  if (!job) {
    setSaveStatus("failed", "Draft could not be loaded");
    return false;
  }
  const page = pageKey();
  const savedPage = { fields: {}, snapshot: pageSnapshot() };
  document.querySelectorAll("input, select, textarea").forEach((control, index) => {
    const key = controlKey(control, index);
    savedPage.fields[key] = control.type === "checkbox" || control.type === "radio"
      ? control.checked
      : control.value;
  });
  job.pages[page] = savedPage;
  job.updatedAt = new Date().toISOString();
  job.localVersion = (job.localVersion || 0) + 1;
  job.syncPending = true;
  persistLocally(job);
  localStorage.setItem(ACTIVE_JOB_KEY, job.id);
  return scheduleServerSave(job.id, false).catch((error) => {
    console.error("Unable to save Job Card draft.", error);
    return false;
  });
}

function restoreDraft() {
  const job = currentJob();
  const savedPage = job?.pages?.[pageKey()] || {};
  const pageDraft = savedPage.fields || savedPage;
  document.querySelectorAll("input, select, textarea").forEach((control, index) => {
    const value = pageDraft[controlKey(control, index)];
    if (value === undefined) return;
    if (control.type === "checkbox" || control.type === "radio") control.checked = value;
    else control.value = value;
  });
}

function jobSummary(job) {
  const fields = job.pages?.["new-submission.html"]?.fields || {};
  return {
    jobNumber: job.jobNumber || 0,
    customer: fields.customer || "Customer not entered",
    invoice: fields.invoice || "No invoice number",
    location: fields.location || "No site location"
  };
}

async function updateJobStatus(status) {
  await saveDraft();
  await flushPendingSave();
  const job = currentJob();
  if (!job) return;
  const previousStatus = job.status;
  job.status = status;
  job.updatedAt = new Date().toISOString();
  job.localVersion = (job.localVersion || 0) + 1;
  job.syncPending = true;
  persistLocally(job);
  try {
    await scheduleServerSave(job.id, true);
  } catch (error) {
    const unsavedJob = currentJob();
    if (unsavedJob) {
      unsavedJob.status = previousStatus;
      unsavedJob.localVersion = (unsavedJob.localVersion || 0) + 1;
      unsavedJob.syncPending = true;
      persistLocally(unsavedJob);
    }
    throw error;
  }
  if (status === "submitted") {
    localStorage.removeItem(ACTIVE_JOB_KEY);
  }
}

async function closeJobCard() {
  try {
    await saveDraft();
    await flushPendingSave();
    localStorage.removeItem(ACTIVE_JOB_KEY);
    leaving = true;
    window.location.href = "submissions.html";
  } catch (error) {
    setSaveStatus("failed");
    alert(`This Job Card could not be saved. It has been kept on this device; please try again before closing.\n\n${error.message}`);
  }
}

async function saveSubmission() {
  const invalidDateControl = Array.from(document.querySelectorAll('input[type="date"]')).find((control) => {
    if (!control.value) return false;
    if (control.min && control.value < control.min) return true;
    if (control.max && control.value > control.max) return true;
    return false;
  });
  if (invalidDateControl) {
    invalidDateControl.focus();
    alert("Please choose a valid date.");
    return;
  }
  const startDate = document.querySelector('[name="start_date"]');
  const endDate = document.querySelector('[name="end_date"]');
  if (startDate?.value && endDate?.value && endDate.value < startDate.value) {
    endDate.focus();
    alert("The End Date cannot be before the Start Date.");
    return;
  }
  const submittedJobId = currentJobId();
  const existingJob = readJobs().find((item) => item.id === submittedJobId);
  if (existingJob?.status === "submitted") {
    window.location.href = "submissions.html?saved=1";
    return;
  }
  try {
    await updateJobStatus("submitted");
  } catch (error) {
    alert(`Could not submit this Job Card because it was not saved.\n\n${error.message}`);
    return;
  }
  const job = readJobs().find((item) => item.id === submittedJobId);
  if (!job) return;
  const summary = jobSummary(job);
  const submissions = JSON.parse(localStorage.getItem(SUBMISSIONS_KEY) || "[]");
  submissions.unshift({ ...summary, id: job.id, createdAt: job.updatedAt, draft: job.pages, emailSent: false });
  localStorage.setItem(SUBMISSIONS_KEY, JSON.stringify(submissions.filter((item, index, list) => list.findIndex((entry) => entry.id === item.id) === index)));
  leaving = true;
  window.location.href = `submissions.html?saved=1&share=${encodeURIComponent(job.id)}`;
}

async function saveBeforeNavigation(event) {
  const link = event.currentTarget;
  if (!currentJob() || !link.href || link.origin !== location.origin) return;
  event.preventDefault();
  try {
    await saveDraft();
    await flushPendingSave();
    leaving = true;
    window.location.href = link.href;
  } catch (error) {
    setSaveStatus("failed");
    alert(`This Job Card could not be saved. You have not been navigated away.\n\n${error.message}`);
  }
}

async function fillNextInvoiceNumber() {
  const input = document.querySelector('[name="invoice"]');
  if (!input || input.value.trim()) return;

  let jobs = readJobs();
  try {
    const response = await fetch(JOBS_API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "next-invoice", jobId: currentJobId() })
    });
    if (response.ok) {
      const data = await response.json();
      if (data.invoice) {
        input.value = data.invoice;
        saveDraft();
        return;
      }
    }
  } catch (error) {
    console.error("Unable to read shared invoice numbers.", error);
  }

  const samples = jobs
    .map((job) => job.pages?.["new-submission.html"]?.fields?.invoice)
    .filter((value) => typeof value === "string" && value.trim())
    .map((value) => value.trim());

  const parsed = samples.map((value) => {
    const match = value.match(/^([^\d]*)(\d+)([^\d]*)$/);
    return match ? { value, prefix: match[1], number: Number(match[2]), suffix: match[3], width: match[2].length } : null;
  }).filter(Boolean);

  const used = new Set(parsed.map((item) => item.number));
  let next = 1;
  while (used.has(next)) next += 1;

  const style = parsed.find((item) => item.number === Math.max(...parsed.map((entry) => entry.number))) || parsed[0];
  input.value = style
    ? `${style.prefix}${String(next).padStart(style.width || 3, "0")}${style.suffix}`
    : String(next).padStart(3, "0");
  saveDraft();
}

document.addEventListener("DOMContentLoaded", async () => {
  if (pageKey() !== "index.html" && pageKey() !== "submissions.html" && pageKey() !== "login.html") {
    addJobCardControls();
  }
  if (pageKey() !== "login.html") {
    try {
      await syncJobsFromServer();
    } catch (error) {
      console.error(error);
      setSaveStatus("failed", "Could not verify saved Job Cards");
    }
  }
  if (pageKey() === "new-submission.html" && !new URLSearchParams(location.search).get("job")) {
    const job = createJob();
    history.replaceState(null, "", `new-submission.html?job=${encodeURIComponent(job.id)}`);
    await scheduleServerSave(job.id, true).catch((error) => {
      console.error("Unable to create Job Card draft on the server.", error);
      setSaveStatus("failed");
    });
  } else if (pageKey() !== "index.html" && pageKey() !== "submissions.html") {
    ensureCurrentJob();
  }
  if (new URLSearchParams(location.search).get("edit") === "1") {
    const job = currentJob();
    if (job && job.status === "submitted") {
      job.status = "working";
      localStorage.setItem(ACTIVE_JOB_KEY, job.id);
      const jobs = readJobs().map((item) => item.id === job.id ? job : item);
      job.localVersion = (job.localVersion || 0) + 1;
      job.syncPending = true;
      storeJobs(jobs);
      scheduleServerSave(job.id, true).catch((error) => console.error("Unable to reopen submitted Job Card.", error));
    }
  }
  restoreDraft();
  if (pageKey() === "new-submission.html") {
    const job = currentJob();
    const numberControl = document.querySelector('[name="job_number"]');
    if (job && numberControl) numberControl.value = String(job.jobNumber);
    await fillNextInvoiceNumber();
  }
  bindDraftControls();
  const draft = currentJob();
  if (draft?.syncPending && pageKey() !== "submissions.html") {
    scheduleServerSave(draft.id, false).catch(() => {});
  } else if (!draft && pageKey() !== "new-submission.html" && pageKey() !== "submissions.html") {
    setSaveStatus("failed", "Draft could not be loaded");
  }
  const activeJobId = currentJobId();
  document.querySelectorAll("a[href]:not([href^='#']):not([href^='mailto:'])").forEach((link) => {
    if (activeJobId && pageKey() !== "submissions.html" && /\.html(?:$|\?)/i.test(link.getAttribute("href") || "")) {
      const target = new URL(link.getAttribute("href"), location.href);
      if (!target.searchParams.has("job")) {
        target.searchParams.set("job", activeJobId);
        link.href = `${target.pathname.split("/").pop()}${target.search}${target.hash}`;
      }
    }
    link.addEventListener("click", saveBeforeNavigation);
  });
  window.addEventListener("beforeunload", (event) => {
    if (!leaving && currentJob()?.syncPending) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
});

function addJobCardControls() {
  const container = document.querySelector(".navbar .container-fluid");
  if (!container) return;
  const controls = document.createElement("div");
  controls.className = "job-save-controls";
  controls.innerHTML = '<span id="jobSaveStatus" role="status" aria-live="polite" data-state="saved">Saved</span><button type="button" class="job-close-button" aria-label="Close Job Card" title="Close Job Card">&times;</button>';
  container.append(controls);
  setSaveStatus("saving");
  controls.querySelector("button").addEventListener("click", closeJobCard);
}

function bindDraftControls() {
  document.querySelectorAll("input, select, textarea").forEach((control) => {
    if (control.dataset.draftBound) return;
    control.dataset.draftBound = "true";
    if (control.type === "date") {
      const today = new Date();
      const localToday = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
      control.min = localToday;
    }
    control.addEventListener("input", () => { saveDraft(); });
    control.addEventListener("change", () => { saveDraft(); });
  });
  const startDate = document.querySelector('[name="start_date"]');
  const endDate = document.querySelector('[name="end_date"]');
  if (startDate && endDate) {
    const syncDateRange = () => {
      endDate.min = startDate.value || endDate.min;
      if (startDate.value && endDate.value && endDate.value < startDate.value) endDate.value = "";
    };
    startDate.addEventListener("change", syncDateRange);
    syncDateRange();
  }
}

window.saveDraft = saveDraft;
window.saveSubmission = saveSubmission;
window.printSubmission = () => window.print();
window.bindDraftControls = bindDraftControls;
