import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { OrionServer, startServer } from './server';

let server: OrionServer | undefined;

function findEdge(): string | undefined {
	const roots = [
		process.env['ProgramFiles(x86)'],
		process.env['ProgramFiles'],
		process.env['LOCALAPPDATA'],
	].filter((root): root is string => Boolean(root));

	for (const root of roots) {
		const candidate = path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
		if (fs.existsSync(candidate)) {
			return candidate;
		}
	}
	return undefined;
}

function openWindow(url: string) {
	const edge = findEdge();

	if (edge) {
		spawn(edge, [`--app=${url}`, '--window-size=1800,1150'], {
			detached: true,
			stdio: 'ignore',
		}).unref();
		return;
	}

	spawn('cmd.exe', ['/c', 'start', '', url], {
		detached: true,
		stdio: 'ignore',
		windowsHide: true,
	}).unref();
}

export function activate(context: vscode.ExtensionContext) {
	const openCockpit = vscode.commands.registerCommand('orion.openCockpit', async () => {
		if (!server) {
			server = await startServer(context.extensionPath, (message) => {
				console.log('orion message', message);
			});
		}

		// Same URL every time, so Edge re-focuses the existing app window.
		openWindow(server.url);
	});

	context.subscriptions.push(openCockpit);
}

export function deactivate() {
	server?.dispose();
	server = undefined;
}
