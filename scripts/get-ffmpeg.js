'use strict';
/* Downloads the pinned FFmpeg build into vendor/ffmpeg. Runs after `npm install`.
 * To update FFmpeg, change VERSION and SHA256 (GitHub shows the zip's checksum on its
 * release page), run `npm install`, then run every test. */
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const VERSION = '9.1';
const SHA256 = 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd';
const NAME = `ffmpeg-${VERSION}-essentials_build`;
const URL = `https://github.com/GyanD/codexffmpeg/releases/download/${VERSION}/${NAME}.zip`;

const dir = path.join(__dirname, '..', 'vendor', 'ffmpeg');
const stamp = path.join(dir, 'version.txt');

async function main() {
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === SHA256) return;
  console.log(`Downloading FFmpeg ${VERSION} (about 120 MB)...`);
  const res = await fetch(URL);
  if (!res.ok) throw new Error(`Download failed: ${res.status} ${URL}`);
  const zip = Buffer.from(await res.arrayBuffer());
  const hash = crypto.createHash('sha256').update(zip).digest('hex');
  if (hash !== SHA256) throw new Error(`FFmpeg checksum does not match.\nexpected ${SHA256}\nreceived ${hash}`);

  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'ffmpeg.zip');
  fs.writeFileSync(file, zip);
  // Windows' own tar reads zip files; another tar earlier on PATH may not.
  const tar = path.join(process.env.SystemRoot, 'System32', 'tar.exe');
  execFileSync(tar, ['-xf', file, '-C', dir, '--strip-components=1', `${NAME}/LICENSE`, `${NAME}/README.txt`, `${NAME}/bin/ffmpeg.exe`]);
  fs.renameSync(path.join(dir, 'bin', 'ffmpeg.exe'), path.join(dir, 'ffmpeg.exe'));
  fs.rmdirSync(path.join(dir, 'bin'));
  fs.rmSync(file);
  fs.writeFileSync(stamp, SHA256); // written last, so an interrupted run starts over
}
main().catch((e) => { console.error(e.message); process.exitCode = 1; });
