import * as path from 'path';

/**
 * Runs a single command inside a real PTY and speaks newline-delimited JSON
 * over stdio. Lives in its own process because node-pty cannot create a ConPTY
 * inside the VS Code extension host (it hangs).
 */

// The packaged extension carries its own copy of node-pty in pty/ (see
// scripts/vendor-pty.js); in development it resolves from node_modules.
function loadPty(): typeof import('node-pty') {
	try {
		return require(path.join(__dirname, '..', 'pty')) as typeof import('node-pty');
	} catch {
		return require('node-pty') as typeof import('node-pty');
	}
}

const pty = loadPty();

const [command, cwd, colsArg, rowsArg] = process.argv.slice(2);
const cols = Number(colsArg) || 120;
const rows = Number(rowsArg) || 30;

function send(message: unknown): void {
	process.stdout.write(`${JSON.stringify(message)}\n`);
}

/** The helper itself runs as Node (ELECTRON_RUN_AS_NODE=1, set by pty.ts),
 *  but that switch must not reach the user's command: a nested Electron app
 *  would start in Node mode and exit instantly. */
function childEnv(): NodeJS.ProcessEnv {
	const env = { ...process.env };
	delete env.ELECTRON_RUN_AS_NODE;
	delete env.ELECTRON_NO_ASAR;
	return env;
}

let child;
try {
	// A command *line*, not an argv entry: node-pty escapes argument arrays by
	// quoting them, and cmd.exe then re-parses and mangles inner quotes.
	child = pty.spawn('cmd.exe', `/c ${command}`, {
		cols,
		rows,
		cwd,
		useConpty: true,
		env: childEnv(),
	});
} catch (error) {
	send({ t: 'error', d: error instanceof Error ? `${error.name}: ${error.message}` : String(error) });
	process.exit(1);
}

let priming = true;

child.onData((data) => {
	// ConPTY emits a clear-screen preamble before the program's first byte
	// (mode toggles, ESC[2J, cursor home). Swallow it, or every run wipes
	// everything printed before it.
	if (priming) {
		data = data.replace(/^(\u001b\[[0-9;?]*[A-Za-z])+/, '');
		if (!data) {
			return;
		}
		priming = false;
	}

	send({ t: 'data', d: data });
});
child.onExit((event) => {
	send({ t: 'exit', c: event.exitCode });
	// Give stdout a tick to flush before leaving.
	setTimeout(() => process.exit(0), 10);
});

process.stdin.setEncoding('utf8');
let pending = '';

process.stdin.on('data', (chunk: string) => {
	pending += chunk;
	const lines = pending.split('\n');
	pending = lines.pop() ?? '';

	for (const line of lines) {
		if (!line.trim()) {
			continue;
		}
		try {
			const message = JSON.parse(line) as { t?: string; cols?: number; rows?: number };
			if (message.t === 'resize' && typeof message.cols === 'number' && typeof message.rows === 'number') {
				child.resize(message.cols, message.rows);
			}
		} catch {
			// ignore malformed input
		}
	}
});
