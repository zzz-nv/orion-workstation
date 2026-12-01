import { spawn } from 'child_process';

export interface RunCallbacks {
	onLine(text: string, stream: 'out' | 'err'): void;
	onExit(code: number | null): void;
}

export interface RunningCommand {
	readonly pid: number | undefined;
	cancel(): void;
}

/** Commands that are servers in disguise: they never exit, so the strip would lock forever. */
const SERVER_PATTERNS = [
	/^(npm|pnpm|yarn|bun)\s+(run\s+)?(dev|start)\b/i,
	/^next\s+dev\b/i,
	/^vite\b/i,
	/^nodemon\b/i,
];

export function looksLikeServer(command: string): boolean {
	return SERVER_PATTERNS.some((pattern) => pattern.test(command.trim()));
}

export function runCommand(cwd: string, command: string, callbacks: RunCallbacks): RunningCommand {
	const child = spawn(command, {
		cwd,
		shell: true,
		windowsHide: true,
		detached: process.platform !== 'win32',
	});

	let pending = '';

	const push = (chunk: string, stream: 'out' | 'err', flushAll: boolean) => {
		pending += chunk;
		const parts = pending.split('\n');
		pending = flushAll ? '' : (parts.pop() ?? '');

		for (const part of parts) {
			// A carriage return overwrites the current line, like a terminal.
			const line = part.slice(part.lastIndexOf('\r') + 1);
			callbacks.onLine(line.replace(/\r/g, ''), stream);
		}
	};

	child.stdout?.on('data', (chunk: Buffer) => push(chunk.toString(), 'out', false));
	child.stderr?.on('data', (chunk: Buffer) => push(chunk.toString(), 'err', false));

	let finished = false;
	const finish = (code: number | null) => {
		if (finished) {
			return;
		}
		finished = true;
		push('', 'out', true);
		callbacks.onExit(code);
	};

	child.on('error', () => finish(-1));
	child.on('close', (code) => finish(code));

	return {
		pid: child.pid,
		cancel() {
			if (!child.pid) {
				return;
			}

			if (process.platform === 'win32') {
				spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
				return;
			}

			try {
				process.kill(-child.pid, 'SIGKILL');
			} catch {
				child.kill('SIGKILL');
			}
		},
	};
}
