/**
 * Makes `update.json`, which tells installed copies of Pullio about a new version.
 *
 *   npx tsx scripts/sign-release.ts <Pullio_1.2.3_x64-setup.exe> <private key file>
 *
 * Attach both files to the GitHub release `v1.2.3`. The private key must never be in the repository.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { installerName, readRelease, signRelease } from '../src/lib/updater.server';
import updateKeys from '../src/lib/updateKeys.json';

const [installer, keyFile] = process.argv.slice(2);
if (!installer || !keyFile) throw new Error('Usage: npx tsx scripts/sign-release.ts <installer.exe> <private key file>');
const { version } = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'package.json'), 'utf8'));
if (path.basename(installer) !== installerName(version)) throw new Error(`package.json has version ${version}, so the installer must be named ${installerName(version)}.`);

const file = fs.readFileSync(installer);
const text = signRelease({ app: 'pullio-windows-x64', version, size: file.length, sha256: crypto.createHash('sha256').update(file).digest('hex') }, crypto.createPrivateKey(fs.readFileSync(keyFile)));
readRelease(text, updateKeys); // Installed copies only accept the keys in this file.
const output = path.join(path.dirname(installer), 'update.json');
fs.writeFileSync(output, text);
console.log(`Signed Pullio ${version}: ${output}`);
