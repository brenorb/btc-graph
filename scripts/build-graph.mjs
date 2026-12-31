import fs from "node:fs";
import path from "node:path";

import { writeNodeInfoPages } from "./lib/node-info-pages.mjs";
import {
  writeLibraryPage,
  writeLlmsFullText,
  writeLlmsTxt,
  writeNotFoundPage,
  writeRobotsTxt,
  writeSitemap,
  writeTrustPages,
} from "./lib/site-discovery.mjs";

const repoRoot = process.cwd();
const sourceDir = path.join(repoRoot, "content", "nodes");
const outputDir = path.join(repoRoot, "public", "data");
const outputFile = path.join(outputDir, "graph.json");
const infoPagesOutputDir = path.join(repoRoot, "public", "nodes");
const libraryOutputFile = path.join(repoRoot, "public", "library", "index.html");
const sitemapOutputFile = path.join(repoRoot, "public", "sitemap.xml");
const robotsOutputFile = path.join(repoRoot, "public", "robots.txt");
const llmsOutputFile = path.join(repoRoot, "public", "llms.txt");
const llmsFullTextOutputFile = path.join(repoRoot, "public", "llms-full-text.txt");
const trustPagesOutputDir = path.join(repoRoot, "public");
const notFoundOutputFile = path.join(repoRoot, "public", "404.html");

const requiredFields = [
  "id",
  "title",
  "description",
  "category",
  "prerequisites",
  "resources",
  "estimatedTime",
];

function isValidFreeUrl(value) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function isValidRegionalUrls(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  return Object.entries(value).every(
    ([key, url]) => typeof key === "string" && key.length > 0 && typeof url === "string" && url.length > 0,
  );
}

function loadNodes() {
  const files = fs
    .readdirSync(sourceDir)
    .filter((file) => file.endsWith(".json"))
    .sort((a, b) => a.localeCompare(b));

  return files.map((file) => {
    const raw = fs.readFileSync(path.join(sourceDir, file), "utf8");
    return JSON.parse(raw);
  });
}

function validate(nodes) {
  const errors = [];
  const byId = new Map();

  for (const node of nodes) {
    for (const field of requiredFields) {
      if (!(field in node)) {
        errors.push(`Node ${node.id ?? "<unknown>"} missing required field: ${field}`);
      }
    }

    if (typeof node.id !== "string" || node.id.length === 0) {
      errors.push("Node has invalid id");
      continue;
    }

    if (byId.has(node.id)) {
      errors.push(`Duplicate node id: ${node.id}`);
    }

    byId.set(node.id, node);

    if (!Array.isArray(node.prerequisites)) {
      errors.push(`Node ${node.id} has invalid prerequisites type`);
    }

    if (!Array.isArray(node.resources)) {
      errors.push(`Node ${node.id} has invalid resources type`);
    }

    for (const resource of Array.isArray(node.resources) ? node.resources : []) {
      if (resource.freeUrl !== undefined && !isValidFreeUrl(resource.freeUrl)) {
        errors.push(`Node "${node.id}" has invalid freeUrl for resource "${resource.title}"`);
      }
      if (
        resource.regionalUrls !== undefined &&
        !isValidRegionalUrls(resource.regionalUrls)
      ) {
        errors.push(`Node ${node.id} has invalid regionalUrls for resource ${resource.title ?? "<unknown>"}`);
      }
    }
  }

  for (const node of nodes) {
    const prerequisites = Array.isArray(node.prerequisites)
      ? node.prerequisites
      : [];
    if (node.related !== undefined) {
      const seen = new Set([node.id, ...prerequisites]);
      if (!Array.isArray(node.related)) {
        errors.push(`Invalid related topics for "${node.id}"`);
      } else {
        for (const id of node.related) {
          if (!byId.has(id) || seen.has(id)) {
            errors.push(`Invalid related topic "${id}" for "${node.id}"`);
          }
          seen.add(id);
        }
      }
    }
    for (const prerequisite of prerequisites) {
      if (!byId.has(prerequisite)) {
        errors.push(`Unknown prerequisite ${prerequisite} in node ${node.id}`);
      }
    }
  }

  const visiting = new Set();
  const visited = new Set();

  const walk = (id) => {
    if (visiting.has(id)) {
      errors.push(`Cycle detected at ${id}`);
      return;
    }

    if (visited.has(id)) {
      return;
    }

    visited.add(id);
    visiting.add(id);

    const node = byId.get(id);
    if (!node) {
      visiting.delete(id);
      return;
    }

    const prerequisites = Array.isArray(node.prerequisites)
      ? node.prerequisites
      : [];
    for (const prerequisite of prerequisites) {
      walk(prerequisite);
    }

    visiting.delete(id);
  };

  for (const node of nodes) {
    walk(node.id);
  }

  return errors;
}

if (!fs.existsSync(sourceDir)) {
  throw new Error(`Source directory not found: ${sourceDir}`);
}

const nodes = loadNodes();
const errors = validate(nodes);
if (errors.length > 0) {
  console.error("Graph content validation failed:");
  for (const error of errors) {
    console.error(`- ${error}`);
  }
  process.exit(1);
}

const graph = { nodes: nodes.sort((a, b) => a.id.localeCompare(b.id)) };
const buildTimestamp = new Date().toISOString();

fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(outputFile, JSON.stringify(graph, null, 2));
writeNodeInfoPages(graph, infoPagesOutputDir);
writeLibraryPage(graph, libraryOutputFile);
writeSitemap(graph, sitemapOutputFile, buildTimestamp);
writeRobotsTxt(robotsOutputFile);
writeLlmsTxt(llmsOutputFile);
writeLlmsFullText(graph, llmsFullTextOutputFile);
writeTrustPages(trustPagesOutputDir);
writeNotFoundPage(notFoundOutputFile);

console.log(
  `Built ${graph.nodes.length} nodes -> ${path.relative(repoRoot, outputFile)}, ${path.relative(repoRoot, infoPagesOutputDir)}, ${path.relative(repoRoot, libraryOutputFile)}, ${path.relative(repoRoot, sitemapOutputFile)}, ${path.relative(repoRoot, robotsOutputFile)}, ${path.relative(repoRoot, llmsOutputFile)}, and ${path.relative(repoRoot, llmsFullTextOutputFile)}`,
);
