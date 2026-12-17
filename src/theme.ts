import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

export interface ThemePalette {
	vars: Record<string, string>;
	ansi: string[];
}

const ANSI_KEYS = [
	'terminal.ansiBlack',
	'terminal.ansiRed',
	'terminal.ansiGreen',
	'terminal.ansiYellow',
	'terminal.ansiBlue',
	'terminal.ansiMagenta',
	'terminal.ansiCyan',
	'terminal.ansiWhite',
	'terminal.ansiBrightBlack',
	'terminal.ansiBrightRed',
	'terminal.ansiBrightGreen',
	'terminal.ansiBrightYellow',
	'terminal.ansiBrightBlue',
	'terminal.ansiBrightMagenta',
	'terminal.ansiBrightCyan',
	'terminal.ansiBrightWhite',
];

const ANSI_FALLBACK = [
	'#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5',
	'#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#e5e5e5',
];

interface ThemeContribution {
	label?: string;
	path?: string;
}

/**
 * Reads only the base colours from the active dark theme: the primary
 * background and the foreground text for content areas. Derived surfaces,
 * accents and UI chrome stay declared in cockpit.css. Light themes fall back
 * to the built-in One Dark Pro Night Flat base.
 */
export function resolveThemePalette(): ThemePalette | null {
	if (vscode.window.activeColorTheme.kind !== vscode.ColorThemeKind.Dark) {
		return null;
	}

	const label = vscode.workspace.getConfiguration('workbench').get<string>('colorTheme');
	if (!label) {
		return null;
	}

	for (const extension of vscode.extensions.all) {
		const themes = (extension.packageJSON?.contributes?.themes ?? []) as ThemeContribution[];

		for (const theme of themes) {
			if (!theme.label || !theme.path || theme.label.toLowerCase() !== label.toLowerCase()) {
				continue;
			}

			const file = path.join(extension.extensionUri.fsPath, theme.path);
			const colors = readThemeFile(file, 0);
			if (!colors) {
				return null;
			}

			const customizations = vscode.workspace
				.getConfiguration('workbench')
				.get<Record<string, string>>('colorCustomizations', {});

			const color = (key: string): string | undefined => {
				const override = customizations[key];
				if (typeof override === 'string' && override.trim()) {
					return override.trim();
				}
				const value = colors[key];
				return typeof value === 'string' && value.trim() ? value.trim() : undefined;
			};

			const bg = color('editor.background');
			if (!bg) {
				return null;
			}

			const text = color('editor.foreground') ?? color('foreground') ?? '#abb2bf';
			const ansi = ANSI_KEYS.map((key, index) => color(key) ?? ANSI_FALLBACK[index]);

			return {
				vars: {
					'--bg': bg,
					'--content-text': text,
				},
				ansi,
			};
		}
	}

	return null;
}

function readThemeFile(file: string, depth: number): Record<string, string> | null {
	if (depth > 4) {
		return null;
	}

	let parsed: { include?: unknown; colors?: unknown };
	try {
		parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
	} catch {
		return null;
	}

	let base: Record<string, string> = {};
	if (typeof parsed.include === 'string') {
		let includePath = path.resolve(path.dirname(file), parsed.include);
		if (!fs.existsSync(includePath) && !includePath.toLowerCase().endsWith('.json')) {
			includePath = `${includePath}.json`;
		}
		base = readThemeFile(includePath, depth + 1) ?? {};
	}

	const own = (parsed.colors ?? {}) as Record<string, string>;
	return { ...base, ...own };
}
