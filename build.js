const fs = require("fs");
const path = require("path");

const publicDir = path.join(__dirname, "public");
if (!fs.existsSync(publicDir)) fs.mkdirSync(publicDir);

for (const file of fs.readdirSync(__dirname)) {
  if (!/^(index|new-submission|submissions|risk-assessment|jsa|approvals|timesheet|consumables)\.html$/.test(file) &&
      !/^app\.(css|js)$/.test(file) &&
      !/^login\.(html|js)$/.test(file)) continue;
  fs.copyFileSync(path.join(__dirname, file), path.join(publicDir, file));
}

const logoCandidates = [
  path.join(process.env.USERPROFILE || "", "Downloads", "newLogo.jpeg"),
  path.join(process.env.USERPROFILE || "", "Downloads", "Vectra Engineering Logo.png")
];
const logo = logoCandidates.find((candidate) => fs.existsSync(candidate));
if (logo) fs.copyFileSync(logo, path.join(publicDir, "logo.jpg"));

const buildDir = path.join(publicDir, "build");
if (!fs.existsSync(buildDir)) fs.mkdirSync(buildDir);
const jspdfSource = path.join(__dirname, "node_modules", "jspdf", "dist", "jspdf.umd.min.js");
const html2canvasSource = path.join(__dirname, "node_modules", "html2canvas", "dist", "html2canvas.min.js");
if (fs.existsSync(jspdfSource)) fs.copyFileSync(jspdfSource, path.join(buildDir, "jspdf.umd.min.js"));
if (fs.existsSync(html2canvasSource)) fs.copyFileSync(html2canvasSource, path.join(buildDir, "html2canvas.min.js"));
