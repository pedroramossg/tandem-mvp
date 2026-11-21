import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";

const SRC_DIR =
  process.env.APOLLO_SRC_DIR || "/Users/pedroramos/Documents/DEV/Tandem/apollo";
const OUT_DIR = path.join(process.cwd(), "public", "apollo");
const STATIC_SIZE = 384;
const MAX_HARD_BYTES = 250 * 1024;
const TARGET_ANIM_BYTES = 210 * 1024;

const STATES = [
  {
    state: "waving",
    animated: false,
    src: "Dog_mascot_waving_icon_bf009fd3_2K.jpg",
  },
  {
    state: "laugh_wave",
    animated: true,
    src: "puppy-laugh-wave.gif",
    staticSrc: "puppy-laugh-wave.gif",
  },
  {
    state: "idle",
    animated: false,
    src: "Pasted 2026-11-21 at 4.37.03 PM.png",
    fallbackSrc: "Make_mascot_in_idle_pose_52d07eda_2K.jpg",
  },
  {
    state: "blink",
    animated: true,
    src: "puppy-blink.gif",
    staticSrc: "puppy-blink.gif",
  },
  {
    state: "fire",
    animated: true,
    src: "puppy-fire.gif",
    staticSrc: "puppy-fire.gif",
  },
  {
    state: "flex",
    animated: true,
    src: "puppy-flex.gif",
    staticSrc: "puppy-flex.gif",
  },
  {
    state: "strong",
    animated: false,
    src: "make_this_mascot_strong_28e99f19_2K.jpg",
  },
  {
    state: "sad",
    animated: false,
    src: "Mascot_in_sad_pose_2f1af00e_2K.jpg",
  },
  {
    state: "cry",
    animated: true,
    src: "puppy-cry.gif",
    staticSrc: "puppy-cry.gif",
  },
  {
    state: "frozen",
    animated: true,
    src: "puppy-frozen.gif",
    staticSrc: "puppy-frozen.gif",
  },
];

function resolveExistingSource(primary, fallback) {
  const p = path.join(SRC_DIR, primary);
  if (fs.existsSync(p)) return p;
  if (fallback) {
    const fb = path.join(SRC_DIR, fallback);
    if (fs.existsSync(fb)) return fb;
  }
  throw new Error(`Missing Apollo source asset: ${primary} in ${SRC_DIR}`);
}

function rgbDist(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * Removes dark studio background from 2K JPG renders using a border-seeded BFS
 * flood-fill + 2px edge feathering & color decontamination so dark eyes/ears
 * inside the mascot silhouette remain intact while Light Mode has zero dark box.
 */
async function keyStudioBackground(inputPath, workSize = 768) {
  const { data, info } = await sharp(inputPath)
    .resize(workSize, workSize, { kernel: "lanczos3" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width;
  const h = info.height;
  const total = w * h;

  // Estimate studio background RGB from the 4 corners (8x8 patches)
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let samples = 0;
  const corners = [
    [0, 0],
    [w - 8, 0],
    [0, h - 8],
    [w - 8, h - 8],
  ];
  for (const [cx, cy] of corners) {
    for (let dy = 0; dy < 8; dy++) {
      for (let dx = 0; dx < 8; dx++) {
        const idx = ((cy + dy) * w + (cx + dx)) * 4;
        sumR += data[idx];
        sumG += data[idx + 1];
        sumB += data[idx + 2];
        samples++;
      }
    }
  }
  const bgR = sumR / samples;
  const bgG = sumG / samples;
  const bgB = sumB / samples;

  const bgMask = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  // Studio background is cool neutral (~27,21,27 with |r-b| <= 4);
  // mascot dark fur/eyes/nose are warm brown (r-b >= 9).
  const BG_TOL = 16;
  const STEP_TOL = 7;
  const isStudioNeutral = (r, g, b) =>
    rgbDist(r, g, b, bgR, bgG, bgB) <= BG_TOL &&
    Math.abs(r - b) <= 4 &&
    g <= b + 2;

  const trySeed = (x, y) => {
    const p = y * w + x;
    if (bgMask[p]) return;
    const idx = p * 4;
    if (isStudioNeutral(data[idx], data[idx + 1], data[idx + 2])) {
      bgMask[p] = 1;
      queue[tail++] = p;
    }
  };

  for (let x = 0; x < w; x++) {
    trySeed(x, 0);
    trySeed(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    trySeed(0, y);
    trySeed(w - 1, y);
  }

  const dirs = [-1, 1, -w, w];
  while (head < tail) {
    const p = queue[head++];
    const pIdx = p * 4;
    const pr = data[pIdx];
    const pg = data[pIdx + 1];
    const pb = data[pIdx + 2];
    const px = p % w;
    const py = (p - px) / w;

    for (let d = 0; d < 4; d++) {
      if (d === 0 && px === 0) continue;
      if (d === 1 && px === w - 1) continue;
      if (d === 2 && py === 0) continue;
      if (d === 3 && py === h - 1) continue;

      const np = p + dirs[d];
      if (bgMask[np]) continue;
      const nIdx = np * 4;
      const nr = data[nIdx];
      const ng = data[nIdx + 1];
      const nb = data[nIdx + 2];

      if (
        isStudioNeutral(nr, ng, nb) &&
        rgbDist(nr, ng, nb, pr, pg, pb) <= STEP_TOL
      ) {
        bgMask[np] = 1;
        queue[tail++] = np;
      }
    }
  }

  // Also clear large enclosed flat studio-background pockets (e.g. between flexed bicep & cheek)
  const visitedHole = new Uint8Array(total);
  const comp = [];
  for (let start = 0; start < total; start++) {
    if (bgMask[start] || visitedHole[start]) continue;
    const sIdx = start * 4;
    if (
      rgbDist(data[sIdx], data[sIdx + 1], data[sIdx + 2], bgR, bgG, bgB) > 10 ||
      Math.abs(data[sIdx] - data[sIdx + 2]) > 3
    ) {
      continue;
    }
    comp.length = 0;
    let cHead = 0;
    visitedHole[start] = 1;
    comp.push(start);
    while (cHead < comp.length) {
      const p = comp[cHead++];
      const px = p % w;
      const py = (p - px) / w;
      for (let d = 0; d < 4; d++) {
        if (d === 0 && px === 0) continue;
        if (d === 1 && px === w - 1) continue;
        if (d === 2 && py === 0) continue;
        if (d === 3 && py === h - 1) continue;
        const np = p + dirs[d];
        if (bgMask[np] || visitedHole[np]) continue;
        const nIdx = np * 4;
        if (
          rgbDist(data[nIdx], data[nIdx + 1], data[nIdx + 2], bgR, bgG, bgB) <= 12 &&
          Math.abs(data[nIdx] - data[nIdx + 2]) <= 4
        ) {
          visitedHole[np] = 1;
          comp.push(np);
        }
      }
    }
    if (comp.length >= 150) {
      for (const p of comp) bgMask[p] = 1;
    }
  }

  // Apply alpha = 0 to connected background, and feather 2px border around silhouette
  const D_MIN = 12;
  const D_MAX = 32;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const idx = p * 4;
      if (bgMask[p]) {
        data[idx + 3] = 0;
        continue;
      }

      let nearBg = false;
      for (let dy = -2; dy <= 2 && !nearBg; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          if (bgMask[ny * w + nx]) {
            nearBg = true;
            break;
          }
        }
      }

      if (nearBg) {
        const dist = rgbDist(data[idx], data[idx + 1], data[idx + 2], bgR, bgG, bgB);
        if (dist <= D_MIN) {
          data[idx + 3] = 0;
        } else if (dist < D_MAX) {
          const a = (dist - D_MIN) / (D_MAX - D_MIN);
          data[idx + 3] = Math.round(a * 255);
          // Decontaminate dark studio spill on semi-transparent boundary pixels
          data[idx] = Math.min(255, Math.max(0, Math.round((data[idx] - (1 - a) * bgR) / a)));
          data[idx + 1] = Math.min(255, Math.max(0, Math.round((data[idx + 1] - (1 - a) * bgG) / a)));
          data[idx + 2] = Math.min(255, Math.max(0, Math.round((data[idx + 2] - (1 - a) * bgB) / a)));
        }
      }
    }
  }

  return sharp(data, { raw: { width: w, height: h, channels: 4 } })
    .resize(STATIC_SIZE, STATIC_SIZE, { kernel: "lanczos3" })
    .png()
    .toBuffer();
}

async function prepareStaticPngBuffer(srcPath) {
  const ext = path.extname(srcPath).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") {
    return keyStudioBackground(srcPath);
  }
  // PNG or GIF frame 0 (already has clean alpha)
  return sharp(srcPath, { page: 0 })
    .resize(STATIC_SIZE, STATIC_SIZE, {
      kernel: "lanczos3",
      fit: "contain",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .ensureAlpha()
    .png()
    .toBuffer();
}

async function writeStaticOutputs(pngBuffer, webpOut, avifOut) {
  const tmpPng = path.join(os.tmpdir(), `apollo-${Date.now()}-${Math.random().toString(16).slice(2)}.png`);
  try {
    fs.writeFileSync(tmpPng, pngBuffer);
    execFileSync(
      "cwebp",
      ["-quiet", "-q", "82", "-alpha_q", "92", "-m", "6", tmpPng, "-o", webpOut],
      { stdio: "inherit" }
    );
    await sharp(pngBuffer)
      .avif({ quality: 58, effort: 5 })
      .toFile(avifOut);
  } finally {
    if (fs.existsSync(tmpPng)) fs.unlinkSync(tmpPng);
  }
}

function encodeAnimatedWebp(gifPath, webpOut) {
  const presets = [
    { size: 384, fps: 12, q: 62 },
    { size: 320, fps: 12, q: 52 },
    { size: 288, fps: 10, q: 46 },
    { size: 256, fps: 10, q: 42 },
    { size: 256, fps: 8, q: 36 },
  ];

  for (let i = 0; i < presets.length; i++) {
    const { size, fps, q } = presets[i];
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "apollo-frames-"));
    try {
      execFileSync(
        "ffmpeg",
        [
          "-v",
          "error",
          "-i",
          gifPath,
          "-vf",
          `fps=${fps},scale=${size}:${size}:flags=lanczos`,
          path.join(tmpDir, "f_%04d.png"),
        ],
        { stdio: "inherit" }
      );
      const frames = fs
        .readdirSync(tmpDir)
        .filter((f) => f.endsWith(".png"))
        .sort()
        .map((f) => path.join(tmpDir, f));

      const delayMs = Math.round(1000 / fps);
      execFileSync(
        "img2webp",
        ["-loop", "0", "-min_size", "-lossy", "-q", String(q), "-m", "4", "-d", String(delayMs), ...frames, "-o", webpOut],
        { stdio: "pipe" }
      );

      const bytes = fs.statSync(webpOut).size;
      if (bytes <= TARGET_ANIM_BYTES || i === presets.length - 1) {
        if (bytes >= MAX_HARD_BYTES) {
          throw new Error(`Animated WebP ${webpOut} exceeded ${MAX_HARD_BYTES} bytes (${bytes})`);
        }
        return { bytes, size, fps, q };
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
  throw new Error(`Failed to encode animated WebP for ${gifPath}`);
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const manifest = {};

  for (const item of STATES) {
    const srcPath = resolveExistingSource(item.src, item.fallbackSrc);
    const avifOut = path.join(OUT_DIR, `${item.state}.avif`);

    if (!item.animated) {
      const webpOut = path.join(OUT_DIR, `${item.state}.webp`);
      const pngBuffer = await prepareStaticPngBuffer(srcPath);
      await writeStaticOutputs(pngBuffer, webpOut, avifOut);

      const webpBytes = fs.statSync(webpOut).size;
      const avifBytes = fs.statSync(avifOut).size;
      if (webpBytes >= MAX_HARD_BYTES || avifBytes >= MAX_HARD_BYTES) {
        throw new Error(`Static asset budget exceeded for ${item.state}`);
      }

      manifest[item.state] = {
        webp: `/apollo/${item.state}.webp`,
        staticWebp: `/apollo/${item.state}.webp`,
        avif: `/apollo/${item.state}.avif`,
        animated: false,
        width: STATIC_SIZE,
        height: STATIC_SIZE,
        bytes: {
          webp: webpBytes,
          staticWebp: webpBytes,
          avif: avifBytes,
        },
      };
      console.log(
        `[static] ${item.state.padEnd(11)} webp=${(webpBytes / 1024).toFixed(1)}KB  avif=${(avifBytes / 1024).toFixed(1)}KB`
      );
    } else {
      const webpOut = path.join(OUT_DIR, `${item.state}.webp`);
      const staticWebpOut = path.join(OUT_DIR, `${item.state}.static.webp`);
      const staticSrcPath = resolveExistingSource(item.staticSrc, item.src);

      const animInfo = encodeAnimatedWebp(srcPath, webpOut);
      const staticPngBuffer = await prepareStaticPngBuffer(staticSrcPath);
      await writeStaticOutputs(staticPngBuffer, staticWebpOut, avifOut);

      const staticWebpBytes = fs.statSync(staticWebpOut).size;
      const avifBytes = fs.statSync(avifOut).size;

      manifest[item.state] = {
        webp: `/apollo/${item.state}.webp`,
        staticWebp: `/apollo/${item.state}.static.webp`,
        avif: `/apollo/${item.state}.avif`,
        animated: true,
        width: STATIC_SIZE,
        height: STATIC_SIZE,
        bytes: {
          webp: animInfo.bytes,
          staticWebp: staticWebpBytes,
          avif: avifBytes,
        },
      };
      console.log(
        `[anim]   ${item.state.padEnd(11)} webp=${(animInfo.bytes / 1024).toFixed(1)}KB (${animInfo.size}px@${animInfo.fps}fps,q=${animInfo.q})  staticWebp=${(staticWebpBytes / 1024).toFixed(1)}KB  avif=${(avifBytes / 1024).toFixed(1)}KB`
      );
    }
  }

  fs.writeFileSync(
    path.join(OUT_DIR, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8"
  );
  console.log(`Wrote manifest.json to ${path.join(OUT_DIR, "manifest.json")}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
