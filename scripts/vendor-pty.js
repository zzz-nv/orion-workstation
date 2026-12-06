const fs = require('fs');
const path = require('path');

/** Copies just the node-pty runtime for this platform into ./pty, so the
 *  extension package carries the binary without the source and test trees. */
const root = path.join(__dirname, '..');
const source = path.join(root, 'node_modules', 'node-pty');
const target = path.join(root, 'pty');

const platform = process.platform === 'win32' ? 'win32' : process.platform;
const arch = process.arch;

fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });

fs.copyFileSync(path.join(source, 'package.json'), path.join(target, 'package.json'));
fs.cpSync(path.join(source, 'lib'), path.join(target, 'lib'), { recursive: true });

const prebuilds = path.join(source, 'prebuilds');
if (fs.existsSync(prebuilds)) {
	for (const entry of fs.readdirSync(prebuilds, { withFileTypes: true })) {
		if (!entry.isDirectory() || entry.name !== `${platform}-${arch}`) {
			continue;
		}
		fs.cpSync(path.join(prebuilds, entry.name), path.join(target, 'prebuilds', entry.name), {
			recursive: true,
		});
	}
}

console.log(`vendored node-pty (${platform}-${arch}) into pty/`);

// Drop test suites and source maps from the vendored runtime.
function prune(dir) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			prune(full);
			continue;
		}
		if (entry.name.endsWith('.map') || entry.name.endsWith('.pdb') || entry.name.includes('.test.')) {
			fs.rmSync(full);
		}
	}
}

prune(target);
