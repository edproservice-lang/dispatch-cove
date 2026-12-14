// Decode Muse hero images and regenerate hero + story cover sizes.
import { readFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import sharp from 'sharp';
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
