import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import text from "picocolors";

const DEFAULT_DOC_PATH = ".";
const DEFAULT_TAIL = "?sw={width}&sh={height}";
const EXTERNAL_URL_RE = /^(https?:|data:|\/\/)/i;
const IGNORED_DIRS = new Set(["node_modules", ".git", ".remotion", "out"]);

const LINK_PATTERNS = [
  /(!\[[^\]]*\]\(\s*)([^\s)"'?]+)(?:\?[^\s)"]*)?(\s*(?:["'][^"']*["'])?\s*\))/g,
  /(<img\b[^>]*?\bsrc=["'])([^"'?]+)(?:\?[^"']*)?(["'])/gi,
];

export function createTailFormatter(template = DEFAULT_TAIL) {
  return ({ width, height }) =>
    template.replace(/\{width\}/g, String(width)).replace(/\{height\}/g, String(height));
}

export const readSizeWithSips = (filePath) => {
  const out = execFileSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", filePath], {
    encoding: "utf8",
  });
  const w = out.match(/pixelWidth:\s*(\d+)/)?.[1];
  const h = out.match(/pixelHeight:\s*(\d+)/)?.[1];
  return w && h ? { width: Number(w), height: Number(h) } : null;
};

export function withSizeCache(readSize) {
  const cache = new Map();
  return (filePath) => {
    if (!cache.has(filePath)) {
      cache.set(filePath, readSize(filePath));
    }
    return cache.get(filePath) ?? null;
  };
}

export function createImageResolver(imagesDir, imageFiles) {
  const existingSet = new Set(imageFiles);

  return (url) => {
    const base = path.basename(url);
    if (existingSet.has(base)) return null;

    const { name, ext } = path.parse(base);
    if (!name || !ext) return null;

    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const escapedExt = ext.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`^${escapedName}[-.][a-zA-Z0-9_-]+${escapedExt}$`, "i");

    const match = imageFiles.find((file) => pattern.test(file));
    return match ? path.join(imagesDir, match) : null;
  };
}

export function rewriteDocContent(content, docDir, deps) {
  let count = 0;

  const replaceRef = (full, prefix, url, suffix) => {
    if (EXTERNAL_URL_RE.test(url)) return full;

    const target = deps.resolveImage(url);
    const size = target ? deps.readSize(target) : null;
    if (!target || !size) return full;

    count++;
    const rel = path.relative(docDir, target).split(path.sep).join("/");
    return `${prefix}${rel}${deps.formatTail(size)}${suffix}`;
  };

  let updated = content;
  for (const pattern of LINK_PATTERNS) {
    updated = updated.replace(pattern, replaceRef);
  }
  return { content: updated, count };
}

export function updateDocsImages({
  docPath = DEFAULT_DOC_PATH,
  imagesDir,
  tail = DEFAULT_TAIL,
} = {}) {
  const docsDir = path.resolve(docPath);
  const resolvedImagesDir = imagesDir ? path.resolve(imagesDir) : path.resolve(docsDir, "images");
  if (!fs.existsSync(docsDir) || !fs.existsSync(resolvedImagesDir)) return 0;

  const imageFiles = fs
    .readdirSync(resolvedImagesDir)
    .sort(
      (a, b) =>
        fs.statSync(path.join(resolvedImagesDir, b)).mtimeMs -
        fs.statSync(path.join(resolvedImagesDir, a)).mtimeMs
    );

  const deps = {
    resolveImage: createImageResolver(resolvedImagesDir, imageFiles),
    readSize: withSizeCache(readSizeWithSips),
    formatTail: createTailFormatter(tail),
  };

  const docFiles = fs
    .readdirSync(docsDir, { recursive: true, withFileTypes: true })
    .filter((d) => {
      if (!d.isFile() || !/\.mdx?$/i.test(d.name)) return false;
      const rel = path.relative(docsDir, d.parentPath);
      return !rel.split(path.sep).some((seg) => IGNORED_DIRS.has(seg));
    })
    .map((d) => path.join(d.parentPath, d.name));

  let totalUpdated = 0;
  for (const docFile of docFiles) {
    const original = fs.readFileSync(docFile, "utf8");
    const { content: updated, count } = rewriteDocContent(original, path.dirname(docFile), deps);

    if (updated !== original) {
      fs.writeFileSync(docFile, updated, "utf8");
      totalUpdated += count;
      console.log(
        text.green(`Updated ${count} image(s) in ${path.relative(process.cwd(), docFile)}`)
      );
    }
  }
  return totalUpdated;
}
