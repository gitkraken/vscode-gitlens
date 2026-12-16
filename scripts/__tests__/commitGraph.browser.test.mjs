import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as process from 'node:process';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { compileString } from 'sass-embedded';
import { toGraphRem } from '../../packages/plus/commit-graph-ui/scripts/cssUnits.mjs';

/** @type {import('playwright').Browser} */
let browser;
/** @type {import('playwright').Page} */
let page;
/** @type {string} */
let bundle;
/** @type {string} */
let graphStyles;
/** @type {string[]} */
let errors;

before(async () => {
	const result = await build({
		stdin: {
			contents: `
import { RowAdornmentInvalidateEvent } from '@gitkraken/commit-graph/engine/adornments.js';
import { colorForColumn } from '@gitkraken/commit-graph/lanes/colors.js';
import { html } from 'lit';
import { KeymapDispatcher } from '@gitlens/utils/keys/keymapDispatcher.js';
import { laneCollapseExtension } from './packages/plus/commit-graph-ui/src/extensions/laneCollapse.ts';
import { refsExtension } from './packages/plus/commit-graph-ui/src/extensions/refs.ts';
import { setGraphLanePalette } from './packages/plus/commit-graph-ui/src/localization.ts';
import { minimalCommitGraphProfile } from './packages/plus/commit-graph-ui/src/profile.ts';
import { registerCommitGraphElements } from './packages/plus/commit-graph-ui/src/register.ts';
import { registerOverviewBarElement } from './packages/plus/commit-graph-ui/src/overviewBar.ts';
Object.assign(globalThis, { html, RowAdornmentInvalidateEvent, colorForColumn, setGraphLanePalette, registerCommitGraphElements, registerOverviewBarElement, minimalCommitGraphProfile });
const row = (sha, parents) => ({ sha, parents, author: 'A', email: 'a@x', date: 0, message: sha, kind: 'commit' });
globalThis.mountGraphs = async count => {
 registerCommitGraphElements();
 const dispatcher = new KeymapDispatcher({ isMac: false });
 dispatcher.attach();
 const keymap = { attach: () => dispatcher.createRegistrar() };
 globalThis.escapes = [];
 window.addEventListener('keydown', e => { if (e.key === 'Escape') escapes.push(e.defaultPrevented); });
 globalThis.graphs = [];
 for (let i = 0; i < count; i++) {
  const graph = document.createElement('gl-commit-graph');
  graph.style.height = '200px';
  graph.profile = minimalCommitGraphProfile;
  graph.rows = [row('a' + i, ['b' + i]), row('b' + i, [])];
  graph.keymap = keymap;
  graph.cleared = 0;
  graph.addEventListener('gl-graph-changeselection', e => { if (e.detail.sha == null) graph.cleared++; });
  document.body.append(graph);
  graphs.push(graph);
 }
 for (const graph of graphs) await graph.updateComplete;
};
globalThis.row = row;
globalThis.chain = (prefix, count, parent) =>
 Array.from({ length: count }, (_, i) => row(prefix + i, i < count - 1 ? [prefix + (i + 1)] : parent != null ? [parent] : []));
globalThis.settle = async graph => {
 for (let i = 0; i < 4; i++) {
  await graph.updateComplete;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
 }
};
globalThis.mountGraph = async (rows, options = {}) => {
 registerCommitGraphElements();
 const graph = document.createElement('gl-commit-graph');
 graph.style.height = '200px';
 graph.profile =
  options.lanes || options.refs || options.rowAdornments
   ? Object.freeze({
     ...minimalCommitGraphProfile,
     ...(options.lanes ? { laneCollapse: laneCollapseExtension } : {}),
     ...(options.refs ? { refs: refsExtension } : {}),
     ...(options.rowAdornments ? { rowAdornments: options.rowAdornments } : {}),
    })
   : minimalCommitGraphProfile;
 if (options.config != null) graph.config = options.config;
 if (options.columns != null) graph.columns = options.columns;
 if (options.refsMetadata != null) graph.refsMetadata = options.refsMetadata;
 graph.hasMore = options.hasMore ?? false;
 graph.rows = rows;
 graph.seen = { selections: [], moreRows: 0, laneToggles: 0 };
 graph.addEventListener('gl-graph-changeselection', e => graph.seen.selections.push(e.detail.sha));
 graph.addEventListener('gl-graph-morerows', () => graph.seen.moreRows++);
 graph.addEventListener('gl-graph-lanetoggle', () => graph.seen.laneToggles++);
 document.body.append(graph);
 await settle(graph);
 return graph;
};
globalThis.pause = ms => new Promise(resolve => setTimeout(resolve, ms));
globalThis.scrollMoves = scroller => {
 const from = scroller.scrollTop;
 let frames = 0;
 return new Promise((resolve, reject) => {
  const poll = () => {
   if (scroller.scrollTop !== from) {
    resolve();
   } else if (++frames > 120) {
    reject(new Error('The scroller never moved'));
   } else {
    requestAnimationFrame(poll);
   }
  };
  requestAnimationFrame(poll);
 });
};
globalThis.rowInView = (graph, sha) => {
 const scroller = graph.querySelector('lit-virtualizer').getBoundingClientRect();
 const target = graph.querySelector('.gl-graph__row[data-sha="' + sha + '"]')?.getBoundingClientRect();
 return target != null && target.top >= scroller.top && target.bottom <= scroller.bottom;
};
globalThis.landing = graph => {
 const tree = graph.querySelector('.gl-graph__tree');
 const active = tree?.getAttribute('aria-activedescendant');
 return {
  selected: [...graph.querySelectorAll('.gl-graph__row[aria-selected="true"]')].map(r => r.dataset.sha),
  focused: document.activeElement === tree,
  activeRow: active != null ? document.getElementById(active)?.dataset.sha : undefined,
 };
};
globalThis.select = async (index, sha) => {
 const graph = graphs[index];
 graph.selectedRows = sha != null ? { [sha]: true } : {};
 await graph.updateComplete;
 graph.querySelector('.gl-graph__tree').focus();
};
`,
			resolveDir: process.cwd(),
		},
		bundle: true,
		write: false,
		platform: 'browser',
		format: 'iife',
		target: 'es2022',
		tsconfig: 'packages/plus/commit-graph-ui/tsconfig.json',
	});
	bundle = result.outputFiles[0].text;
	const [tokens, surface] = await Promise.all([
		readFile('packages/plus/commit-graph-ui/src/tokens.css', 'utf8'),
		readFile('packages/plus/commit-graph-ui/src/graph.scss', 'utf8'),
	]);
	graphStyles = toGraphRem(compileString(`${tokens}\n${surface}`).css);
	browser = await chromium.launch({ headless: true });
});

after(async () => {
	await browser?.close();
});

beforeEach(async () => {
	page = await browser.newPage();
	errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.setContent(`<!doctype html><html><head><style>${graphStyles}</style></head><body></body></html>`);
});

afterEach(async () => {
	await page?.close();
});

async function load() {
	await page.addScriptTag({ content: bundle });
}

test('Escape on the rows clears a selection and is consumed, and with none it reaches the page', async () => {
	await load();
	await page.evaluate(() => mountGraphs(1));

	await page.evaluate(() => select(0, undefined));
	await page.keyboard.press('Escape');
	assert.deepEqual(await page.evaluate(() => ({ escapes, cleared: graphs[0].cleared })), {
		escapes: [false],
		cleared: 0,
	});

	await page.evaluate(() => select(0, 'a0'));
	await page.keyboard.press('Escape');
	assert.deepEqual(await page.evaluate(() => ({ escapes, cleared: graphs[0].cleared })), {
		escapes: [false],
		cleared: 1,
	});
	assert.deepEqual(errors, []);
});

test('a mount writes its scrollbar width once, and its rows do not inherit the measured header and viewport heights', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const writes = [];
		const setProperty = CSSStyleDeclaration.prototype.setProperty;
		CSSStyleDeclaration.prototype.setProperty = function (name, value, priority) {
			if (name === '--gl-graph-scrollbar-width') {
				writes.push(value);
			}

			return setProperty.call(this, name, value, priority);
		};
		try {
			const graph = await mountGraph(chain('c', 40));
			const scroller = graph.querySelector('lit-virtualizer');
			const row = graph.querySelector('.gl-graph__row');
			const header = graph.querySelector('.gl-graph__header');
			const names = ['--gl-graph-header-height', '--gl-graph-viewport-height'];
			return {
				writes,
				measured: `${scroller.offsetWidth - scroller.clientWidth}px`,
				published: [
					getComputedStyle(graph).getPropertyValue(names[0]) !== '',
					getComputedStyle(header).getPropertyValue(names[1]) !== '',
				],
				onRow: names.map(name => getComputedStyle(row).getPropertyValue(name)),
			};
		} finally {
			CSSStyleDeclaration.prototype.setProperty = setProperty;
		}
	});
	assert.deepEqual(actual, {
		writes: [actual.measured],
		measured: actual.measured,
		published: [true, true],
		onRow: ['', ''],
	});
	assert.deepEqual(errors, []);
});

test('a sideways scroll reaches only the elements that slide with it, in column and grouped placement', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const rows = [];
		for (let i = 0; i < 4; i++) {
			for (let lane = 0; lane < 16; lane++) {
				rows.push(row(`c${lane}_${i}`, i < 3 ? [`c${lane}_${i + 1}`] : []));
			}
		}
		const read = (graph, selector, name, pseudo) => [
			...new Set(
				[...graph.querySelectorAll(selector)].map(el => getComputedStyle(el, pseudo).getPropertyValue(name)),
			),
		];
		const sample = graph => ({
			host: getComputedStyle(graph).getPropertyValue('--graph-gutter-scroll'),
			rows: read(graph, '.gl-graph__row', '--graph-gutter-scroll'),
			otherCells: read(graph, '.gl-graph__row > .gl-graph__zone:not(.is-flush)', '--graph-gutter-scroll'),
			surfaces: read(graph, '.gl-graph__gutter-surface', '--graph-gutter-scroll'),
			nodes: read(graph, '.gl-graph__gutter-node', '--graph-gutter-scroll'),
			bands: read(graph, '.gl-graph__row', '--graph-gutter-scroll', '::before'),
		});

		const grouped = await mountGraph(rows);
		const groupedSample = sample(grouped);
		grouped.remove();

		const column = await mountGraph(rows, { columns: { graph: { grouped: false, width: 120 } } });
		column
			.querySelector('.gl-graph__zone--graph')
			.dispatchEvent(new WheelEvent('wheel', { deltaX: 48, bubbles: true, cancelable: true, clientX: 60 }));
		await settle(column);
		return {
			grouped: groupedSample,
			column: {
				...sample(column),
				fades: read(column, '.gl-graph__gutter-fade', '--gutter-fade-left-on'),
				hostThumbLeft: getComputedStyle(column).getPropertyValue('--graph-hscroll-left'),
				thumbLeft: read(column, '.gl-graph__hscroll-thumb', '--graph-hscroll-left'),
			},
		};
	});
	const [thumbLeft] = actual.column.thumbLeft;
	assert.ok(thumbLeft !== '' && thumbLeft !== '0px', `thumb left is ${thumbLeft}`);
	assert.deepEqual(actual, {
		grouped: { host: '', rows: [''], otherCells: [''], surfaces: [''], nodes: [''], bands: [''] },
		column: {
			host: '',
			rows: [''],
			otherCells: [''],
			surfaces: ['48px'],
			nodes: ['48px'],
			bands: ['48px'],
			fades: ['1'],
			hostThumbLeft: '',
			thumbLeft: [thumbLeft],
		},
	});
	assert.deepEqual(errors, []);
});

test('a row marker reaches its dot, and its hover zone stays short of it, after a sideways scroll', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const rows = [];
		for (let i = 0; i < 4; i++) {
			for (let lane = 0; lane < 16; lane++) {
				const commit = row(`c${lane}_${i}`, i < 3 ? [`c${lane}_${i + 1}`] : []);
				if (i === 0 && lane === 6) commit.heads = [{ id: 'h6', name: 'main', isCurrentHead: true }];
				rows.push(commit);
			}
		}
		const graph = await mountGraph(rows, { refs: true, columns: { graph: { grouped: false, width: 160 } } });
		const measure = () => {
			const marked = graph.querySelector('.gl-graph__row-marker-connector').closest('.gl-graph__row');
			const connector = marked.querySelector('.gl-graph__row-marker-connector').getBoundingClientRect();
			const hit = marked.querySelector('.gl-graph__row-marker-hit').getBoundingClientRect();
			const node = marked.querySelector('.gl-graph__gutter-node').getBoundingClientRect();
			const dot = node.left + node.width / 2;
			return { dot: dot, reachesDot: Math.abs(connector.right - dot) < 1, hitShortOfDot: dot - hit.right >= 10 };
		};
		const scroll = async deltaX => {
			graph
				.querySelector('.gl-graph__zone--graph')
				.dispatchEvent(
					new WheelEvent('wheel', { deltaX: deltaX, bubbles: true, cancelable: true, clientX: 60 }),
				);
			await settle(graph);
			return measure();
		};
		const resting = measure();
		const moved = await scroll(60);
		const pinned = await scroll(400);
		return {
			dotMoved: moved.dot < resting.dot && pinned.dot < moved.dot,
			marker: [resting, moved, pinned].map(({ reachesDot, hitShortOfDot }) => ({ reachesDot, hitShortOfDot })),
		};
	});
	const reaches = { reachesDot: true, hitShortOfDot: true };
	assert.deepEqual(actual, { dotMoved: true, marker: [reaches, reaches, reaches] });
	assert.deepEqual(errors, []);
});

test('the graph dims its selection from window focus unless the host sets windowFocused', async () => {
	await load();
	const dimmed = () =>
		page.evaluate(async () => {
			await settle(graph);
			return graph.querySelector('.gl-graph__viewport').classList.contains('gl-graph--window-unfocused');
		});
	await page.evaluate(async () => {
		globalThis.graph = await mountGraph([row('a', ['b']), row('b', [])]);
		window.dispatchEvent(new Event('focus'));
	});
	assert.equal(await dimmed(), false);

	await page.evaluate(() => window.dispatchEvent(new Event('blur')));
	assert.equal(await dimmed(), true);

	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	assert.equal(await dimmed(), false);

	await page.evaluate(() => {
		graph.windowFocused = true;
		window.dispatchEvent(new Event('blur'));
	});
	assert.equal(await dimmed(), false);
	assert.deepEqual(errors, []);
});

test('a selected row shows the inactive selection unless focus is in the rows, and is marked when the row above is selected', async () => {
	await load();
	const state = () =>
		page.evaluate(async () => {
			await settle(graph);
			const selected = graph.querySelector('.gl-graph__row.is-selected');
			const style = getComputedStyle(selected);
			return {
				inactive:
					style.getPropertyValue('--row-selection-bg') ===
					style.getPropertyValue('--gl-graph-selection-inactive'),
				continued: [...graph.querySelectorAll('.gl-graph__row.is-selected-continued')].map(r => r.dataset.sha),
			};
		});
	await page.evaluate(async () => {
		globalThis.graph = await mountGraph(chain('c', 5));
		graph.windowFocused = true;
		graph.selectedRows = { c1: true, c2: true, c4: true };
	});
	assert.deepEqual(await state(), { inactive: true, continued: ['c2'] });

	await page.evaluate(() => graph.querySelector('.gl-graph__tree').focus());
	assert.deepEqual(await state(), { inactive: false, continued: ['c2'] });

	assert.equal(
		await page.evaluate(() => {
			const outside = [...graph.querySelectorAll('.gl-graph__viewport :is(button, [tabindex])')].find(
				el => el.closest('.gl-graph__tree') == null,
			);
			outside?.focus();
			return outside != null && document.activeElement === outside;
		}),
		true,
	);
	assert.deepEqual(await state(), { inactive: true, continued: ['c2'] });

	await page.evaluate(() => (graph.selectedRows = { c2: true, c3: true, c4: true }));
	assert.deepEqual(await state(), { inactive: true, continued: ['c3', 'c4'] });

	await page.evaluate(() => (graph.selectedRows = { c2: true, c4: true }));
	assert.deepEqual(await state(), { inactive: true, continued: [] });
	assert.deepEqual(errors, []);
});

test('graphs sharing one host keymap keep their own keys, and removing one leaves the other working', async () => {
	await load();
	await page.evaluate(() => mountGraphs(2));

	const escapeIn = async index => {
		await page.evaluate(i => select(i, 'a' + i), index);
		await page.keyboard.press('Escape');
		return page.evaluate(() => graphs.map(g => g.cleared));
	};
	assert.deepEqual(await escapeIn(0), [1, 0]);
	assert.deepEqual(await escapeIn(1), [1, 1]);

	await page.evaluate(() => graphs[0].remove());
	assert.deepEqual(await escapeIn(1), [1, 2]);
	assert.deepEqual(errors, []);
});

test('a lane palette in any CSS colour syntax reaches the engine as hex, and an invalid entry changes nothing', async () => {
	await load();
	const actual = await page.evaluate(() => {
		setGraphLanePalette(['rgb(255 0 0)', 'rebeccapurple', 'hsl(120 100% 50% / 0.5)']);
		const set = [0, 1, 2].map(colorForColumn);
		setGraphLanePalette(['#0000ff', 'not-a-colour']);
		const kept = [0, 1, 2].map(colorForColumn);
		return { set, kept };
	});
	assert.deepEqual(actual.set, ['#ff0000', '#663399', '#00ff00']);
	assert.deepEqual(actual.kept, ['#ff0000', '#663399', '#00ff00']);
	assert.deepEqual(errors, []);
});

test('loading and registering on a page that already defines the shared element names does not throw', async () => {
	await page.evaluate(() => {
		for (const name of [
			'code-icon',
			'commit-stats',
			'gl-wip-stats',
			'gl-tracking-pill',
			'gl-popover',
			'gl-tooltip',
			'gl-commit-graph',
			'gl-graph-overview-bar',
		]) {
			customElements.define(name, class extends HTMLElement {});
		}
	});
	await load();
	const graphIsOurs = await page.evaluate(() => {
		const before = customElements.get('gl-commit-graph');
		registerCommitGraphElements();
		registerCommitGraphElements();
		registerOverviewBarElement();
		registerOverviewBarElement();
		return customElements.get('gl-commit-graph') !== before;
	});
	assert.equal(graphIsOurs, false);
	assert.deepEqual(errors, []);
});

async function jumpPastLoadedEnd() {
	await page.evaluate(async () => {
		globalThis.loaded = chain('c', 5, 'p');
		globalThis.graph = await mountGraph(loaded);
		graph.selectedRows = { c4: true };
		await settle(graph);
		graph.querySelector('.gl-graph__tree').focus();
	});
	await page.keyboard.press('Control+ArrowDown');
}

test('an unclaimed jump to a row that is not loaded yet selects and focuses it once it is appended', async () => {
	await load();
	await jumpPastLoadedEnd();
	const actual = await page.evaluate(async () => {
		graph.rows = [...loaded, row('p', [])];
		await settle(graph);
		return { ...landing(graph), selections: graph.seen.selections };
	});
	assert.deepEqual(actual, { selected: ['p'], focused: true, activeRow: 'p', selections: ['p'] });
	assert.deepEqual(errors, []);
});

test('a keyboard selection before the jumped-to row arrives drops its landing', async () => {
	await load();
	await jumpPastLoadedEnd();
	await page.keyboard.press('ArrowUp');
	const actual = await page.evaluate(async () => {
		graph.rows = [...loaded, row('p', [])];
		await settle(graph);
		return { ...landing(graph), selections: graph.seen.selections };
	});
	assert.deepEqual(actual, { selected: ['c3'], focused: true, activeRow: 'c3', selections: ['c3'] });
	assert.deepEqual(errors, []);
});

test('a selecting reveal of a row that arrives in a collapsed lane expands that lane once and lands on the row', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const rows = [row('m', ['a1', 's1']), row('s1', ['s2']), row('a1', ['a2']), row('s2', ['a2']), row('a2', [])];
		const graph = await mountGraph(rows.slice(4), { lanes: true, config: { lanesFoldingDefault: 'all' } });
		graph.scrollToSha('s2', { select: true });
		graph.rows = rows;
		await graph.updateComplete;
		const folded = graph.querySelector('.gl-graph__row[data-sha="s2"]') == null;
		await settle(graph);
		return { folded: folded, selected: landing(graph).selected, laneToggles: graph.seen.laneToggles };
	});
	assert.deepEqual(actual, { folded: true, selected: ['s2'], laneToggles: 1 });
	assert.deepEqual(errors, []);
});

test('a restored scroll state keeps its row at the same offset after rows are prepended', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const rows = chain('r', 100);
		const first = await mountGraph(rows);
		first.querySelector('lit-virtualizer').scrollTop = 1003;
		await settle(first);
		first.remove();
		const saved = first.getScrollState();

		const second = await mountGraph([...chain('n', 10, 'r0'), ...rows]);
		second.restoreScrollState(saved);
		await settle(second);
		return { saved: saved, restored: second.getScrollState() };
	});
	assert.equal(actual.restored.sha, actual.saved.sha);
	assert.equal(actual.restored.offset, actual.saved.offset);
	assert.ok(actual.restored.scrollTop > actual.saved.scrollTop);
	assert.deepEqual(errors, []);
});

test('rows prepended above a scrolled graph hold it in place without starting a scroll, and the HEAD pill keeps pointing at HEAD', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const rows = chain('r', 300);
		const graph = await mountGraph(rows);
		graph.currentBranch = { sha: 'r250', name: 'main', detached: false };
		const scroller = graph.querySelector('lit-virtualizer');
		const rowHeight = graph.querySelector('.gl-graph__row').getBoundingClientRect().height;
		const state = () => ({
			top: graph.getScrollState().sha,
			head: graph.querySelector('.gl-graph__waypoint--head code-icon')?.getAttribute('icon'),
		});
		scroller.scrollTop = 100 * rowHeight;
		await settle(graph);
		await pause(200);
		const scrolling = [];
		new MutationObserver(() => scrolling.push(scroller.classList.contains('is-scrolling'))).observe(scroller, {
			attributeFilter: ['class'],
		});
		const before = state();

		graph.rows = [...chain('n', 10, 'r0'), ...rows];
		await settle(graph);
		const held = { ...state(), scrolling: scrolling.includes(true) };

		scroller.scrollTop = 270 * rowHeight;
		await settle(graph);
		return { before, held, past: { ...state(), scrolling: scrolling.includes(true) } };
	});
	assert.deepEqual(actual, {
		before: { top: 'r100', head: 'arrow-down' },
		held: { top: 'r100', head: 'arrow-down', scrolling: false },
		past: { top: 'r260', head: 'arrow-up', scrolling: true },
	});
	assert.deepEqual(errors, []);
});

test('assigning ref filters with the same content as the current ones keeps the current objects, and different content takes effect', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const rows = [
			{ ...row('a', ['a2']), heads: [{ id: 'fa', name: 'feature-a', isCurrentHead: false }] },
			row('a2', []),
			{ ...row('b', ['b2']), heads: [{ id: 'fb', name: 'feature-b', isCurrentHead: false }] },
			row('b2', []),
		];
		const graph = await mountGraph(rows, { refs: true });
		const visible = () => [...graph.querySelectorAll('.gl-graph__row')].map(r => r.dataset.sha);
		const include = () => ({ fa: { id: 'fa', name: 'feature-a', type: 'head', except: ['x', 'y'] } });
		const exclude = () => ({ fb: { id: 'fb', name: 'feature-b', type: 'head' } });

		graph.includeOnlyRefs = include();
		graph.excludeRefs = exclude();
		await settle(graph);
		const firstInclude = graph.includeOnlyRefs;
		const firstExclude = graph.excludeRefs;
		const before = visible();

		graph.includeOnlyRefs = include();
		graph.excludeRefs = exclude();
		await settle(graph);
		const kept = {
			include: graph.includeOnlyRefs === firstInclude,
			exclude: graph.excludeRefs === firstExclude,
			rows: visible(),
		};

		graph.includeOnlyRefs = { fb: { id: 'fb', name: 'feature-b', type: 'head' } };
		graph.excludeRefs = {};
		await settle(graph);
		const changed = {
			include: graph.includeOnlyRefs !== firstInclude,
			exclude: graph.excludeRefs !== firstExclude,
			rows: visible(),
		};

		graph.includeOnlyRefs = { 'gk.empty-set-marker': null };
		const firstMarker = graph.includeOnlyRefs;
		graph.includeOnlyRefs = { 'gk.empty-set-marker': 'none' };
		graph.includeOnlyRefs = { 'gk.empty-set-marker': 'none' };
		await settle(graph);
		return { before, kept, changed, markerKept: graph.includeOnlyRefs === firstMarker };
	});
	assert.deepEqual(actual, {
		before: ['a', 'a2'],
		kept: { include: true, exclude: true, rows: ['a', 'a2'] },
		changed: { include: true, exclude: true, rows: ['b', 'b2'] },
		markerKept: true,
	});
	assert.deepEqual(errors, []);
});

test('a scroll merged with a hold from rows landing above does not count the hold as a teleport', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const rows = chain('r', 1000);
		const graph = await mountGraph(rows);
		const scroller = graph.querySelector('lit-virtualizer');
		const rowHeight = graph.querySelector('.gl-graph__row').getBoundingClientRect().height;
		scroller.scrollTop = 500 * rowHeight;
		await settle(graph);
		await pause(400);

		const skeletons = [];
		let all = rows;
		for (let i = 0; i < 2; i++) {
			all = [...chain('n' + i + '_', 200, 'r0'), ...all];
			graph.rows = all;
			await graph.updateComplete;
			scroller.scrollTop += rowHeight;
			await new Promise(resolve => scroller.addEventListener('scroll', resolve, { once: true }));
			skeletons.push(graph.skeletonScroll);
		}
		await settle(graph);
		return skeletons;
	});
	assert.deepEqual(actual, [false, false]);
	assert.deepEqual(errors, []);
});

test('a scroll in the same frame as a lane fold below the top row still counts as a scroll', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const rows = [
			...chain('c', 100, 'm'),
			row('m', ['a1', 's1']),
			row('s1', ['s2']),
			row('a1', ['a2']),
			row('s2', ['a2']),
			row('a2', []),
		];
		const graph = await mountGraph(rows, { lanes: true });
		const scroller = graph.querySelector('lit-virtualizer');
		const rowHeight = graph.querySelector('.gl-graph__row').getBoundingClientRect().height;
		scroller.scrollTop = 90 * rowHeight;
		await settle(graph);
		await pause(200);
		const scrolling = [];
		new MutationObserver(() => scrolling.push(scroller.classList.contains('is-scrolling'))).observe(scroller, {
			attributeFilter: ['class'],
		});

		scroller.scrollTop = 92 * rowHeight;
		graph.querySelector('[data-lane-toggle-tip="s1"]').click();
		await settle(graph);
		return {
			top: graph.getScrollState().sha,
			folded: graph.querySelector('.gl-graph__row[data-sha="s2"]') == null,
			scrolling: scrolling.includes(true),
		};
	});
	assert.deepEqual(actual, { top: 'c92', folded: true, scrolling: true });
	assert.deepEqual(errors, []);
});

test('a reveal still waiting for its row wins over a scroll restore', async () => {
	await load();
	await page.emulateMedia({ reducedMotion: 'reduce' });
	const actual = await page.evaluate(async () => {
		const rows = chain('r', 100, 'x');
		const graph = await mountGraph(rows);
		graph.scrollToSha('x');
		graph.restoreScrollState({ sha: 'r50', offset: 0, scrollTop: 1000 });
		await settle(graph);
		const waiting = graph.getScrollState().scrollTop;

		graph.rows = [...rows, row('x', [])];
		await settle(graph);
		const scroller = graph.querySelector('lit-virtualizer').getBoundingClientRect();
		const target = graph.querySelector('.gl-graph__row[data-sha="x"]')?.getBoundingClientRect();
		return {
			waiting: waiting,
			inView: target != null && target.top >= scroller.top && target.bottom <= scroller.bottom,
		};
	});
	assert.deepEqual(actual, { waiting: 0, inView: true });
	assert.deepEqual(errors, []);
});

test('removing the graph while a reveal or a scroll restore waits for layout raises no unhandled rejection', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const rejections = [];
		window.addEventListener('unhandledrejection', e => rejections.push(String(e.reason)));

		const revealing = await mountGraph(chain('r', 300));
		revealing.scrollToSha('r299');
		revealing.remove();

		const restoring = await mountGraph(chain('r', 300));
		restoring.restoreScrollState({ sha: 'r200', offset: 0, scrollTop: 0 });
		await restoring.updateComplete;
		restoring.remove();

		await new Promise(resolve => setTimeout(resolve, 100));
		return rejections;
	});
	assert.deepEqual(actual, []);
	assert.deepEqual(errors, []);
});

test('a jump interrupted mid-slide by moving the graph into a differently sized container finishes there', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const graph = await mountGraph(chain('r', 300));
		const other = document.createElement('div');
		other.style.width = '400px';
		document.body.append(other);
		const scroller = graph.querySelector('lit-virtualizer');
		graph.scrollToSha('r299');
		await scrollMoves(scroller);
		const sliding = !rowInView(graph, 'r299');
		graph.style.height = '300px';
		other.append(graph);
		await settle(graph);
		await pause(500);
		return { sliding: sliding, inView: rowInView(graph, 'r299') };
	});
	assert.deepEqual(actual, { sliding: true, inView: true });
	assert.deepEqual(errors, []);
});

test('a jump interrupted by removing the graph lands on the same commit after rows change while detached', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const rows = chain('r', 300);
		const moved = await mountGraph(rows);
		moved.scrollToSha('r299');
		moved.remove();
		moved.rows = [...chain('n', 40, 'r0'), ...rows];
		await moved.updateComplete;
		document.body.append(moved);
		await settle(moved);
		await pause(500);

		const dropped = await mountGraph(rows);
		dropped.scrollToSha('r299');
		dropped.remove();
		dropped.rows = [...chain('n', 40, 'r0'), ...rows];
		await dropped.updateComplete;
		dropped.rows = rows.slice(0, 200);
		await dropped.updateComplete;
		document.body.append(dropped);
		await settle(dropped);
		await pause(500);
		return { inView: rowInView(moved, 'r299'), droppedActive: dropped.activeRevealSha };
	});
	assert.deepEqual(actual, { inView: true, droppedActive: undefined });
	assert.deepEqual(errors, []);
});

test('a jump re-issued while the graph is detached waits for its row when the row drops', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const rows = chain('r', 300);
		const graph = await mountGraph(rows);
		graph.scrollToSha('r299');
		graph.remove();
		graph.scrollToSha('r299');
		graph.rows = rows.slice(0, 200);
		await graph.updateComplete;
		document.body.append(graph);
		await settle(graph);
		const waiting = graph.activeRevealSha;
		graph.rows = rows;
		await settle(graph);
		await pause(500);
		return { waiting: waiting, inView: rowInView(graph, 'r299') };
	});
	assert.deepEqual(actual, { waiting: 'r299', inView: true });
	assert.deepEqual(errors, []);
});

test('a reveal or cancel issued while the graph is detached wins over the jump it interrupted', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const superseded = await mountGraph(chain('r', 300));
		superseded.scrollToSha('r299');
		superseded.remove();
		superseded.scrollToSha('r150');
		document.body.append(superseded);
		await settle(superseded);
		await pause(500);

		const cancelled = await mountGraph(chain('r', 300));
		cancelled.scrollToSha('r299');
		cancelled.remove();
		cancelled.cancelPendingReveal();
		document.body.append(cancelled);
		await settle(cancelled);
		await pause(500);
		return {
			newer: rowInView(superseded, 'r150'),
			older: rowInView(superseded, 'r299'),
			cancelledActive: cancelled.activeRevealSha,
			cancelledTop: cancelled.querySelector('lit-virtualizer').scrollTop,
		};
	});
	assert.deepEqual(actual, { newer: true, older: false, cancelledActive: undefined, cancelledTop: 0 });
	assert.deepEqual(errors, []);
});

test('a jump that has landed stops being active, and a scroll restore after it is applied', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const restoreAfterJumpTo = async sha => {
			const graph = await mountGraph(chain('r', 300));
			graph.scrollToSha(sha);
			await settle(graph);
			await pause(500);
			const landed = { active: graph.activeRevealSha, inView: rowInView(graph, sha) };

			graph.restoreScrollState({ sha: 'r50', offset: 0, scrollTop: 0 });
			await settle(graph);
			return { ...landed, restored: graph.getScrollState()?.sha };
		};
		const middle = await restoreAfterJumpTo('r150');
		const last = await restoreAfterJumpTo('r299');
		return { middle: middle, last: last };
	});
	assert.deepEqual(actual, {
		middle: { active: undefined, inView: true, restored: 'r50' },
		last: { active: undefined, inView: true, restored: 'r50' },
	});
	assert.deepEqual(errors, []);
});

test('a jump to a row already in view stops a slide still heading elsewhere', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const graph = await mountGraph(chain('r', 300));
		const scroller = graph.querySelector('lit-virtualizer');
		graph.scrollToSha('r60');
		await scrollMoves(scroller);
		const visible = [...graph.querySelectorAll('.gl-graph__row')]
			.filter(row => rowInView(graph, row.dataset.sha))
			.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0].dataset.sha;
		graph.scrollToSha(visible);
		await settle(graph);
		await pause(500);
		return { inView: rowInView(graph, visible), active: graph.activeRevealSha };
	});
	assert.deepEqual(actual, { inView: true, active: undefined });
	assert.deepEqual(errors, []);
});

test('a scroll restore issued as the graph moves into a differently sized container applies there', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const graph = await mountGraph(chain('r', 300));
		const other = document.createElement('div');
		other.style.width = '400px';
		document.body.append(other);
		other.append(graph);
		graph.restoreScrollState({ sha: 'r120', offset: 0, scrollTop: 0 });
		await settle(graph);
		return graph.getScrollState()?.sha;
	});
	assert.equal(actual, 'r120');
	assert.deepEqual(errors, []);
});

test('rows appended while the focused row is still near the end ask for more once, and none once hasMore is false', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
		const rows = chain('r', 309);
		const graph = await mountGraph(rows.slice(0, 300), { hasMore: true });
		graph.selectedRows = { r299: true };
		await settle(graph);
		graph.focus();
		await pause(400);

		const askedAfter = async (count, hasMore) => {
			graph.hasMore = hasMore;
			graph.seen.moreRows = 0;
			graph.rows = rows.slice(0, count);
			await settle(graph);
			await pause(400);
			return graph.seen.moreRows;
		};
		return { whileMore: await askedAfter(303, true), afterLast: await askedAfter(306, false) };
	});
	assert.deepEqual(actual, { whileMore: 1, afterLast: 0 });
	assert.deepEqual(errors, []);
});

test('a page that lands while a paging ask is debounced does not ask for another', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
		const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
		const rows = chain('p', 311);
		const graph = await mountGraph(rows.slice(0, 2), { hasMore: true });
		await pause(400);

		graph.seen.moreRows = 0;
		graph.style.height = '4px';
		await frame();
		graph.style.height = '200px';
		await frame();
		graph.rows = rows;
		await settle(graph);
		await pause(400);
		return graph.seen.moreRows;
	});
	assert.equal(actual, 1);
	assert.deepEqual(errors, []);
});

test('a debounced paging ask still goes out when the rows are replaced by fewer rows that need more', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
		const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
		const graph = await mountGraph(chain('p', 300), { hasMore: true });
		await pause(400);
		const scroller = graph.querySelector('lit-virtualizer');

		graph.seen.moreRows = 0;
		scroller.scrollTop = scroller.scrollHeight;
		await frame();
		scroller.scrollTop -= 100;
		await frame();
		graph.rows = chain('q', 2);
		await graph.updateComplete;
		await frame();
		await pause(400);
		return graph.seen.moreRows;
	});
	assert.equal(actual, 2);
	assert.deepEqual(errors, []);
});

test('an announcement goes to the polite or alert region unless the host cancels gl-graph-announce and speaks it', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const graph = await mountGraph([row('a', ['b']), row('b', [])]);
		const regions = () => ({
			polite: graph.querySelector('[role="status"]').textContent,
			alert: graph.querySelector('[role="alert"]').textContent,
		});
		graph.announce('Polite one');
		graph.announce('Assertive one', 'assertive');
		const spoken = regions();

		graph.querySelector('[role="status"]').textContent = '';
		graph.querySelector('[role="alert"]').textContent = '';
		const details = [];
		graph.addEventListener('gl-graph-announce', e => {
			details.push(e.detail);
			e.preventDefault();
		});
		graph.announce('Host one');
		graph.announce('Host two', 'assertive');
		return { spoken, details, hosted: regions() };
	});
	assert.deepEqual(actual, {
		spoken: { polite: 'Polite one', alert: 'Assertive one' },
		details: [
			{ message: 'Host one', priority: 'polite' },
			{ message: 'Host two', priority: 'assertive' },
		],
		hosted: { polite: '', alert: '' },
	});
	assert.deepEqual(errors, []);
});

test('the tree is named by the host-set label, and by the default again once it is cleared', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const graph = await mountGraph([row('a', ['b']), row('b', [])]);
		const name = async label => {
			graph.label = label;
			await settle(graph);
			return graph.querySelector('[role="tree"]').getAttribute('aria-label');
		};
		return {
			initial: await name(undefined),
			set: await name('Repo history'),
			empty: await name(''),
			blank: await name('   '),
		};
	});
	assert.deepEqual(actual, {
		initial: 'Commit graph',
		set: 'Repo history',
		empty: 'Commit graph',
		blank: 'Commit graph',
	});
	assert.deepEqual(errors, []);
});

test('rows whose refs carry no ids all show under an empty include set, with no results bar message', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const rows = [
			{ ...row('a', ['b']), heads: [{ name: 'main', isCurrentHead: true }] },
			{ ...row('b', ['c']), remotes: [{ name: 'main', owner: 'origin' }] },
			row('c', []),
		];
		const graph = await mountGraph(rows, { refs: true });
		graph.includeOnlyRefs = {};
		await settle(graph);
		return {
			rows: [...graph.querySelectorAll('.gl-graph__row')].map(r => r.dataset.sha),
			messages: graph.querySelectorAll('.gl-graph__results-bar-message').length,
		};
	});
	assert.deepEqual(actual, { rows: ['a', 'b', 'c'], messages: 0 });
	assert.deepEqual(errors, []);
});

test('the empty graph describes its state on the tree, is busy only while loading, and announces a failure and a filter that matches nothing', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		registerCommitGraphElements();
		const graph = document.createElement('gl-commit-graph');
		graph.style.height = '200px';
		graph.profile = minimalCommitGraphProfile;
		graph.hasMore = false;
		const announced = [];
		graph.addEventListener('gl-graph-announce', e => announced.push(e.detail));
		document.body.append(graph);

		const state = async () => {
			await settle(graph);
			const tree = graph.querySelector('[role="tree"]');
			const describedBy = tree.getAttribute('aria-describedby');
			return {
				busy: tree.getAttribute('aria-busy'),
				description: describedBy != null ? document.getElementById(describedBy)?.textContent.trim() : null,
				alert: graph.querySelector('[role="alert"]').textContent,
			};
		};
		const loading = await state();
		graph.rowsError = true;
		const error = await state();
		graph.rowsError = false;
		graph.rows = [];
		const empty = await state();
		graph.rows = [row('a', ['b']), row('b', [])];
		const populated = await state();
		graph.searchMode = 'filter';
		graph.searchResults = { count: 0, ids: {}, hasMore: false };
		const noMatch = await state();
		return { loading, error, empty, populated, noMatch, announced };
	});
	assert.deepEqual(actual, {
		loading: { busy: 'true', description: 'Loading commits…', alert: '' },
		error: { busy: null, description: 'Unable to load commits', alert: 'Unable to load commits' },
		empty: { busy: null, description: 'No commits', alert: '' },
		populated: { busy: null, description: null, alert: '' },
		noMatch: { busy: null, description: 'No matching commits', alert: '' },
		announced: [
			{ message: 'Unable to load commits', priority: 'assertive' },
			{ message: 'No matching commits', priority: 'polite' },
		],
	});
	assert.deepEqual(errors, []);
});

test('retrying a failed load from the keyboard leaves focus on the tree', async () => {
	await load();
	await page.evaluate(async () => {
		registerCommitGraphElements();
		const graph = document.createElement('gl-commit-graph');
		graph.style.height = '200px';
		graph.profile = minimalCommitGraphProfile;
		graph.hasMore = false;
		graph.rowsError = true;
		graph.addEventListener('gl-graph-retryload', () => {
			graph.rowsError = false;
			graph.loading = true;
		});
		document.body.append(graph);
		await settle(graph);
		graph.querySelector('.gl-graph__status-action').focus();
	});
	await page.keyboard.press('Enter');
	const actual = await page.evaluate(async () => {
		const graph = document.querySelector('gl-commit-graph');
		await settle(graph);
		return {
			focusedTree: document.activeElement === graph.querySelector('[role="tree"]'),
			busy: graph.querySelector('[role="tree"]').getAttribute('aria-busy'),
		};
	});
	assert.deepEqual(actual, { focusedTree: true, busy: 'true' });
	assert.deepEqual(errors, []);
});

async function mountRefGraph(entry) {
	await page.evaluate(async entry => {
		globalThis.graph = await mountGraph(
			[
				{ ...row('a', ['b']), heads: [{ id: 'feature-id', name: 'feature', isCurrentHead: false }] },
				row('b', []),
			],
			{ refs: true, refsMetadata: entry != null ? { 'feature-id': entry } : {} },
		);
		globalThis.pill = () => graph.querySelector('.gl-graph__row[data-sha="a"] .gl-graph__ref-pill');
	}, entry);
}

const taskIcon = {
	viewBox: '0 0 16 16',
	attrs: { fill: 'currentColor', onload: 'globalThis.iconScriptRan = true', style: 'color: red' },
	nodes: [
		{ tag: 'circle', attrs: { cx: 8, cy: 8, r: 6, onclick: 'globalThis.iconScriptRan = true' } },
		{ tag: 'script', attrs: {} },
		{ tag: 'a', attrs: { href: 'javascript:globalThis.iconScriptRan = true' } },
	],
};
const chipEntry = associated => ({
	pullRequest: [{ hostingServiceType: 'github', id: 7, title: 'Fix the thing' }],
	issue: [{ id: 'i3', displayId: '#3', issueTrackerType: 'github', title: 'The thing is broken' }],
	associated: [associated],
});

test('a branch pill draws its pull request, issue and associated item chips in that order, named by label or title', async () => {
	await load();
	await mountRefGraph(chipEntry({ id: 't1', title: 'Write the docs', label: 'Task Write the docs', icon: taskIcon }));
	const read = () =>
		page.evaluate(async () => {
			await settle(graph);
			const types = selector => [...pill().querySelectorAll(selector)].map(el => el.dataset.refMetadataType);
			const chip = pill().querySelector(':scope > .gl-graph__ref-pill-associated');
			const twin = pill().querySelector('.gl-graph__ref-pill-expand > .gl-graph__ref-pill-associated');
			return {
				inFlow: types(':scope > [data-ref-metadata-type]'),
				expanded: types(':scope > .gl-graph__ref-pill-expand > [data-ref-metadata-type]'),
				name: chip.getAttribute('aria-label'),
				icon: chip.querySelector('svg')?.getAttribute('aria-hidden'),
				svg: [...chip.querySelectorAll('svg, svg *')].map(el => [
					el.localName,
					...el
						.getAttributeNames()
						.filter(name => name !== 'class')
						.sort(),
				]),
				scriptRan: globalThis.iconScriptRan === true,
				restingTitle: chip.querySelector('.gl-graph__ref-pill-chip-title'),
				expandedTitle: twin.querySelector('.gl-graph__ref-pill-chip-title')?.textContent,
			};
		});
	const labelled = await read();
	await page.evaluate(
		entry => {
			graph.refsMetadata = { 'feature-id': entry };
		},
		chipEntry({ id: 't1', title: 'Write the docs', icon: taskIcon }),
	);
	const untitled = await read();
	const order = ['pullRequest', 'issue', 'associated'];
	assert.deepEqual(labelled, {
		inFlow: order,
		expanded: order,
		name: 'Task Write the docs',
		icon: 'true',
		svg: [
			['svg', 'aria-hidden', 'fill', 'focusable', 'viewBox'],
			['circle', 'cx', 'cy', 'r'],
		],
		scriptRan: false,
		restingTitle: null,
		expandedTitle: 'Write the docs',
	});
	assert.equal(untitled.name, 'Write the docs');
	assert.deepEqual(errors, []);
});

test('the associated chip fires gl-graph-refdoubleclick with its modifiers on a click, Ctrl+click and Ctrl+Enter, leaving the selection alone', async () => {
	await load();
	await mountRefGraph(chipEntry({ id: 't1', title: 'Write the docs', icon: taskIcon }));
	await page.evaluate(() => {
		globalThis.refClicks = [];
		graph.addEventListener('gl-graph-refdoubleclick', e => refClicks.push(e.detail));
	});
	const center = selector =>
		page.evaluate(async selector => {
			await settle(graph);
			const box = pill().querySelector(selector).getBoundingClientRect();
			return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		}, selector);
	const main = await center(':scope > .gl-graph__ref-pill-main');
	await page.mouse.move(main.x, main.y);
	const twin = await center('.gl-graph__ref-pill-expand > .gl-graph__ref-pill-associated');
	await page.mouse.click(twin.x, twin.y);
	await page.keyboard.down('Control');
	await page.mouse.click(twin.x, twin.y, { delay: 0 });
	await page.keyboard.up('Control');
	await page.mouse.move(0, 0);
	await page.evaluate(async () => {
		await settle(graph);
		pill().querySelector(':scope > .gl-graph__ref-pill-associated').focus();
	});
	await page.keyboard.press('Control+Enter');
	const actual = await page.evaluate(async () => {
		await settle(graph);
		return {
			clicks: refClicks.map(d => ({
				type: d.metadata?.type,
				name: d.name,
				altKey: d.altKey,
				ctrlKey: d.ctrlKey,
				metaKey: d.metaKey,
				shiftKey: d.shiftKey,
			})),
			selections: graph.seen.selections,
		};
	});
	const click = ctrlKey => ({
		type: 'associated',
		name: 'feature',
		altKey: false,
		ctrlKey: ctrlKey,
		metaKey: false,
		shiftKey: false,
	});
	assert.deepEqual(actual, { clicks: [click(false), click(true), click(true)], selections: [] });
	assert.deepEqual(errors, []);
});

test('a chip double-click fires once and keeps the pinned ref, and a chip whose item was just cleared ignores a click, Enter, Ctrl+Enter and double-click', async () => {
	await load();
	await mountRefGraph(chipEntry({ id: 't1', title: 'Write the docs' }));
	await page.evaluate(() => {
		globalThis.refClicks = [];
		globalThis.branchOpens = 0;
		graph.addEventListener('gl-graph-refdoubleclick', e => refClicks.push(e.detail.metadata?.type));
		graph.addEventListener('gl-graph-openbranch', () => branchOpens++);
	});
	const pinOpens = await page.evaluate(async () => {
		await settle(graph);
		pill()
			.querySelector(':scope > .gl-graph__ref-pill-main')
			.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, detail: 0 }));
		await settle(graph);
		const opens = branchOpens;
		branchOpens = 0;
		graph.seen.selections.length = 0;
		return opens;
	});
	const center = selector =>
		page.evaluate(async selector => {
			await settle(graph);
			const box = pill().querySelector(selector).getBoundingClientRect();
			return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		}, selector);
	const main = await center(':scope > .gl-graph__ref-pill-main');
	await page.mouse.move(main.x, main.y);
	const twin = await center('.gl-graph__ref-pill-expand > .gl-graph__ref-pill-associated');
	await page.mouse.dblclick(twin.x, twin.y);
	await page.mouse.move(0, 0);
	const actual = await page.evaluate(async () => {
		await settle(graph);
		const doubleClick = [...refClicks];
		const pinnedAfterDoubleClick = pill().classList.contains('is-pinned');
		refClicks.length = 0;
		const el = pill().querySelector(':scope > .gl-graph__ref-pill-associated');
		el.focus();
		graph.addRefsMetadata({ 'feature-id': { associated: null } });
		for (const ctrlKey of [true, false]) {
			el.dispatchEvent(
				new KeyboardEvent('keydown', {
					key: 'Enter',
					code: 'Enter',
					ctrlKey: ctrlKey,
					bubbles: true,
					composed: true,
				}),
			);
		}
		el.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, detail: 1 }));
		el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true, detail: 2 }));
		await new Promise(resolve => setTimeout(resolve, 300));
		await settle(graph);
		return {
			doubleClick,
			pinnedAfterDoubleClick,
			stale: refClicks,
			branchOpens,
			selections: graph.seen.selections,
		};
	});
	assert.equal(pinOpens, 1);
	assert.deepEqual(actual, {
		doubleClick: ['associated'],
		pinnedAfterDoubleClick: true,
		stale: [],
		branchOpens: 0,
		selections: [],
	});
	assert.deepEqual(errors, []);
});

test('an associated item answered after the pill is drawn adds its chip, and clearing it removes the chip', async () => {
	await load();
	await mountRefGraph(undefined);
	const actual = await page.evaluate(async () => {
		const chip = async () => {
			await settle(graph);
			return pill().querySelector(':scope > .gl-graph__ref-pill-associated')?.getAttribute('aria-label') ?? null;
		};
		const before = await chip();
		graph.addRefsMetadata({ 'feature-id': { associated: [{ id: 't1', title: 'Task one' }] } });
		const added = await chip();
		graph.addRefsMetadata({ 'feature-id': { associated: null } });
		return { before, added, removed: await chip() };
	});
	assert.deepEqual(actual, { before: null, added: 'Task one', removed: null });
	assert.deepEqual(errors, []);
});

test('an open upstream tooltip takes new ahead/behind counts in place, and stays put when they do not change', async () => {
	await load();
	await mountRefGraph({ upstream: { name: 'origin/feature', owner: 'origin', ahead: 1, behind: 2 } });
	await page.hover('.gl-graph__row[data-sha="a"] .gl-graph__ref-pill > .gl-graph__ref-pill-upstream');
	const actual = await page.evaluate(async () => {
		const popover = graph.querySelector('gl-popover.gl-graph__tooltip');
		const segment = pill().querySelector(':scope > .gl-graph__ref-pill-upstream');
		let closes = 0;
		new MutationObserver(() => {
			if (!popover.open) closes++;
		}).observe(popover, { attributes: true, attributeFilter: ['open'] });
		const read = async () => {
			await settle(graph);
			return {
				open: popover.open,
				text: popover.querySelector('.gl-graph__tooltip-content').textContent.replace(/\s+/g, ' ').trim(),
			};
		};
		await pause(400);
		const before = await read();
		const upstream = behind => ({
			'feature-id': { upstream: { name: 'origin/feature', owner: 'origin', ahead: 1, behind: behind } },
		});
		graph.refsMetadata = upstream(3);
		const fetched = await read();
		const content = popover.querySelector('.gl-graph__tooltip-content').firstElementChild;
		graph.refsMetadata = upstream(3);
		const unchanged = await read();
		return {
			before,
			fetched,
			unchanged,
			sameContent: popover.querySelector('.gl-graph__tooltip-content').firstElementChild === content,
			sameSegment: pill().querySelector(':scope > .gl-graph__ref-pill-upstream') === segment,
			closes,
		};
	});
	assert.equal(actual.before.open, true);
	assert.match(actual.before.text, /2 behind/);
	assert.equal(actual.fetched.open, true);
	assert.match(actual.fetched.text, /3 behind/);
	assert.doesNotMatch(actual.fetched.text, /2 behind/);
	assert.deepEqual(actual.unchanged, actual.fetched);
	assert.equal(actual.sameContent, true);
	assert.equal(actual.sameSegment, true);
	assert.equal(actual.closes, 0);
	assert.deepEqual(errors, []);
});

test('an overview bar icon is drawn hidden before the label without moving the dirty dot or unpushed arrow', async () => {
	await load();
	const actual = await page.evaluate(async icon => {
		registerOverviewBarElement();
		const bar = document.createElement('gl-graph-overview-bar');
		const base = { branchName: 'main', hasWorkingChanges: true, hasUnpushed: true };
		bar.items = [
			{ id: 'plain', ...base },
			{ id: 'codicon', ...base, icon: 'tasklist' },
			{ id: 'svg', ...base, icon: icon },
		];
		document.body.append(bar);
		await bar.updateComplete;
		await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
		const measure = id => {
			const pill = bar.shadowRoot.querySelector(`.pill[data-id="${id}"]`);
			const main = pill.querySelector('.pill__main');
			const left = main.getBoundingClientRect().left;
			const drawn = main.querySelector('.pill__icon');
			return {
				dot: main.querySelector('.pill__dot').getBoundingClientRect().left - left,
				arrow: main.querySelector('.pill__unpushed-icon').getBoundingClientRect().left - left,
				icon:
					drawn != null
						? {
								tag: drawn.localName,
								hidden: drawn.getAttribute('aria-hidden'),
								lastElement: main.lastElementChild === drawn,
								sized: drawn.getBoundingClientRect().width > 0,
							}
						: null,
				label: main.textContent.trim(),
			};
		};
		return { plain: measure('plain'), codicon: measure('codicon'), svg: measure('svg') };
	}, taskIcon);
	const { dot, arrow } = actual.plain;
	assert.equal(actual.plain.icon, null);
	assert.deepEqual(actual.codicon, {
		dot,
		arrow,
		icon: { tag: 'code-icon', hidden: 'true', lastElement: true, sized: true },
		label: 'main',
	});
	assert.deepEqual(actual.svg, {
		dot,
		arrow,
		icon: { tag: 'svg', hidden: 'true', lastElement: true, sized: true },
		label: 'main',
	});
	assert.deepEqual(errors, []);
});

async function mountAuthorGraph(options = {}) {
	await page.evaluate(async options => {
		const size = options.size ?? 14;
		const icon = options.button
			? html`<button
					class="test-icon"
					data-row-control
					aria-label="Agent"
					data-tooltip="Agent"
					style=${`display:inline-block;width:${size}px;height:${size}px;padding:0;border:0`}
				></button>`
			: html`<span
					class="test-icon"
					style=${`display:inline-block;width:${size}px;height:${size}px`}
					data-tooltip="Agent"
				></span>`;
		globalThis.reserve = options.reserve;
		const provider = {
			zone: 'author',
			...(options.placement != null ? { placement: options.placement } : {}),
			...(options.reserve != null
				? { reserveSlot: () => globalThis.reserve, invalidate: new EventTarget() }
				: {}),
			provideRowAdornment: row => (row.sha === 'a' ? {} : undefined),
			resolveAdornment: () => icon,
			describeForA11y: () => 'written by Agent',
		};
		globalThis.provider = provider;
		const after = {
			zone: 'author',
			provideRowAdornment: row => (row.sha === 'a' ? {} : undefined),
			resolveAdornment: () =>
				html`<span
					class="test-icon-after"
					style=${`display:inline-block;width:${size}px;height:${size}px`}
				></span>`,
		};
		const rows = [
			{
				...row('a', ['b']),
				author: options.author ?? 'A',
				...(options.head ? { heads: [{ id: 'h', name: 'main', isCurrentHead: true }] } : {}),
			},
			{ ...row('b', []), author: options.authorB ?? 'A' },
		];
		globalThis.graph = await mountGraph(rows, {
			refs: options.head === true,
			rowAdornments: options.plain ? undefined : options.after ? [provider, after] : [provider],
			columns: options.columns,
			config: options.config,
		});
		globalThis.cell = sha => graph.querySelector(`.gl-graph__row[data-sha="${sha}"] .gl-graph__zone--author`);
	}, options);
}

test('an author adornment renders after the name in a cell that sits within the column, and leaves other rows untouched', async () => {
	await load();
	const adornedOf = () =>
		page.evaluate(async () => {
			const adorned = cell('a');
			const name = adorned.querySelector('.gl-graph__author');
			const holder = adorned.querySelector('.gl-graph__author-adornments');
			const icon = adorned.querySelector('.test-icon');
			const style = getComputedStyle(adorned);
			const content = adorned.getBoundingClientRect();
			const right = content.right - parseFloat(style.paddingRight);
			const iconBox = icon.getBoundingClientRect();
			const rowEl = adorned.closest('.gl-graph__row');
			return {
				order: name.nextElementSibling === holder && holder.contains(icon),
				label: rowEl.getAttribute('aria-label').includes('written by Agent'),
				unadorned: cell('b').innerHTML,
				ellipsized: name.scrollWidth > name.clientWidth,
				iconInside: iconBox.right <= right + 0.5 && iconBox.left >= content.left,
				nameWidth: name.getBoundingClientRect().width,
				lead: graph.querySelector('.gl-graph__author-lead') != null,
			};
		});
	await mountAuthorGraph({ plain: true });
	const baseline = await page.evaluate(() => cell('b').innerHTML);
	const plainLead = await page.evaluate(() => graph.querySelector('.gl-graph__author-lead') != null);
	await page.evaluate(() => graph.remove());
	await mountAuthorGraph({});
	const short = await adornedOf();
	await page.evaluate(() => graph.remove());
	await mountAuthorGraph({ author: 'An extremely long author name that cannot possibly fit' });
	const long = await adornedOf();
	assert.equal(plainLead, false);
	assert.equal(short.lead, false);
	assert.equal(short.order, true);
	assert.equal(short.label, true);
	assert.equal(short.unadorned, baseline);
	assert.equal(short.iconInside, true);
	assert.ok(short.nameWidth > 0);
	assert.equal(long.iconInside, true);
	assert.ok(long.nameWidth > 0);
	assert.equal(long.ellipsized, true);
	assert.equal(short.ellipsized, false);
	assert.deepEqual(errors, []);
});

test('an author adornment control is reached by Tab from the focused row, after the ref pills', async () => {
	await load();
	await mountAuthorGraph({ button: true, head: true });
	const focused = async () => {
		await page.keyboard.press('Tab');
		return page.evaluate(() => {
			const active = document.activeElement;
			return active.classList.contains('test-icon') ? 'icon' : active.className || active.tagName;
		});
	};
	await page.evaluate(async () => {
		graph.selectedRows = { a: true };
		await graph.updateComplete;
		graph.querySelector('.gl-graph__tree').focus();
	});
	const trail = [];
	for (let i = 0; i < 4; i++) {
		trail.push(await focused());
		if (trail.at(-1) === 'icon') break;
	}
	assert.equal(trail.at(-1), 'icon');
	assert.ok(trail.length >= 2);
	assert.match(trail[0], /ref-pill/);
	assert.deepEqual(errors, []);
});

test('an author adornment sits beside the avatar in a column collapsed to its wider floor, stays inside a column just above that floor in dots mode, is gone with the column hidden, still labels the row, follows the name in list style, and widens a fitted column', async () => {
	await load();
	const probe = () =>
		page.evaluate(async () => {
			const rowEl = graph.querySelector('.gl-graph__row[data-sha="a"]');
			const icon = rowEl.querySelector('.test-icon');
			return {
				visible: icon != null && icon.offsetParent != null,
				inDom: icon != null,
				label: rowEl.getAttribute('aria-label').includes('written by Agent'),
			};
		});
	const fit = async options => {
		await mountAuthorGraph({
			...options,
			author: 'Ada Lovelace-Hopper',
			columns: { message: { order: 0 }, author: { width: 34, order: 1 } },
		});
		const start = await page.evaluate(() => cell('a').getBoundingClientRect().width);
		const box = await page.evaluate(() => {
			const handle = graph.querySelector('[data-roving-key="resize:message"]').getBoundingClientRect();
			return { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
		});
		await page.mouse.dblclick(box.x, box.y);
		const fitted = await page.evaluate(async () => {
			await settle(graph);
			const name = cell('a').querySelector('.gl-graph__author');
			const icon = cell('a').querySelector('.test-icon');
			const style = getComputedStyle(cell('a'));
			const right = cell('a').getBoundingClientRect().right - parseFloat(style.paddingRight);
			return {
				width: cell('a').getBoundingClientRect().width,
				nameClipped: name == null || name.scrollWidth > name.clientWidth,
				iconInside: icon == null || icon.getBoundingClientRect().right <= right + 0.5,
			};
		});
		await page.evaluate(() => graph.remove());
		return { ...fitted, start: start };
	};
	const fittedPlain = await fit({ plain: true });
	const fittedAdorned = await fit({});
	assert.equal(fittedPlain.start, 34);
	assert.equal(fittedAdorned.start, 54);
	assert.ok(fittedPlain.width > 34);
	assert.equal(fittedAdorned.nameClipped, false);
	assert.equal(fittedAdorned.iconInside, true);
	assert.ok(Math.abs(fittedAdorned.width - fittedPlain.width - 18) <= 1);
	await mountAuthorGraph({
		button: true,
		size: 16,
		columns: { message: { order: 0 }, author: { width: 34, order: 1 } },
	});
	const minimum = await probe();
	const collapsed = await page.evaluate(() => {
		const box = cell('a').getBoundingClientRect();
		const right = box.right - parseFloat(getComputedStyle(cell('a')).paddingRight);
		return {
			width: box.width,
			name: cell('a').querySelector('.gl-graph__author') != null,
			avatar: cell('a').querySelector('.gl-graph__avatar') != null,
			iconInside: cell('a').querySelector('.test-icon').getBoundingClientRect().right <= right + 0.5,
		};
	});
	await page.evaluate(() => graph.remove());
	await mountAuthorGraph({
		size: 16,
		columns: { graph: { mode: 'compact' }, message: { order: 0 }, author: { width: 58, order: 1 } },
	});
	const squeezed = await page.evaluate(() => {
		const right = cell('a').getBoundingClientRect().right - parseFloat(getComputedStyle(cell('a')).paddingRight);
		return {
			avatar: cell('a').querySelector('.gl-graph__avatar') != null,
			name: cell('a').querySelector('.gl-graph__author') != null,
			iconInside: cell('a').querySelector('.test-icon').getBoundingClientRect().right <= right + 0.5,
		};
	});
	await page.evaluate(() => graph.remove());
	await mountAuthorGraph({ columns: { author: { isHidden: true } } });
	const hidden = await probe();
	await page.evaluate(() => graph.remove());
	await mountAuthorGraph({ config: { style: 'list' } });
	const list = await page.evaluate(() => {
		const line2 = graph.querySelector('.gl-graph__row[data-sha="a"] .gl-graph__list-line2');
		const name = line2.querySelector('.gl-graph__author');
		const icon = line2.querySelector('.gl-graph__author-adornments .test-icon');
		return { after: name.nextElementSibling === icon?.parentElement, visible: icon.offsetParent != null };
	});
	assert.deepEqual(minimum, { visible: true, inDom: true, label: true });
	assert.deepEqual(collapsed, { width: 54, name: false, avatar: true, iconInside: true });
	assert.deepEqual(squeezed, { avatar: true, name: true, iconInside: true });
	assert.deepEqual(hidden, { visible: false, inDom: false, label: true });
	assert.deepEqual(list, { after: true, visible: true });
	assert.deepEqual(errors, []);
});

test('a leading author adornment sits before the avatar and name, keeps a slot that lines names up unless the provider drops it (also after the graph is moved), fits a collapsed column with or without trailing content, counts in a fit, and leads the name in list style', async () => {
	await load();
	const lead = { placement: 'before', size: 16 };
	const remount = async options => {
		await page.evaluate(() => globalThis.graph?.remove());
		await mountAuthorGraph(options);
	};
	const layout = () =>
		page.evaluate(() => {
			const measure = sha => {
				const el = cell(sha) ?? graph.querySelector(`.gl-graph__row[data-sha="${sha}"] .gl-graph__list-line2`);
				const box = el.getBoundingClientRect();
				const style = getComputedStyle(el);
				const name = el.querySelector('.gl-graph__author');
				const range = document.createRange();
				if (name != null) {
					range.selectNodeContents(name);
				}
				return {
					left: box.left + parseFloat(style.paddingLeft),
					right: box.right - parseFloat(style.paddingRight),
					name: name != null ? range.getBoundingClientRect().left : undefined,
					clipped: name != null && name.scrollWidth > name.clientWidth,
					avatar: el.querySelector('.gl-graph__avatar')?.getBoundingClientRect().left,
					icon: el.querySelector('.test-icon')?.getBoundingClientRect(),
					sha: el.querySelector('.gl-graph__sha')?.getBoundingClientRect().right,
				};
			};
			return { a: measure('a'), b: measure('b') };
		});
	const fit = async () => {
		const box = await page.evaluate(() => {
			const handle = graph.querySelector('[data-roving-key="resize:message"]').getBoundingClientRect();
			return { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
		});
		await page.mouse.dblclick(box.x, box.y);
		await page.evaluate(() => settle(graph));
	};
	const near = (x, y) => Math.abs(x - y) <= 0.5;

	await remount({ plain: true });
	const plainNode = await layout();
	await remount({ plain: true, columns: { graph: { mode: 'compact' } } });
	const plainDots = await layout();

	await remount(lead);
	const node = await layout();
	await remount({ ...lead, columns: { graph: { mode: 'compact' } } });
	const dots = await layout();

	await remount({ ...lead, reserve: false });
	const dropped = await layout();
	await page.evaluate(async () => {
		globalThis.reserve = true;
		provider.invalidate.dispatchEvent(new RowAdornmentInvalidateEvent('all'));
		await settle(graph);
	});
	const restored = await layout();
	await page.evaluate(async () => {
		graph.remove();
		document.body.append(graph);
		graph.requestUpdate();
		await settle(graph);
		globalThis.reserve = false;
		provider.invalidate.dispatchEvent(new RowAdornmentInvalidateEvent('all'));
		await settle(graph);
	});
	const reconnected = await layout();

	const collapsedColumns = { message: { order: 0 }, author: { width: 34, order: 1 } };
	await remount({ ...lead, columns: collapsedColumns });
	const collapsed = await layout();
	const collapsedWidth = await page.evaluate(() => cell('a').getBoundingClientRect().width);
	await remount({ ...lead, after: true, columns: collapsedColumns });
	const both = await page.evaluate(() => {
		const el = cell('a');
		const box = el.getBoundingClientRect();
		const style = getComputedStyle(el);
		return {
			width: box.width,
			lead:
				el.querySelector('.test-icon').getBoundingClientRect().left >=
				box.left + parseFloat(style.paddingLeft) - 0.5,
			after:
				el.querySelector('.test-icon-after').getBoundingClientRect().right <=
				box.right - parseFloat(style.paddingRight) + 0.5,
		};
	});

	const longName = 'Grace Brewster Murray Hopper-Lovelace';
	const fits = {};
	for (const [key, width] of [
		['normal', 90],
		['floor', 34],
	]) {
		await remount({
			...lead,
			authorB: longName,
			columns: { message: { order: 0 }, author: { width: width, order: 1 } },
		});
		await fit();
		fits[key] = (await layout()).b;
	}

	await remount({ ...lead, config: { style: 'list' } });
	const list = await layout();

	assert.ok(near(node.a.name, node.b.name));
	assert.ok(node.a.icon.left >= node.a.left - 0.5 && node.a.icon.right <= node.a.name);
	assert.ok(near(dots.a.name, dots.b.name));
	assert.ok(near(dots.a.avatar, dots.b.avatar));
	assert.ok(dots.a.icon.left >= dots.a.left - 0.5 && dots.a.icon.right <= dots.a.avatar);
	assert.ok(node.b.name > plainNode.b.name && dots.b.name > plainDots.b.name);

	assert.ok(near(dropped.b.name, plainNode.b.name));
	assert.ok(dropped.a.name > dropped.b.name);
	assert.ok(near(restored.b.name, restored.a.name));
	assert.ok(near(reconnected.b.name, plainNode.b.name));

	assert.equal(collapsedWidth, 54);
	assert.equal(collapsed.a.name, undefined);
	assert.ok(collapsed.a.icon.left >= collapsed.a.left - 0.5 && collapsed.a.icon.right <= collapsed.a.avatar);
	assert.ok(collapsed.a.avatar + 18 <= collapsed.a.right + 0.5);
	assert.ok(near(collapsed.a.avatar, collapsed.b.avatar));
	assert.deepEqual(both, { width: 74, lead: true, after: true });

	assert.equal(fits.normal.clipped, false);
	assert.ok(fits.normal.name != null);
	assert.equal(fits.floor.clipped, false);
	assert.ok(fits.floor.name != null);

	assert.ok(list.a.icon.right <= list.a.name);
	assert.ok(near(list.a.name - list.a.sha, list.b.name - list.b.sha));
	assert.deepEqual(errors, []);
});

test('resizing the graph across the list threshold raises no ResizeObserver loop error', async () => {
	await load();
	const actual = await page.evaluate(async () => {
		const loops = [];
		document.body.style.margin = '0';
		const graph = await mountGraph(chain('c', 3000), { lanes: true, refs: true });
		graph.style.height = '600px';
		graph.querySelector('lit-virtualizer').scrollTop = 2000;
		await settle(graph);
		window.addEventListener('error', e => {
			if (e.message.includes('ResizeObserver loop')) loops.push(e.message);
		});
		const heights = [];
		for (const width of [800, 400, 800, 400, 800, 400]) {
			graph.style.width = `${width}px`;
			await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			heights.push(graph.querySelector('.gl-graph__row').getBoundingClientRect().height);
		}
		return { heights, loops };
	});
	assert.deepEqual(actual, { heights: [24, 44, 24, 44, 24, 44], loops: [] });
	assert.deepEqual(errors, []);
});
