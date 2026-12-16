// Decode Muse hero images, regenerate hero + story cover sizes, and convert
// article mid images + author photos (JPGs already in the repo) to light WebP.
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import sharp from 'sharp';
// Decode extra Muse images (mid-article + Web Story pages) shipped as b64
// text, since snapshot pushes carry UTF-8 only. Filename encodes the target
// repo path with "__" for "/".
if (existsSync('scripts/muse-images-b64')) {
  for (const file of readdirSync('scripts/muse-images-b64')) {
    if (!file.endsWith('.b64.txt')) continue;
    const target = file.replace('.b64.txt', '').split('__').join('/');
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, Buffer.from(readFileSync(`scripts/muse-images-b64/${file}`, 'utf8'), 'base64'));
    console.log('image decoded', target);
  }
}
for (const file of readdirSync('scripts/muse-heroes')) {
  if (!file.endsWith('.b64.txt')) continue;
  const slug = file.replace('.b64.txt', '');
  const buf = Buffer.from(readFileSync(`scripts/muse-heroes/${file}`, 'utf8'), 'base64');
  const base = `src/assets/images/guide-${slug}`;
  await sharp(buf).resize(1600, 900, { fit: 'cover' }).webp({ quality: 82 }).toFile(`${base}-1600.webp`);
  await sharp(buf).resize(800, 450, { fit: 'cover' }).webp({ quality: 82 }).toFile(`${base}-800.webp`);
  await sharp(buf).resize(1600, 900, { fit: 'cover' }).jpeg({ quality: 85 }).toFile(`${base}-1600.jpg`);
  const storyDir = `src/assets/images/stories/${slug}`;
  if (existsSync(storyDir)) {
    await sharp(buf).resize(720, 960, { fit: 'cover' }).webp({ quality: 82 }).toFile(`${storyDir}/p1.webp`);
    await sharp(buf).resize(720, 960, { fit: 'cover' }).webp({ quality: 82 }).toFile(`src/assets/images/stories/${slug}.webp`);
  }
  console.log('hero fixed', slug);
}

// Mid-article and author images: JPG -> WebP (alt/WebP audit fix, 2026-12-14).
// Source JPGs stay in the repo; markup references the .webp versions.
for (const [dir, maxWidth] of [["src/assets/images/articles", 1200], ["src/assets/images/authors", 512]]) {
  if (!existsSync(dir)) continue;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".jpg")) continue;
    const out = `${dir}/${file.replace(/\.jpg$/, ".webp")}`;
    await sharp(`${dir}/${file}`).resize({ width: maxWidth, withoutEnlargement: true }).webp({ quality: 80 }).toFile(out);
    console.log("webp", out);
  }
}

// Social JPEG guarantee: every hero WebP needs a .jpg sibling for
// Facebook/Instagram posting (scripts/social/post-articles.mjs).
for (const file of readdirSync("src/assets/images")) {
  if (!file.startsWith("guide-") || !file.endsWith("-1600.webp")) continue;
  if (file.includes("-mid-")) continue;
  const jpg = `src/assets/images/${file.replace(/\.webp$/, ".jpg")}`;
  if (existsSync(jpg)) continue;
  await sharp(`src/assets/images/${file}`).jpeg({ quality: 85 }).toFile(jpg);
  console.log("social jpeg", jpg);
}
