const token = document.querySelector('meta[name="orion-token"]').content;

const events = new EventSource('/events?token=' + encodeURIComponent(token));

events.onopen = () => {
	send({ type: 'ready' });
};

events.onmessage = (event) => {
	handleMessage(JSON.parse(event.data));
};

function send(message) {
	return fetch('/message?token=' + encodeURIComponent(token), {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(message),
	});
}

/* ---------- theme ---------- */

const THEME_PROPS = ['--bg', '--panel', '--panel-2', '--line', '--line-soft', '--sunken', '--raised'];

function applyTheme(surfaces) {
	const root = document.documentElement;

	if (!surfaces) {
		for (const prop of THEME_PROPS) {
			root.style.removeProperty(prop);
		}
		return;
	}

	root.style.setProperty('--bg', surfaces.bg);
	root.style.setProperty('--panel', surfaces.panel);
	root.style.setProperty('--panel-2', surfaces.panel2);
	root.style.setProperty('--line', surfaces.line);
	root.style.setProperty('--line-soft', withAlpha(surfaces.line, 0.55) || surfaces.line);

	// Hierarchy from the theme instead of borders: one step down for rails and
	// the output band, one step up for hovers and the active row.
	root.style.setProperty('--sunken', darken(surfaces.panel, 0.06) || surfaces.panel);
	root.style.setProperty('--raised', lighten(surfaces.panel2, 0.06) || surfaces.panel2);

	if (Array.isArray(surfaces.ansi) && surfaces.ansi.length === 16) {
		ansiPalette = surfaces.ansi.slice();
		renderOutput();
	}
}

function hexToRgb(hex) {
	const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex || '');
	if (!match) {
		return null;
	}

	let value = match[1];
	if (value.length === 3) {
		value = value
			.split('')
			.map((char) => char + char)
			.join('');
	}

	return {
		r: parseInt(value.slice(0, 2), 16),
		g: parseInt(value.slice(2, 4), 16),
		b: parseInt(value.slice(4, 6), 16),
	};
}

function toHex({ r, g, b }) {
	return '#' + [r, g, b].map((part) => part.toString(16).padStart(2, '0')).join('');
}

function withAlpha(hex, alpha) {
	const color = hexToRgb(hex);
	return color ? `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha})` : null;
}

function darken(hex, amount) {
	const color = hexToRgb(hex);
	return color
		? toHex({
				r: Math.round(color.r * (1 - amount)),
				g: Math.round(color.g * (1 - amount)),
				b: Math.round(color.b * (1 - amount)),
			})
		: null;
}

function lighten(hex, amount) {
	const color = hexToRgb(hex);
	return color
		? toHex({
				r: Math.round(color.r + (255 - color.r) * amount),
				g: Math.round(color.g + (255 - color.g) * amount),
				b: Math.round(color.b + (255 - color.b) * amount),
			})
		: null;
}

function handleMessage(message) {
	if (message.type === 'git') {
		renderGit(message.state);
	} else if (message.type === 'log') {
		addEntry({
			source: message.source || 'cmd',
			text: message.text,
			tone: message.tone || 'plain',
			raw: message.raw === true,
			detail: message.detail === true,
		});
	} else if (message.type === 'revert-done') {
		reverting = false;
		updatePushButton();
	} else if (message.type === 'amend-done') {
		amending = false;
		updatePushButton();
	} else if (message.type === 'commit-done') {
		committing = false;
		commitPushing = false;
		pushing = false;
		if (message.ok) {
			commitInput.value = '';
		}
		updateCommitButton();
		updatePushButton();
	} else if (message.type === 'branches') {
		renderBranches(message.list);
	} else if (message.type === 'settings') {
		pushAfterCommit = Boolean(message.state && message.state.autoPush);
		renderPushToggle();
	} else if (message.type === 'cwd') {
		cmdRoot.textContent = message.name || '';
		cmdRoot.title = message.name || '';
	} else if (message.type === 'run-start') {
		startRunUi(message.command);
	} else if (message.type === 'run-end') {
		endRunUi(message.code);
	} else if (message.type === 'run-refused') {
		setRunStatus('refused', 'err');
	} else if (message.type === 'git-log') {
		historyCommits = message.commits;
		renderHistory();
	} else if (message.type === 'presets') {
		commandPresets = message.list || [];
	} else if (message.type === 'servers') {
		renderServers(message.list);
	} else if (message.type === 'theme') {
		applyTheme(message.surfaces);
	} else if (message.type === 'notes') {
		renderNotes(message.list);
	} else if (message.type === 'note') {
		showNote(message.name, message.text);
	} else if (message.type === 'note-renamed') {
		if (currentNote === message.from) {
			currentNote = message.name;
			noteName.value = baseName(message.name);
			markActiveNote();
		}
	} else if (message.type === 'note-deleted') {
		if (currentNote === message.name) {
			currentNote = '';
			noteName.value = '';
			noteText.innerHTML = '';
			setEditorEnabled(false);
			updateEmptyState();
		}
	} else if (message.type === 'push-done') {
		// A commit with auto push also triggers push-done; keep the button locked
		// until the whole commit sequence reports back.
		if (!committing) {
			pushing = false;
			updatePushButton();
		}
	} else if (message.type === 'pull-done') {
		pulling = false;
		updatePushButton();
	}
}

/* ---------- git ---------- */

const el = {
	branch: document.getElementById('branch'),
	track: document.getElementById('track'),
	trackAhead: document.getElementById('ahead-count'),
	trackBehind: document.getElementById('behind-count'),
	unstaged: document.getElementById('unstaged'),
	staged: document.getElementById('staged'),
	unstagedCount: document.getElementById('unstaged-count'),
	stagedCount: document.getElementById('staged-count'),
	pushCount: document.getElementById('push-count'),
	stageAll: document.getElementById('stage-all'),
	unstageAll: document.getElementById('unstage-all'),
};

let stagedCount = 0;

function statusClass(letter) {
	if (letter === '?') return 'st-u';
	if (letter === 'A') return 'st-a';
	if (letter === 'D') return 'st-d';
	if (letter === 'R' || letter === 'C') return 'st-r';
	return 'st-m';
}

function renderGit(state) {
	if (!state) {
		return;
	}

	el.branch.textContent = state.branch || 'no repo';
	el.track.hidden = !state.branch;
	el.trackAhead.textContent = '\u2191' + state.ahead;
	el.trackAhead.classList.toggle('has', state.ahead > 0);
	el.trackBehind.textContent = '\u2193' + state.behind;
	el.trackBehind.classList.toggle('has', state.behind > 0);
	el.unstagedCount.textContent = String(state.unstaged.length);
	el.stagedCount.textContent = String(state.staged.length);
	el.pushCount.textContent = state.ahead > 0 ? '\u2191' + state.ahead : '';

	renderList(el.unstaged, state.unstaged, '+', 'stage');
	renderList(el.staged, state.staged, '\u2212', 'unstage');

	stagedCount = state.staged.length;
	aheadCount = state.ahead;
	hasUpstream = Boolean(state.upstream);
	el.stageAll.disabled = state.unstaged.length === 0;
	el.unstageAll.disabled = state.staged.length === 0;
	updateCommitButton();
	updatePushButton();
}

el.stageAll.addEventListener('click', () => send({ type: 'stage-all' }));
el.unstageAll.addEventListener('click', () => send({ type: 'unstage-all' }));

function renderList(container, files, action, kind) {
	container.replaceChildren(...files.map((file) => buildRow(file, action, kind)));
}

function buildRow(file, action, kind) {
	const row = document.createElement('div');
	row.className = 'gfile';
	row.title = file.path;

	const status = document.createElement('span');
	status.className = 'st ' + statusClass(file.letter);
	status.textContent = file.letter;

	const pathEl = document.createElement('span');
	pathEl.className = 'gpath';

	if (file.dir) {
		const dir = document.createElement('span');
		dir.className = 'gdir';
		dir.textContent = file.dir;
		pathEl.append(dir);
	}

	const name = document.createElement('span');
	name.className = 'gname';
	name.textContent = file.name;
	pathEl.append(name);

	const button = document.createElement('button');
	button.className = 'gact';
	button.type = 'button';
	button.textContent = action;
	button.addEventListener('click', (event) => {
		event.stopPropagation();
		send({ type: kind, path: file.path });
	});

	row.addEventListener('click', (event) => {
		if (event.shiftKey) {
			send({ type: kind, path: file.path });
		}
	});

	row.append(status, pathEl, button);
	return row;
}

/* ---------- branches ---------- */

const branchButton = document.getElementById('branch');
const branchPop = document.getElementById('branch-pop');
const branchList = document.getElementById('branch-list');
let branchesOpen = false;

function setBranchesOpen(open) {
	branchesOpen = open;
	branchPop.hidden = !open;
	branchButton.classList.toggle('is-open', open);
	if (open) {
		branchList.replaceChildren();
		send({ type: 'branches' });
	}
}

branchButton.addEventListener('click', (event) => {
	event.stopPropagation();
	setBranchesOpen(!branchesOpen);
});

branchPop.addEventListener('click', (event) => {
	event.stopPropagation();
});

document.addEventListener('click', () => {
	if (branchesOpen) {
		setBranchesOpen(false);
	}
});

document.addEventListener('keydown', (event) => {
	if (event.key === 'Escape' && branchesOpen) {
		setBranchesOpen(false);
	}
});

function renderBranches(list) {
	branchList.replaceChildren(
		...list.map((branch) => {
			const row = document.createElement('button');
			row.type = 'button';
			row.className = 'branch-row' + (branch.current ? ' is-current' : '');
			row.textContent = branch.name;
			row.title = branch.name;
			row.addEventListener('click', () => {
				setBranchesOpen(false);
				if (!branch.current) {
					send({ type: 'checkout', branch: branch.name, remote: branch.remote });
				}
			});
			return row;
		})
	);
}

/* ---------- notes ---------- */

const noteList = document.getElementById('note-list');
const noteName = document.getElementById('note-name');
const noteText = document.getElementById('note-text');
const noteNew = document.getElementById('note-new');
const noteDelete = document.getElementById('note-delete');
const noteTools = document.getElementById('note-tools');
const noteEmpty = document.getElementById('note-empty');
const noteEmptyNew = document.getElementById('note-empty-new');

let currentNote = '';
let saveTimer = undefined;

function updateEmptyState() {
	const empty = !currentNote;
	noteEmpty.hidden = !empty;
	document.querySelector('.notes-body').hidden = empty;
}

noteEmptyNew.addEventListener('click', () => send({ type: 'note-create' }));

function isHtmlNote(name) {
	return /\.html$/i.test(name);
}

function baseName(name) {
	return name.replace(/\.(md|html)$/i, '');
}

function setEditorEnabled(enabled) {
	noteText.setAttribute('contenteditable', enabled ? 'true' : 'false');
	noteName.disabled = !enabled;
	noteDelete.disabled = !enabled;
	noteTools.classList.toggle('is-disabled', !enabled);
}

setEditorEnabled(false);

function renderNotes(list) {
	noteList.replaceChildren(
		...list.map((note) => {
			const row = document.createElement('div');
			row.className = 'note-item' + (note.name === currentNote ? ' is-active' : '');
			row.textContent = baseName(note.name);
			row.title = note.name;
			row.addEventListener('click', () => openNote(note.name));
			return row;
		})
	);

	if (!currentNote && list.length > 0) {
		openNote(list[0].name);
	}

	if (list.length === 0) {
		updateEmptyState();
	}
}

function openNote(name) {
	if (name === currentNote) {
		return;
	}
	flushSave();
	send({ type: 'note-open', name });
}

function showNote(name, text) {
	currentNote = name;
	noteName.value = baseName(name);

	if (isHtmlNote(name)) {
		noteText.innerHTML = text;
	} else {
		noteText.textContent = '';
		for (const line of text.split(/\r?\n/)) {
			const row = document.createElement('div');
			row.textContent = line || '\u00a0';
			noteText.append(row);
		}
	}

	setEditorEnabled(true);
	markActiveNote();
	updateEmptyState();
}

function markActiveNote() {
	for (const row of noteList.children) {
		row.classList.toggle('is-active', row.title === currentNote);
	}
}

function scheduleSave() {
	if (!currentNote) {
		return;
	}
	clearTimeout(saveTimer);
	saveTimer = setTimeout(flushSave, 400);
}

function flushSave() {
	if (!currentNote) {
		return;
	}
	clearTimeout(saveTimer);
	saveTimer = undefined;

	const text = isHtmlNote(currentNote) ? noteText.innerHTML : noteText.innerText;
	send({ type: 'note-save', name: currentNote, text });
}

noteText.addEventListener('input', scheduleSave);
noteText.addEventListener('blur', flushSave);

noteName.addEventListener('blur', () => {
	if (!currentNote) {
		return;
	}
	const next = noteName.value.trim();
	const current = baseName(currentNote);
	if (!next || next === current) {
		noteName.value = current;
		return;
	}
	send({ type: 'note-rename', from: currentNote, name: next });
});

noteName.addEventListener('keydown', (event) => {
	if (event.key === 'Enter') {
		noteName.blur();
	} else if (event.key === 'Escape') {
		noteName.value = baseName(currentNote);
		noteName.blur();
	}
});

noteNew.addEventListener('click', () => send({ type: 'note-create' }));

noteDelete.addEventListener('click', async () => {
	if (!currentNote) {
		return;
	}
	const ok = await confirmAction('Delete ' + currentNote + '? This cannot be undone.', 'Delete');
	if (ok) {
		send({ type: 'note-delete', name: currentNote });
	}
});

/* ---------- modal ---------- */

const modal = document.getElementById('modal');
const modalText = document.getElementById('modal-text');
const modalOk = document.getElementById('modal-ok');
const modalCancel = document.getElementById('modal-cancel');
const modalExtra = document.getElementById('modal-extra');
let modalResolve = null;

function confirmAction(text, okLabel, extraLabel) {
	modalText.textContent = text;
	modalOk.textContent = okLabel;
	modalExtra.hidden = !extraLabel;
	modalExtra.textContent = extraLabel || '';
	modal.hidden = false;
	return new Promise((resolve) => {
		modalResolve = resolve;
	});
}

function closeModal(result) {
	modal.hidden = true;
	const resolve = modalResolve;
	modalResolve = null;
	if (resolve) {
		resolve(result);
	}
}

modalOk.addEventListener('click', () => closeModal('ok'));
modalExtra.addEventListener('click', () => closeModal('extra'));
modalCancel.addEventListener('click', () => closeModal(null));
modal.addEventListener('click', (event) => {
	if (event.target === modal) {
		closeModal(null);
	}
});
document.addEventListener('keydown', (event) => {
	if (modal.hidden) {
		return;
	}
	if (event.key === 'Escape') {
		closeModal(null);
	} else if (event.key === 'Enter') {
		closeModal('ok');
	}
});

/* ---------- typed confirmation ---------- */

const phraseModal = document.getElementById('phrase-modal');
const phraseText = document.getElementById('phrase-text');
const phraseInput = document.getElementById('phrase-input');
const phraseOk = document.getElementById('phrase-ok');
const phraseCancel = document.getElementById('phrase-cancel');
let phraseResolve = null;

function typeConfirm(text, okLabel) {
	phraseText.textContent = text;
	phraseOk.textContent = okLabel;
	phraseInput.value = '';
	phraseOk.disabled = true;
	phraseModal.hidden = false;
	phraseInput.focus();

	return new Promise((resolve) => {
		phraseResolve = resolve;
	});
}

function closePhrase(result) {
	phraseModal.hidden = true;
	const resolve = phraseResolve;
	phraseResolve = null;
	if (resolve) {
		resolve(result);
	}
}

phraseInput.addEventListener('input', () => {
	phraseOk.disabled = phraseInput.value.trim().toLowerCase() !== 'confirm';
});
phraseOk.addEventListener('click', () => closePhrase(true));
phraseCancel.addEventListener('click', () => closePhrase(false));
phraseModal.addEventListener('click', (event) => {
	if (event.target === phraseModal) {
		closePhrase(false);
	}
});
phraseInput.addEventListener('keydown', (event) => {
	if (event.key === 'Escape') {
		closePhrase(false);
	} else if (event.key === 'Enter' && !phraseOk.disabled) {
		closePhrase(true);
	}
});

/* ---------- servers ---------- */

const serverList = document.getElementById('server-list');
const serverAdd = document.getElementById('server-add');
const serverDialog = document.getElementById('server-dialog');
const serverDialogTitle = document.getElementById('server-dialog-title');
const serverNameInput = document.getElementById('server-name');
const serverSave = document.getElementById('server-save');
const serverCancel = document.getElementById('server-cancel');
const serverDelete = document.getElementById('server-delete');
const serverError = document.getElementById('server-error');
const serverCommandError = document.getElementById('server-command-error');
const commandBtn = document.getElementById('server-command-btn');
const commandValue = document.getElementById('server-command-value');
const commandPop = document.getElementById('server-command-pop');
const commandList = document.getElementById('server-command-list');
const customInput = document.getElementById('server-custom');

const RESERVED_NAMES = ['git', 'cmd', 'all'];

let editingServerId = '';
let serverEntries = [];
let commandPresets = [];
let selectedCommand = '';
let customMode = false;

function setCommandLabel() {
	const value = customMode ? 'Custom' : selectedCommand;
	commandValue.textContent = value || 'Choose a command\u2026';
	commandValue.classList.toggle('is-empty', !selectedCommand && !customMode);
}

function renderCommandRows() {
	const nodes = [];
	let lastGroup = '';

	for (const preset of commandPresets) {
		if (preset.group !== lastGroup) {
			lastGroup = preset.group;
			const head = document.createElement('div');
			head.className = 'command-group';
			head.textContent = preset.group;
			nodes.push(head);
		}

		const row = document.createElement('button');
		row.type = 'button';
		row.className = 'command-row' + (!customMode && preset.command === selectedCommand ? ' is-active' : '');
		row.textContent = preset.command;

		row.addEventListener('click', () => {
			customMode = false;
			selectedCommand = preset.command;
			customInput.hidden = true;
			commandPop.hidden = true;
			serverCommandError.textContent = '';
			setCommandLabel();
		});

		nodes.push(row);
	}

	const divider = document.createElement('div');
	divider.className = 'command-divider';

	const custom = document.createElement('button');
	custom.type = 'button';
	custom.className = 'command-row command-custom' + (customMode ? ' is-active' : '');
	custom.textContent = 'Custom';
	custom.addEventListener('click', () => {
		customMode = true;
		selectedCommand = '';
		customInput.hidden = false;
		commandPop.hidden = true;
		customInput.focus();
		setCommandLabel();
	});

	nodes.push(divider, custom);
	commandList.replaceChildren(...nodes);
}

function openCommandPop() {
	renderCommandRows();
	commandPop.hidden = false;
}

function closeCommandPop() {
	commandPop.hidden = true;
}

commandBtn.addEventListener('click', (event) => {
	event.stopPropagation();
	if (commandPop.hidden) {
		openCommandPop();
	} else {
		closeCommandPop();
	}
});

commandPop.addEventListener('click', (event) => event.stopPropagation());

document.addEventListener('click', () => {
	if (!commandPop.hidden) {
		closeCommandPop();
	}
});

customInput.addEventListener('input', setCommandLabel);

function actionButton(glyph, title, disabled, onClick) {
	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'icon-btn';
	button.textContent = glyph;
	button.title = title;
	button.disabled = disabled;
	button.addEventListener('click', (event) => {
		event.stopPropagation();
		onClick();
	});
	return button;
}

function buildServerRow(entry) {
	const row = document.createElement('div');
	row.className = 'server-row';

	const dot = document.createElement('span');
	dot.className =
		'dot' +
		(entry.status === 'running' ? ' dot-on' : '') +
		(entry.status === 'crashed' ? ' dot-err' : '');

	const name = document.createElement('span');
	name.className = 'server-name';
	name.textContent = entry.name;

	const command = document.createElement('span');
	command.className = 'server-command';
	command.textContent = entry.command;
	command.title = entry.command;

	const actions = document.createElement('span');
	actions.className = 'row-actions';
	actions.append(
		actionButton('\u25b6', 'Start', entry.status === 'running', () =>
			send({ type: 'server-start', id: entry.id })
		),
		actionButton('\u21bb', 'Restart', entry.status !== 'running', () =>
			send({ type: 'server-restart', id: entry.id })
		),
		actionButton('\u25a0', 'Stop', entry.status !== 'running', () =>
			send({ type: 'server-stop', id: entry.id })
		)
	);

	row.append(dot, name, actions, command);

	row.addEventListener('click', (event) => {
		if (event.target.closest('button')) {
			return;
		}
		openServerDialog(entry);
	});

	return row;
}

function renderServers(list) {
	serverEntries = list;
	const names = list.map((entry) => entry.name).reverse();
	sources = ['git', 'cmd', ...names];

	if (selectedSource !== 'all' && !sources.includes(selectedSource)) {
		selectedSource = 'all';
	}

	renderFilters();
	renderOutput();

	serverList.replaceChildren(...list.map(buildServerRow));
	serverAdd.disabled = list.length >= 5;
}

function openServerDialog(entry) {
	editingServerId = entry ? entry.id : '';
	serverDialogTitle.textContent = entry ? 'Edit server' : 'New server';
	serverError.textContent = '';
	serverCommandError.textContent = '';
	serverDelete.hidden = !entry;

	const defaultPreset = commandPresets[0];
	const defaultCommand = defaultPreset?.command ?? '';
	const defaultTaken = !entry && serverEntries.some((server) => server.command === defaultCommand);

	serverNameInput.value = entry ? entry.name : defaultTaken ? '' : (defaultPreset?.label ?? '');

	customMode = entry ? !commandPresets.some((preset) => preset.command === entry.command) : false;
	selectedCommand = customMode ? '' : entry ? entry.command : defaultTaken ? '' : defaultCommand;
	customInput.value = customMode ? entry.command : '';
	customInput.hidden = !customMode;
	setCommandLabel();

	closeCommandPop();
	serverDialog.hidden = false;
	serverNameInput.focus();
}

function closeServerDialog() {
	serverDialog.hidden = true;
	editingServerId = '';
	closeCommandPop();
}

function saveServerDialog() {
	const name = serverNameInput.value.trim();
	const command = customMode ? customInput.value.trim() : selectedCommand.trim();

	serverError.textContent = '';
	serverCommandError.textContent = '';

	if (!name) {
		serverError.textContent = 'name is required';
		serverNameInput.focus();
		return;
	}

	if (RESERVED_NAMES.includes(name.toLowerCase())) {
		serverError.textContent = 'reserved name';
		serverNameInput.focus();
		return;
	}

	if (!command) {
		serverCommandError.textContent = 'command is required';
		return;
	}

	const duplicate = serverEntries.some(
		(entry) => entry.id !== editingServerId && entry.name.toLowerCase() === name.toLowerCase()
	);

	if (duplicate) {
		serverError.textContent = 'name already used';
		return;
	}

	send({ type: 'server-save', id: editingServerId || undefined, name, command });
	closeServerDialog();
}

serverNameInput.addEventListener('input', () => {
	serverError.textContent = '';
});

customInput.addEventListener('input', () => {
	serverCommandError.textContent = '';
});

serverAdd.addEventListener('click', () => openServerDialog());
serverCancel.addEventListener('click', closeServerDialog);
serverSave.addEventListener('click', saveServerDialog);
serverDialog.addEventListener('click', (event) => {
	if (event.target === serverDialog) {
		closeServerDialog();
	}
});

for (const input of [serverNameInput, customInput]) {
	input.addEventListener('keydown', (event) => {
		if (event.key === 'Enter') {
			saveServerDialog();
		}
	});
}

serverDelete.addEventListener('click', async () => {
	if (!editingServerId) {
		return;
	}
	const ok = await confirmAction('Delete this server?', 'Delete');
	if (!ok) {
		return;
	}
	send({ type: 'server-delete', id: editingServerId });
	closeServerDialog();
});

/* ---------- terminal ---------- */

const cmdField = document.getElementById('cmd-field');
const cmdEcho = document.getElementById('cmd-echo');
const cmdStatus = document.getElementById('cmd-status');
const cmdRoot = document.getElementById('cmd-root');
const fakeCaret = document.getElementById('fake-caret');
const liveCaret = document.getElementById('live-caret');
const measureCanvas = document.createElement('canvas');
const measureContext = measureCanvas.getContext('2d');

function updateLiveCaret() {
	const focused = document.activeElement === cmdField;
	const collapsed = cmdField.selectionStart === cmdField.selectionEnd;

	if (!focused || !collapsed) {
		liveCaret.hidden = true;
		return;
	}

	const style = getComputedStyle(cmdField);
	measureContext.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;

	const before = cmdField.value.slice(0, cmdField.selectionStart ?? 0);
	const offset = measureContext.measureText(before).width - cmdField.scrollLeft;

	liveCaret.style.transform = `translateX(${offset}px)`;
	liveCaret.hidden = false;
}
let running = false;
let runTick = undefined;
let runStarted = 0;

function setRunStatus(text, tone) {
	cmdStatus.textContent = text;
	cmdStatus.className = 'cmd-status' + (tone ? ' is-' + tone : '');
}

function startRunUi(command) {
	running = true;
	runStarted = Date.now();
	cmdEcho.textContent = '\u203a ' + command;
	cmdField.value = '';
	cmdField.readOnly = true;
	updateFakeCaret();
	setRunStatus('running', 'run');

	clearInterval(runTick);
	runTick = setInterval(() => {
		setRunStatus(Math.round((Date.now() - runStarted) / 1000) + 's', 'run');
	}, 250);
}

function endRunUi(code) {
	running = false;
	clearInterval(runTick);
	runTick = undefined;
	cmdField.readOnly = false;

	const seconds = ((Date.now() - runStarted) / 1000).toFixed(1) + 's';
	if (code === 0) {
		setRunStatus('\u2713 ' + seconds, 'ok');
	} else if (code === null) {
		setRunStatus('cancelled', 'err');
	} else {
		setRunStatus('\u2717 exit ' + code + ' \u00b7 ' + seconds, 'err');
	}

	cmdField.focus();
}

function updateFakeCaret() {
	fakeCaret.hidden = document.activeElement === cmdField || cmdField.value.length > 0;
	updateLiveCaret();
}

document.querySelector('.zone-cmd').addEventListener('click', () => {
	cmdField.focus();
});

cmdField.addEventListener('focus', updateFakeCaret);
cmdField.addEventListener('blur', updateFakeCaret);
cmdField.addEventListener('input', updateFakeCaret);
cmdField.addEventListener('click', updateFakeCaret);
cmdField.addEventListener('keyup', updateFakeCaret);
cmdField.addEventListener('select', updateFakeCaret);

cmdField.addEventListener('keydown', (event) => {	if (running) {
		if (event.ctrlKey && (event.key === 'c' || event.key === 'C')) {
			event.preventDefault();
			send({ type: 'run-cancel' });
		}
		return;
	}

	if (event.key === 'Enter') {
		const command = cmdField.value.trim();
		if (command) {
			send({ type: 'run', command });
		}
	}
});

/* ---------- note formatting ---------- */

const DEFAULT_TEXT = '#ccd3dd';

let stickyColor = DEFAULT_TEXT;
let savedRange = null;

function restoreSelection() {
	if (!savedRange) {
		return false;
	}
	const selection = window.getSelection();
	if (!selection) {
		return false;
	}
	selection.removeAllRanges();
	selection.addRange(savedRange);
	return true;
}

document.addEventListener('selectionchange', () => {
	const selection = window.getSelection();
	if (!selection || selection.rangeCount === 0) {
		return;
	}
	const range = selection.getRangeAt(0);
	if (noteText.contains(range.commonAncestorContainer)) {
		savedRange = range.cloneRange();
	}
});

function applyCommand(command, value) {
	if (!currentNote) {
		return;
	}
	noteText.focus();
	restoreSelection();
	document.execCommand('styleWithCSS', false, true);
	document.execCommand(command, false, value);
	scheduleSave();
	updateToolState();
}

function rgbOf(hex) {
	const value = hex.replace('#', '');
	const r = parseInt(value.slice(0, 2), 16);
	const g = parseInt(value.slice(2, 4), 16);
	const b = parseInt(value.slice(4, 6), 16);
	return `rgb(${r}, ${g}, ${b})`;
}

function updateToolState() {
	if (!currentNote) {
		return;
	}

	const block = (document.queryCommandValue('formatBlock') || 'p').toLowerCase();
	const normalized = ['h1', 'h2', 'h3'].includes(block) ? block : 'p';

	for (const button of noteTools.querySelectorAll('[data-block]')) {
		button.classList.toggle('is-active', button.dataset.block === normalized);
	}

	const color = document.queryCommandValue('foreColor');
	for (const dot of noteTools.querySelectorAll('.color-dot')) {
		dot.classList.toggle('is-active', rgbOf(dot.dataset.color) === color);
	}
}

document.addEventListener('selectionchange', () => {
	if (document.activeElement === noteText || noteText.contains(document.activeElement)) {
		updateToolState();
	}
});

for (const button of noteTools.querySelectorAll('[data-block]')) {
	button.addEventListener('mousedown', (event) => event.preventDefault());
	button.addEventListener('click', () => applyCommand('formatBlock', button.dataset.block));
}

for (const dot of noteTools.querySelectorAll('.color-dot')) {
	dot.addEventListener('mousedown', (event) => event.preventDefault());
	dot.addEventListener('click', () => {
		stickyColor = rgbOf(dot.dataset.color);
		applyCommand('foreColor', dot.dataset.color);
	});
}

// New lines keep the last chosen text colour.
noteText.addEventListener('keydown', (event) => {
	if (event.key !== 'Enter' || event.shiftKey) {
		return;
	}

	const color = stickyColor;
	requestAnimationFrame(() => {
		document.execCommand('styleWithCSS', false, true);
		if (color && color !== rgbOf(DEFAULT_TEXT)) {
			document.execCommand('foreColor', false, color);
		}
	});
});

noteText.addEventListener('paste', (event) => {
	event.preventDefault();
	const text = event.clipboardData ? event.clipboardData.getData('text/plain') : '';
	if (text) {
		document.execCommand('insertText', false, text);
	}
});

/* ---------- commit ---------- */

const commitInput = document.getElementById('commit-msg');
const commitButton = document.getElementById('commit-btn');
const pushButton = document.getElementById('push-btn');
const pushToggle = document.getElementById('push-toggle');
const pullButton = document.getElementById('pull-btn');
let committing = false;
let pushing = false;
let pulling = false;
let commitPushing = false;
let amending = false;
let reverting = false;
let aheadCount = 0;
let hasUpstream = false;
let pushAfterCommit = false;

function updateCommitButton() {
	const ready = !committing && stagedCount > 0 && commitInput.value.trim().length > 0;
	commitButton.disabled = !ready;
	commitButton.textContent = committing
		? 'Committing\u2026'
		: pushAfterCommit
			? 'Commit & Push'
			: 'Commit';
}

function renderPushToggle() {
	pushToggle.classList.toggle('is-on', pushAfterCommit);
	pushToggle.setAttribute('aria-checked', pushAfterCommit ? 'true' : 'false');
	updateCommitButton();
}

function submitCommit() {
	const message = commitInput.value.trim();
	if (!message || stagedCount === 0 || committing) {
		return;
	}
	committing = true;
	commitPushing = pushAfterCommit;
	updateCommitButton();
	updatePushButton();
	send({ type: 'commit', message, push: pushAfterCommit });
}

commitInput.addEventListener('input', updateCommitButton);
commitInput.addEventListener('keydown', (event) => {
	if (event.key === 'Enter') {
		submitCommit();
	}
});
commitButton.addEventListener('click', submitCommit);

pushToggle.addEventListener('click', () => {
	pushAfterCommit = !pushAfterCommit;
	renderPushToggle();
	send({ type: 'set-setting', key: 'autoPush', value: pushAfterCommit });
});

function updatePullButton() {
	pullButton.disabled = pulling || !hasUpstream || committing || pushing || commitPushing || amending || reverting;
	pullButton.firstChild.textContent = pulling ? 'Pulling ' : 'Pull ';
}

function updatePushButton() {
	pushButton.disabled = pushing || commitPushing || amending || reverting || (aheadCount === 0 && hasUpstream);
	pushButton.firstChild.textContent = pushing ? 'Pushing ' : 'Push ';
	updatePullButton();
}

function submitPull() {
	if (pulling || !hasUpstream) {
		return;
	}
	pulling = true;
	updatePullButton();
	send({ type: 'git-pull' });
}

pullButton.addEventListener('click', submitPull);

/* Keeps ahead/behind fresh while the window is visible; Pull works without it. */
setInterval(() => {
	if (!document.hidden) {
		send({ type: 'git-fetch' });
	}
}, 60_000);

window.addEventListener('focus', () => {
	send({ type: 'git-fetch' });
});

function submitPush() {
	if (pushing || committing || (aheadCount === 0 && hasUpstream)) {
		return;
	}
	pushing = true;
	updatePushButton();
	send({ type: 'push' });
}

pushButton.addEventListener('click', submitPush);

/* ---------- ansi ---------- */

const ANSI_COLORS = [
	'#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5',
	'#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#e5e5e5',
];

let ansiPalette = ANSI_COLORS.slice();

function ansi256(index) {
	if (index < 16) {
		return ansiPalette[index];
	}
	if (index >= 232) {
		const level = 8 + (index - 232) * 10;
		return `rgb(${level}, ${level}, ${level})`;
	}

	const value = index - 16;
	const step = (n) => (n === 0 ? 0 : 55 + n * 40);
	const r = Math.floor(value / 36);
	const g = Math.floor((value % 36) / 6);
	const b = value % 6;
	return `rgb(${step(r)}, ${step(g)}, ${step(b)})`;
}

function applyAnsiCodes(state, codes) {
	const parts = codes.split(';').map((part) => (part === '' ? 0 : Number(part)));

	for (let i = 0; i < parts.length; i += 1) {
		const code = parts[i];

		if (code === 0) {
			state.fg = null;
			state.bg = null;
			state.bold = false;
			state.dim = false;
			state.underline = false;
		} else if (code === 1) {
			state.bold = true;
		} else if (code === 2) {
			state.dim = true;
		} else if (code === 4) {
			state.underline = true;
		} else if (code === 22) {
			state.bold = false;
			state.dim = false;
		} else if (code === 24) {
			state.underline = false;
		} else if (code >= 30 && code <= 37) {
			state.fg = ansiPalette[code - 30];
		} else if (code === 39) {
			state.fg = null;
		} else if (code >= 40 && code <= 47) {
			state.bg = ansiPalette[code - 40];
		} else if (code === 49) {
			state.bg = null;
		} else if (code >= 90 && code <= 97) {
			state.fg = ansiPalette[code - 90 + 8];
		} else if (code >= 100 && code <= 107) {
			state.bg = ansiPalette[code - 100 + 8];
		} else if (code === 38 || code === 48) {
			const target = code === 38 ? 'fg' : 'bg';
			const mode = parts[i + 1];

			if (mode === 5) {
				state[target] = ansi256(parts[i + 2]);
				i += 2;
			} else if (mode === 2) {
				state[target] = `rgb(${parts[i + 2]}, ${parts[i + 3]}, ${parts[i + 4]})`;
				i += 4;
			}
		}
	}
}

function appendAnsiSpan(parent, text, state) {
	if (!text) {
		return;
	}

	const span = document.createElement('span');
	span.textContent = text;

	if (state.fg) {
		span.style.color = state.fg;
	}
	if (state.bg) {
		span.style.backgroundColor = state.bg;
	}
	if (state.bold) {
		span.style.fontWeight = '600';
	}
	if (state.dim) {
		span.style.opacity = '0.7';
	}
	if (state.underline) {
		span.style.textDecoration = 'underline';
	}

	parent.append(span);
}

function ansiFragment(text) {
	const cleaned = text
		.replace(/\u001b\][^\u0007]*(\u0007|\u001b\\)/g, '')
		.replace(/\u001b\[[0-9;?]*[A-LN-Za-ln-z]/g, '');

	const fragment = document.createDocumentFragment();
	const state = { fg: null, bg: null, bold: false, dim: false, underline: false };
	const pattern = /\u001b\[([0-9;]*)m/g;
	let last = 0;
	let match = pattern.exec(cleaned);

	while (match) {
		appendAnsiSpan(fragment, cleaned.slice(last, match.index), state);
		applyAnsiCodes(state, match[1]);
		last = pattern.lastIndex;
		match = pattern.exec(cleaned);
	}

	appendAnsiSpan(fragment, cleaned.slice(last), state);
	return fragment;
}

/* ---------- history ---------- */

const historyBtn = document.getElementById('history-btn');
const historyOverlay = document.getElementById('history-overlay');
const historyClose = document.getElementById('history-close');
const historyList = document.getElementById('history-list');
const historySearch = document.getElementById('history-search');
const commitMenu = document.getElementById('commit-menu');
const promptModal = document.getElementById('prompt-modal');
const promptTitle = document.getElementById('prompt-title');
const promptInput = document.getElementById('prompt-input');
const promptSave = document.getElementById('prompt-save');
const promptExtra = document.getElementById('prompt-extra');
const promptCancel = document.getElementById('prompt-cancel');

let historyCommits = [];
let promptResolve = null;

function closeHistory() {
	historyOverlay.hidden = true;
	commitMenu.hidden = true;
}

function promptAction(title, initial, okLabel, extraLabel) {
	promptTitle.textContent = title;
	promptInput.value = initial;
	promptSave.textContent = okLabel;
	promptExtra.hidden = !extraLabel;
	promptExtra.textContent = extraLabel || '';
	promptModal.hidden = false;
	promptInput.focus();
	promptInput.select();

	return new Promise((resolve) => {
		promptResolve = resolve;
	});
}

function closePrompt(value) {
	promptModal.hidden = true;
	const resolve = promptResolve;
	promptResolve = null;
	if (resolve) {
		resolve(value);
	}
}

promptSave.addEventListener('click', () => closePrompt({ text: promptInput.value, remote: false }));
promptExtra.addEventListener('click', () => closePrompt({ text: promptInput.value, remote: true }));
promptCancel.addEventListener('click', () => closePrompt(null));
promptModal.addEventListener('click', (event) => {
	if (event.target === promptModal) {
		closePrompt(null);
	}
});
promptInput.addEventListener('keydown', (event) => {
	if (event.key === 'Enter') {
		closePrompt({ text: promptInput.value, remote: false });
	} else if (event.key === 'Escape') {
		closePrompt(null);
	}
});

async function renameCommit(commit) {
	const result = await promptAction(
		'Rename commit',
		commit.subject,
		'Save',
		hasUpstream ? 'Save & push' : undefined
	);

	if (!result || !result.text.trim()) {
		return;
	}

	closeHistory();
	amending = true;
	updatePushButton();
	send({ type: 'git-amend', message: result.text.trim(), remote: result.remote });
}

async function revertCommitAction(commit) {
	const choice = await confirmAction(
		`Revert ${commit.hash}? This creates a new commit.`,
		'Revert',
		hasUpstream ? 'Revert & push' : undefined
	);

	if (!choice) {
		return;
	}

	closeHistory();
	reverting = true;
	updatePushButton();
	send({ type: 'git-revert', sha: commit.hash, remote: choice === 'extra' });
}

async function resetAction(commit, mode) {
	const text =
		mode === 'hard'
			? `Discard everything after ${commit.hash}? This cannot be undone.`
			: `Move the branch to ${commit.hash}? Later commits disappear, their changes stay staged.`;
	const okLabel = mode === 'hard' ? 'Discard' : 'Reset';
	const extraLabel = hasUpstream ? `${okLabel} & push` : undefined;

	const choice = await confirmAction(text, okLabel, extraLabel);
	if (!choice) {
		return;
	}

	if (choice === 'extra' && mode === 'hard') {
		const typed = await typeConfirm(text, `${okLabel} & push`);
		if (!typed) {
			return;
		}
	}

	closeHistory();
	send({ type: 'git-reset', sha: commit.hash, mode, remote: choice === 'extra' });
}

function menuItem(label, enabled, onClick) {
	const button = document.createElement('button');
	button.type = 'button';
	button.disabled = !enabled;
	button.textContent = label;

	if (enabled && onClick) {
		button.addEventListener('click', (event) => {
			event.stopPropagation();
			commitMenu.hidden = true;
			onClick();
		});
	}

	return button;
}

function openCommitMenu(commit, isHead, x, y) {
	commitMenu.replaceChildren(
		menuItem('Rename commit', isHead, () => renameCommit(commit)),
		menuItem('Revert commit', true, () => revertCommitAction(commit)),
		menuItem('Go back here (keep changes)', true, () => resetAction(commit, 'soft')),
		menuItem('Go back here (discard changes)', true, () => resetAction(commit, 'hard')),
		menuItem('Copy hash', true, () => navigator.clipboard.writeText(commit.hash))
	);

	commitMenu.hidden = false;

	const rect = commitMenu.getBoundingClientRect();
	commitMenu.style.left = Math.min(x, window.innerWidth - rect.width - 8) + 'px';
	commitMenu.style.top = Math.min(y, window.innerHeight - rect.height - 8) + 'px';
}

function renderHistory() {
	const query = historySearch.value.trim().toLowerCase();
	const visible = query
		? historyCommits.filter(
				(commit) =>
					commit.hash.toLowerCase().includes(query) || commit.subject.toLowerCase().includes(query)
			)
		: historyCommits;

	const headHash = historyCommits.length > 0 ? historyCommits[0].hash : '';

	historyList.replaceChildren(
		...visible.map((commit) => {
			const row = document.createElement('div');
			row.className = 'commit-row';

			const hash = document.createElement('span');
			hash.className = 'commit-hash';
			hash.textContent = commit.hash;

			const subject = document.createElement('span');
			subject.className = 'commit-subject';
			subject.textContent = commit.subject;

			const when = document.createElement('span');
			when.className = 'commit-when';
			when.textContent = commit.when;

			row.append(hash, subject, when);

			row.addEventListener('contextmenu', (event) => {
				event.preventDefault();
				event.stopPropagation();
				openCommitMenu(commit, commit.hash === headHash, event.clientX, event.clientY);
			});

			return row;
		})
	);
}

historySearch.addEventListener('input', renderHistory);

historyBtn.addEventListener('click', () => {
	historyOverlay.hidden = false;
	historySearch.value = '';
	historySearch.focus();
	send({ type: 'git-log' });
});

historyClose.addEventListener('click', closeHistory);

historyOverlay.addEventListener('click', (event) => {
	if (event.target === historyOverlay) {
		closeHistory();
	}
});

document.addEventListener('click', () => {
	commitMenu.hidden = true;
});

document.addEventListener('keydown', (event) => {
	if (event.key === 'Escape' && !historyOverlay.hidden) {
		closeHistory();
	}
});

/* ---------- app window lockdown ---------- */

document.addEventListener('contextmenu', (event) => event.preventDefault());
document.addEventListener('dragstart', (event) => event.preventDefault());

// No user-facing reload. F5 stays available while building the cockpit.
document.addEventListener('keydown', (event) => {
	const key = event.key.toLowerCase();
	if ((event.ctrlKey || event.metaKey) && key === 'r') {
		event.preventDefault();
	}
});

/* ---------- output ---------- */

const outBody = document.getElementById('out-body');
const outFilters = document.getElementById('out-filters');
const MAX_ENTRIES = 2000;
const MAX_ROWS = 500;

let entries = [];
let sources = ['git', 'cmd'];
let selectedSource = 'all';
let lastRowSource = '';

function matchesSelection(entry) {
	if (selectedSource === 'all') {
		return !entry.detail;
	}
	return entry.source === selectedSource;
}

function addEntry(entry) {
	entries.push(entry);
	if (entries.length > MAX_ENTRIES) {
		entries.splice(0, entries.length - MAX_ENTRIES);
	}

	if (matchesSelection(entry)) {
		appendRow(entry);
	}
}

function appendRow(entry, scroll = true) {
	const continues = entry.source === lastRowSource && (entry.raw || entry.detail);
	lastRowSource = entry.source;

	const row = document.createElement('div');
	row.className =
		'out-line' +
		(continues ? ' is-cont' : ' is-start') +
		(entry.detail && !entry.raw ? ' is-detail' : '');

	const source = document.createElement('span');
	source.className = 'src src-' + (entry.source || 'cmd');
	source.textContent = entry.source || 'cmd';

	const text = document.createElement('span');
	text.className =
		'msg' + (entry.tone === 'error' ? ' is-error' : '') + (entry.tone === 'stderr' ? ' is-stderr' : '');

	if (entry.text.includes('\u001b[')) {
		text.append(ansiFragment(entry.text));
	} else {
		text.textContent = entry.text;
	}

	row.append(source, text);
	outBody.append(row);

	while (outBody.children.length > MAX_ROWS) {
		outBody.firstElementChild.remove();
	}

	if (scroll) {
		outBody.scrollTop = outBody.scrollHeight;
	}
}

function renderOutput() {
	outBody.replaceChildren();
	lastRowSource = '';

	for (const entry of entries.filter(matchesSelection).slice(-MAX_ROWS)) {
		appendRow(entry, false);
	}

	outBody.scrollTop = outBody.scrollHeight;
}

function renderFilters() {
	const core = ['all', 'git', 'cmd'];
	const serverChips = sources.filter((name) => !core.includes(name));

	const makeChip = (name) => {
		const chip = document.createElement('button');
		chip.type = 'button';
		chip.className = 'chip' + (selectedSource === name ? ' is-on' : '');
		chip.textContent = name === 'all' ? 'All' : name;
		chip.addEventListener('click', () => {
			selectedSource = name;
			renderFilters();
			renderOutput();
		});
		return chip;
	};

	const nodes = core.map(makeChip);

	if (serverChips.length > 0) {
		const separator = document.createElement('span');
		separator.className = 'filter-sep';
		nodes.push(separator, ...serverChips.map(makeChip));
	}

	outFilters.replaceChildren(...nodes);
}

function resetOutput() {
	entries = [];
	selectedSource = 'all';
	lastRowSource = '';
	sources = ['git', 'cmd', ...serverEntries.map((entry) => entry.name).reverse()];
	outBody.replaceChildren();
	renderFilters();
}

renderFilters();

document.getElementById('clear-output').addEventListener('click', () => {
	resetOutput();
});

document.getElementById('reset-output').addEventListener('click', async () => {
	const ok = await confirmAction('Reset the terminal? This clears the log and the prompt.', 'Reset');
	if (!ok) {
		return;
	}

	resetOutput();

	if (!running) {
		cmdEcho.textContent = '\u203a';
		setRunStatus('', '');
		cmdField.value = '';
		updateFakeCaret();
		cmdField.focus();
	}
});

renderPushToggle();

updateFakeCaret();
