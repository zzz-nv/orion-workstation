import { spawn } from 'child_process';
import * as path from 'path';

export interface PtySession {
	readonly pid: number | undefined;
	write(data: string): void;
	resize(cols: number, rows: number): void;
	cancel(): void;
}

export interface PtyCallbacks {
	onData(data: string): void;
	onExit(code: number): void;
}

/**
 * node-pty cannot create a ConPTY inside the extension host — it hangs there.
 * So each command runs in a helper process: this same Electron binary started
 * as plain Node, running out/pty-host.js. Messages are newline-delimited JSON.
 */
export function startPty(cwd: string, command: string, cols: number, rows: number, callbacks: PtyCallbacks): PtySession | null {
	const helper = path.join(__dirname, 'pty-host.js');

	const child = spawn(process.execPath, [helper, command, cwd, String(cols), String(rows)], {
		env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
		windowsHide: true,
		stdio: ['pipe', 'pipe', 'pipe'],
	});

	if (!child.pid) {
		return null;
	}

	let pending = '';
	let finished = false;

	const finish = (code: number) => {
		if (finished) {
			return;
		}
		finished = true;
		callbacks.onExit(code);
	};

	child.stdout?.setEncoding('utf8');
	child.stdout?.on('data', (chunk: string) => {
		pending += chunk;
		const lines = pending.split('\n');
		pending = lines.pop() ?? '';

		for (const line of lines) {
			if (!line.trim()) {
				continue;
			}
			try {
				const message = JSON.parse(line) as { t?: string; d?: string; c?: number };
				if (message.t === 'data' && typeof message.d === 'string') {
					callbacks.onData(message.d);
				} else if (message.t === 'error') {
					callbacks.onData(`\r\n${message.d ?? 'pty error'}\r\n`);
					finish(-1);
				} else if (message.t === 'exit') {
					finish(typeof message.c === 'number' ? message.c : 0);
				}
			} catch {
				// ignore malformed output
			}
		}
	});

	child.on('close', (code) => finish(code ?? 0));
	child.on('error', () => finish(-1));

	return {
		pid: child.pid,
		write(data) {
			child.stdin?.write(data);
		},
		resize(nextCols, nextRows) {
			try {
				child.stdin?.write(`${JSON.stringify({ t: 'resize', cols: nextCols, rows: nextRows })}\n`);
			} catch {
				// the helper may already be gone
			}
		},
		cancel() {
			if (process.platform === 'win32') {
				spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
				return;
			}
			try {
				child.kill('SIGKILL');
			} catch {
				// already gone
			}
		},
	};
}
