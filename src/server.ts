import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { getCockpitHtml } from './webview/cockpit';

export interface OrionServer {
	url: string;
	send(message: unknown): void;
	hasClients(): boolean;
	dispose(): void;
}

const CONTENT_TYPES: Record<string, string> = {
	'.css': 'text/css; charset=utf-8',
	'.js': 'application/javascript; charset=utf-8',
	'.svg': 'image/svg+xml',
};

export function startServer(
	extensionPath: string,
	onMessage: (message: unknown) => void,
	preferredPort: number,
	token: string
): Promise<OrionServer> {
	const clients = new Set<http.ServerResponse>();

	const server = http.createServer((req, res) => {
		const url = new URL(req.url ?? '/', 'http://127.0.0.1');
		if (url.searchParams.get('token') !== token) {
			res.writeHead(403);
			res.end('forbidden');
			return;
		}

		const pathname = url.pathname;

		if (pathname === '/') {
			res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
			res.end(
				getCockpitHtml({
					styleHref: `/cockpit.css?token=${token}`,
					xtermStyleHref: `/vendor/xterm.css?token=${token}`,
					xtermScriptHref: `/vendor/xterm.js?token=${token}`,
					headlessScriptHref: `/vendor/xterm-headless.js?token=${token}`,
					shimScriptHref: `/vendor/shim.js?token=${token}`,
					quillStyleHref: `/vendor/quill.css?token=${token}`,
					quillScriptHref: `/vendor/quill.js?token=${token}`,
					iconHref: `/orion.svg?token=${token}`,
					scriptHref: `/cockpit.js?token=${token}`,
					token,
				})
			);
			return;
		}

		const file = pathname === '/cockpit.css' ? 'cockpit.css'
			: pathname === '/cockpit.js' ? 'cockpit.js'
			: pathname === '/vendor/xterm.js' ? 'vendor/xterm.js'
			: pathname === '/vendor/xterm.css' ? 'vendor/xterm.css'
			: pathname === '/vendor/xterm-headless.js' ? 'vendor/xterm-headless.js'
			: pathname === '/vendor/shim.js' ? 'vendor/shim.js'
			: pathname === '/vendor/quill.js' ? 'vendor/quill.js'
			: pathname === '/vendor/quill.css' ? 'vendor/quill.css'
			: pathname === '/orion.svg' ? 'orion.svg'
			: undefined;

		if (file) {
			fs.readFile(path.join(extensionPath, 'media', file), (error, data) => {
				if (error) {
					res.writeHead(404);
					res.end();
					return;
				}
				res.writeHead(200, {
					'Content-Type': CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream',
					'Cache-Control': 'no-store',
				});
				res.end(data);
			});
			return;
		}

		if (pathname === '/events') {
			res.writeHead(200, {
				'Content-Type': 'text/event-stream',
				'Cache-Control': 'no-cache',
				Connection: 'keep-alive',
			});
			res.write(': connected\n\n');
			clients.add(res);
			res.on('error', () => clients.delete(res));
			req.on('close', () => clients.delete(res));
			return;
		}

		if (pathname === '/message' && req.method === 'POST') {
			let body = '';
			req.on('data', (chunk) => {
				body += chunk;
			});
			req.on('end', () => {
				try {
					onMessage(JSON.parse(body));
				} catch {
					// ignore malformed input
				}
				res.writeHead(204);
				res.end();
			});
			return;
		}

		res.writeHead(404);
		res.end('not found');
	});

	return new Promise<OrionServer>((resolve, reject) => {
		const listen = (port: number) => {
			server.once('error', (error: NodeJS.ErrnoException) => {
				if (port !== 0 && error.code === 'EADDRINUSE') {
					listen(0);
					return;
				}
				reject(error);
			});

			server.listen(port, '127.0.0.1', () => {
				const address = server.address();
				if (!address || typeof address === 'string') {
					reject(new Error('no address'));
					return;
				}

				const url = `http://127.0.0.1:${address.port}/?token=${token}`;

				resolve({
					url,
					send(message: unknown) {
						const payload = `data: ${JSON.stringify(message)}\n\n`;
						for (const client of clients) {
							if (client.writableEnded || client.destroyed) {
								clients.delete(client);
								continue;
							}
							try {
								client.write(payload);
							} catch {
								clients.delete(client);
							}
						}
					},
					hasClients() {
						return clients.size > 0;
					},
					dispose() {
						for (const client of clients) {
							client.end();
						}
						clients.clear();
						server.close();
					},
				});
			});
		};

		listen(preferredPort);
	});
}
