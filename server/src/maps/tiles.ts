import sharp, { type Metadata } from "sharp";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

// One map image becomes a tile pyramid ("google" layout: <dir>/<z>/<y>/<x>.webp).
// Zoom 0 shows the whole image in one 256-pixel tile; at maxZoom one image
// pixel is one screen pixel. Blank tiles are skipped (blank.png stands in).
export const TILE_SIZE = 256;
// Up to 16k x 16k: an OSRS world map is ~ 10k wide. Bigger images take more
// memory to tile than a small host has.
export const MAX_DIMENSION = 16384;
export const MIN_DIMENSION = 256;

// sharp shares one small thread pool; the host has a single CPU.
sharp.concurrency(1);

export class MapImageError extends Error {}

export interface ImageInfo {
  width: number;
  height: number;
  maxZoom: number;
}

export function maxZoomFor(width: number, height: number): number {
  return Math.max(0, Math.ceil(Math.log2(Math.max(width, height) / TILE_SIZE)));
}

export async function inspectImage(file: string): Promise<ImageInfo> {
  let meta: Metadata;
  try {
    meta = await sharp(file, { limitInputPixels: MAX_DIMENSION * MAX_DIMENSION }).metadata();
  } catch {
    throw new MapImageError("That file isn't an image we can read (use PNG, JPEG or WebP).");
  }
  const { width, height, format } = meta;
  if (!width || !height || !["png", "jpeg", "webp"].includes(format ?? "")) {
    throw new MapImageError("Use a PNG, JPEG or WebP image.");
  }
  if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new MapImageError(`The image is ${width}x${height}; the limit is ${MAX_DIMENSION} pixels on each side.`);
  }
  if (width < MIN_DIMENSION || height < MIN_DIMENSION) {
    throw new MapImageError(`The image is ${width}x${height}; it must be at least ${MIN_DIMENSION} pixels on each side.`);
  }
  return { width, height, maxZoom: maxZoomFor(width, height) };
}

// Writes the pyramid to <dir>/tiles and a small preview to <dir>/preview.webp.
export async function buildTiles(file: string, dir: string): Promise<{ maxZoom: number }> {
  const tilesDir = join(dir, "tiles");
  await rm(tilesDir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const input = () => sharp(file, { limitInputPixels: MAX_DIMENSION * MAX_DIMENSION });
  // Transparent background: parts of edge tiles beyond the image show the page, not white.
  await input()
    .webp({ quality: 90, effort: 3 })
    .tile({ size: TILE_SIZE, layout: "google", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toFile(tilesDir);
  await input().resize({ width: 512, height: 512, fit: "inside" }).webp({ quality: 80 }).toFile(join(dir, "preview.webp"));
  // Read the levels sharp actually wrote rather than assuming the formula.
  const levels = (await readdir(tilesDir)).filter((f) => /^\d+$/.test(f)).map(Number);
  if (levels.length === 0) throw new MapImageError("Tiling produced no tiles.");
  return { maxZoom: Math.max(...levels) };
}
