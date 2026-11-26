export interface CockpitHtmlOptions {
	styleHref: string;
	iconHref: string;
	nonce: string;
	script: string;
}

export function getCockpitHtml(options: CockpitHtmlOptions): string {
	return `<!DOCTYPE html>
<html lang="en" style="--ui-scale: 1.6">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; script-src 'nonce-${options.nonce}';" />
<link href="${options.styleHref}" rel="stylesheet" />
<link rel="icon" href="${options.iconHref}" />
<title>Orion</title>
</head>
<body>
<div class="cockpit">

	<section class="zone zone-servers">
		<header class="zone-head">
			<span class="zone-title">Servers</span>
			<button class="ghost-btn" type="button">+ Add</button>
		</header>
		<div class="zone-body">
			<div class="server-row">
				<span class="dot dot-on"></span>
				<span class="server-name">dev</span>
				<span class="server-port">:3000</span>
				<span class="row-actions">
					<button class="icon-btn" type="button">&#9654;</button>
					<button class="icon-btn" type="button">&#8635;</button>
					<button class="icon-btn" type="button">&#9632;</button>
				</span>
			</div>
			<div class="server-row">
				<span class="dot"></span>
				<span class="server-name">api</span>
				<span class="server-port">:3001</span>
				<span class="row-actions">
					<button class="icon-btn" type="button">&#9654;</button>
					<button class="icon-btn is-muted" type="button">&#8635;</button>
					<button class="icon-btn is-muted" type="button">&#9632;</button>
				</span>
			</div>
			<div class="server-row">
				<span class="dot dot-err"></span>
				<span class="server-name">worker</span>
				<span class="server-port">&mdash;</span>
				<span class="row-actions">
					<button class="icon-btn" type="button">&#9654;</button>
					<button class="icon-btn" type="button">&#8635;</button>
					<button class="icon-btn is-muted" type="button">&#9632;</button>
				</span>
			</div>
		</div>
	</section>

	<section class="zone zone-git">
		<header class="zone-head">
			<span class="zone-title">Git</span>
			<span class="branch">main</span>
			<span class="head-spacer"></span>
			<span class="track">&#8593;2 &#8595;0</span>
		</header>

		<div class="git-lists">
			<div class="glist">
				<div class="glist-head">
					<span>Unstaged</span>
					<span class="count">4</span>
					<span class="head-spacer"></span>
					<button class="ghost-btn" type="button">Stage all</button>
				</div>
				<div class="glist-body">
					<div class="gfile">
						<span class="st st-m">M</span>
						<span class="gpath"><span class="gdir">src/</span><span class="gname">app.tsx</span></span>
						<button class="gact" type="button">+</button>
					</div>
					<div class="gfile">
						<span class="st st-u">?</span>
						<span class="gpath"><span class="gname">README.md</span></span>
						<button class="gact" type="button">+</button>
					</div>
					<div class="gfile">
						<span class="st st-d">D</span>
						<span class="gpath"><span class="gdir">old/</span><span class="gname">util.ts</span></span>
						<button class="gact" type="button">+</button>
					</div>
					<div class="gfile">
						<span class="st st-m">M</span>
						<span class="gpath"><span class="gdir">src/api/</span><span class="gname">route.ts</span></span>
						<button class="gact" type="button">+</button>
					</div>
				</div>
			</div>

			<div class="glist">
				<div class="glist-head">
					<span>Staged</span>
					<span class="count">2</span>
					<span class="head-spacer"></span>
					<button class="ghost-btn" type="button">Unstage all</button>
				</div>
				<div class="glist-body">
					<div class="gfile">
						<span class="st st-m">M</span>
						<span class="gpath"><span class="gdir">src/lib/</span><span class="gname">git.ts</span></span>
						<button class="gact" type="button">&minus;</button>
					</div>
					<div class="gfile">
						<span class="st st-a">A</span>
						<span class="gpath"><span class="gdir">media/</span><span class="gname">cockpit.css</span></span>
						<button class="gact" type="button">&minus;</button>
					</div>
				</div>
			</div>
		</div>

		<div class="commit-bar">
			<input class="commit-msg" type="text" placeholder="Commit message" spellcheck="false" />
			<button class="primary-btn" type="button">Commit</button>
			<button class="pill-btn" type="button">Push <span class="badge">&#8593;2</span></button>
		</div>
	</section>

	<section class="zone zone-notes">
		<header class="zone-head">
			<span class="zone-title">Notes</span>
			<span class="head-spacer"></span>
			<button class="ghost-btn" type="button">+ New</button>
		</header>
		<div class="notes-body">
			<div class="note-list">
				<div class="note-item is-active">notes.md</div>
				<div class="note-item">bugs.md</div>
				<div class="note-item">ideas.md</div>
			</div>
			<div class="note-editor">
				<div class="note-name">notes.md</div>
				<div class="note-text">
					<p># Session</p>
					<p>- fixed the push flow</p>
					<p>- stage / unstage feels good</p>
					<p>- next: real git status</p>
				</div>
			</div>
		</div>
	</section>

	<section class="zone zone-output">
		<header class="zone-head">
			<span class="zone-title">Output</span>
			<div class="filters">
				<button class="chip is-on" type="button">All</button>
				<button class="chip" type="button">dev</button>
				<button class="chip" type="button">git</button>
				<button class="chip" type="button">cmd</button>
			</div>
			<span class="head-spacer"></span>
			<button class="ghost-btn" type="button">Clear</button>
		</header>
		<div class="zone-body out-body">
			<div class="out-line"><span class="src src-dev">dev</span><span class="msg">&#9650; Next.js 15.0.3</span></div>
			<div class="out-line"><span class="src src-dev">dev</span><span class="msg">- Local: <span class="url">http://localhost:3000</span></span></div>
			<div class="out-line"><span class="src src-git">git</span><span class="msg">on main, up to date with origin/main</span></div>
			<div class="out-line"><span class="src src-cmd">cmd</span><span class="msg">added 142 packages in 4.2s</span></div>
		</div>
	</section>

	<div class="zone zone-cmd">
		<div class="cmd-last">
			<span class="cmd-echo">&rsaquo; npm install</span>
			<span class="cmd-status is-ok">&#10003; 4.2s</span>
		</div>
		<div class="cmd-input">
			<span class="prompt">&rsaquo;</span>
			<input type="text" placeholder="run a command&hellip;" spellcheck="false" autocomplete="off" />
		</div>
	</div>

</div>
<script nonce="${options.nonce}">
${options.script}
</script>
</body>
</html>`;
}
