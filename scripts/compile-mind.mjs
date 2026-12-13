/**
 * Compile assets/coaster-marker.png → assets/targets.mind
 * Run: node scripts/compile-mind.mjs
 */
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

async function main() {
  // Prefer local mind-ar package source offline compiler
  let OfflineCompiler;
  try {
    ({ OfflineCompiler } = await import('mind-ar/src/image-target/offline-compiler.js'));
  } catch (e) {
    console.error('Install mind-ar first: npm i mind-ar canvas @msgpack/msgpack @tensorflow/tfjs');
    throw e;
  }
  const { loadImage } = await import('canvas');

  const markerPath = path.join(root, 'assets', 'coaster-marker.png');
  if (!fs.existsSync(markerPath)) {
    throw new Error('Missing ' + markerPath);
  }

  console.log('Loading', markerPath);
  const image = await loadImage(markerPath);
  const compiler = new OfflineCompiler();
  await compiler.compileImageTargets([image], (p) => {
    process.stdout.write('\rcompile ' + p.toFixed(1) + '%   ');
  });
  console.log('\nExporting…');
  const buffer = compiler.exportData();
  const out = path.join(root, 'assets', 'targets.mind');
  fs.writeFileSync(out, Buffer.from(buffer));
  console.log('Wrote', out, '(' + buffer.byteLength + ' bytes)');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
