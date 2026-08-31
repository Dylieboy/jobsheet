const STORAGE_KEY = "iesJobSheetDraft";
const SUBMISSIONS_KEY = "iesJobSheetSubmissions";

function pageKey() {
  return document.body.dataset.page || location.pathname.split("/").pop() || "page";
}

function controlKey(control, index) {
  return control.name || control.id || `${control.tagName.toLowerCase()}-${index}`;
}

function pageSnapshot() {
  const copy = document.querySelector("main")?.cloneNode(true);
  if (!copy) return "";
  copy.querySelectorAll("input, textarea, select").forEach((control) => {
    if (control.type === "checkbox" || control.type === "radio") {
      control.toggleAttribute("checked", control.checked);
    } else if (control.tagName === "TEXTAREA") {
      control.textContent = control.value;
    } else if (control.tagName === "SELECT") {
      control.querySelectorAll("option").forEach((option) => option.toggleAttribute("selected", option.selected));
    } else {
      control.setAttribute("value", control.value);
    }
    if (control.dataset.signatureValue && control.value.startsWith("data:image/")) {
      const image = document.createElement("img");
      image.src = control.value;
      image.alt = "Drawn signature";
      image.style.cssText = "max-width: 240px; max-height: 90px; display: block;";
      control.parentElement.appendChild(image);
    }
  });
  return copy.outerHTML;
}

function saveDraft() {
  const draft = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
  const page = pageKey();
  draft[page] = { fields: {}, snapshot: pageSnapshot() };
  document.querySelectorAll("input, select, textarea").forEach((control, index) => {
    const key = controlKey(control, index);
    draft[page].fields[key] = control.type === "checkbox" || control.type === "radio"
      ? control.checked
      : control.value;
  });
  localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
}

function restoreDraft() {
  const draft = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
  const savedPage = draft[pageKey()] || {};
  const pageDraft = savedPage.fields || savedPage;
  document.querySelectorAll("input, select, textarea").forEach((control, index) => {
    const value = pageDraft[controlKey(control, index)];
    if (value === undefined) return;
    if (control.type === "checkbox" || control.type === "radio") control.checked = value;
    else control.value = value;
  });
}

function getDraft() {
  return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
}

function saveSubmission() {
  saveDraft();
  const submissions = JSON.parse(localStorage.getItem(SUBMISSIONS_KEY) || "[]");
  const draft = getDraft();
  const jobPage = draft["new-submission.html"] || draft["index.html"] || {};
  const job = jobPage.fields || jobPage;
  submissions.unshift({
    id: Date.now().toString(),
    createdAt: new Date().toISOString(),
    customer: job.customer || "Unnamed customer",
    invoice: job.invoice || "No invoice number",
    location: job.location || "No site location",
    draft
  });
  localStorage.setItem(SUBMISSIONS_KEY, JSON.stringify(submissions));
  localStorage.removeItem(STORAGE_KEY);
  window.location.href = "submissions.html?saved=1";
}

function printSubmission() {
  window.print();
}

document.addEventListener("DOMContentLoaded", () => {
  restoreDraft();
  document.querySelectorAll("input, select, textarea").forEach((control) => {
    control.addEventListener("input", saveDraft);
    control.addEventListener("change", saveDraft);
  });
});

window.saveDraft = saveDraft;
window.saveSubmission = saveSubmission;
window.printSubmission = printSubmission;
