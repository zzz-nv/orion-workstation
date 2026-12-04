// xterm-headless is published as a CommonJS bundle: give it the two globals it
// expects, without letting other scripts think they are running in Node.
globalThis.exports = globalThis.exports || {};
if (typeof globalThis.process === 'undefined') {
	globalThis.process = { platform: 'win32', env: {}, versions: {} };
}
