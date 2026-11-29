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

function handleMessage(message) {
	if (message.type === 'git') {
		renderGit(message.state);
	}
}

const el = {
	branch: document.getElementById('branch'),
	track: document.getElementById('track'),
	unstaged: document.getElementById('unstaged'),
	staged: document.getElementById('staged'),
	unstagedCount: document.getElementById('unstaged-count'),
	stagedCount: document.getElementById('staged-count'),
};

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
	el.track.textContent = state.branch ? '\u2191' + state.ahead + ' \u2193' + state.behind : '';
	el.unstagedCount.textContent = String(state.unstaged.length);
	el.stagedCount.textContent = String(state.staged.length);

	renderList(el.unstaged, state.unstaged, '+', 'stage');
	renderList(el.staged, state.staged, '\u2212', 'unstage');
}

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
