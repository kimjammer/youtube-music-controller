import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { rollup } from "rollup";
import typescript from "@rollup/plugin-typescript";
import nodeResolve from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import json from "@rollup/plugin-json";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoDir = path.resolve(__dirname, "..");
const cacheDir = path.join(repoDir, "node_modules/.cache");
const bundleFile = path.join(cacheDir, "song-info-test-bundle.mjs");

let SongInfo;

function createMockWsClient() {
	const listeners = new Set();
	let state = {
		settings: {
			host: "127.0.0.1",
			port: 26538,
			auth_token: "",
			auth_ok: true,
			conn_ok: true,
		},
		connected: true,
		song: null,
		isPlaying: null,
		position: 0,
		volume: null,
		muted: null,
		repeat: null,
		shuffle: null,
	};
	return {
		getState() {
			return { ...state };
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		registerVisibleInstance() {},
		unregisterVisibleInstance() {},
		async emit(type, data) {
			if (type === "PLAYER_INFO") {
				state = {
					...state,
					song: data.song ?? null,
					isPlaying: data.isPlaying ?? null,
					position: data.position ?? 0,
					volume: data.volume ?? null,
					muted: data.muted ?? null,
					repeat: data.repeat ?? null,
					shuffle: data.shuffle ?? null,
				};
				for (const listener of listeners) {
					await listener({ reason: "player-info", state: this.getState() });
				}
			} else if (type === "VIDEO_CHANGED") {
				state = {
					...state,
					song: data.song ?? null,
					position: data.position ?? 0,
				};
				for (const listener of listeners) {
					await listener({ reason: "video-changed", state: this.getState() });
				}
			}
		},
	};
}

function createMockEvent(col, row, initialSettings = {}, overrides = {}) {
	const setTitleCalls = [];
	const setSettingsCalls = [];
	const setImageCalls = [];
	const settings = { ...initialSettings };

	const ev = {
		payload: {
			isInMultiAction: false,
			coordinates: { column: col, row },
			settings,
		},
		action: {
			id: `song-info-${col}-${row}`,
			isKey: () => true,
			setTitle: overrides.setTitle
				? async (text) => {
						setTitleCalls.push(text);
						return overrides.setTitle(text);
					}
				: async (text) => {
						setTitleCalls.push(text);
					},
			setSettings: overrides.setSettings
				? async (newSettings) => {
						setSettingsCalls.push({ ...newSettings });
						ev.payload.settings = { ...newSettings };
						return overrides.setSettings(newSettings);
					}
				: async (newSettings) => {
						setSettingsCalls.push({ ...newSettings });
						ev.payload.settings = { ...newSettings };
					},
			setImage: async (img) => {
				setImageCalls.push(img);
			},
			showAlert: async () => {},
		},
		setTitleCalls,
		setSettingsCalls,
		setImageCalls,
	};
	return ev;
}

function createDeferred() {
	let resolve;
	let reject;
	const promise = new Promise((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function withMockedIntervals(fn) {
	const origSetInterval = globalThis.setInterval;
	const origClearInterval = globalThis.clearInterval;
	const activeIntervals = new Map();
	let nextId = 1;

	globalThis.setInterval = (cb, delay, ...args) => {
		const id = nextId++;
		activeIntervals.set(id, { id, cb, delay, args });
		return id;
	};
	globalThis.clearInterval = (id) => {
		activeIntervals.delete(id);
	};

	const api = {
		getActive: () => [...activeIntervals.values()],
		async tickAll() {
			for (const entry of [...activeIntervals.values()]) {
				await entry.cb(...entry.args);
			}
		},
	};

	return Promise.resolve()
		.then(() => fn(api))
		.finally(() => {
			globalThis.setInterval = origSetInterval;
			globalThis.clearInterval = origClearInterval;
		});
}

describe("SongInfo", () => {
	before(async () => {
		fs.mkdirSync(cacheDir, { recursive: true });
		const bundle = await rollup({
			input: path.join(repoDir, "src/actions/song-info.ts"),
			external: ["@elgato/streamdeck", /^@jimp\//, "ws"],
			plugins: [
				typescript({ tsconfig: path.join(repoDir, "tsconfig.json"), sourceMap: false }),
				nodeResolve({ browser: false, exportConditions: ["node"], preferBuiltins: true }),
				commonjs(),
				json(),
			],
		});
		await bundle.write({ file: bundleFile, format: "esm" });
		await bundle.close();
		({ SongInfo } = await import(`${pathToFileURL(bundleFile).href}?t=${Date.now()}`));
	});

	after(() => {
		if (fs.existsSync(bundleFile)) {
			fs.rmSync(bundleFile, { force: true });
		}
	});

	it("initializes defaults in a single setSettings call and starts no timer on newly placed keys", async () => {
		await withMockedIntervals(async (timers) => {
			const ws = createMockWsClient();
			const songInfo = new SongInfo(ws);
			const ev = createMockEvent(0, 0, {});

			await songInfo.onWillAppear(ev);

			assert.equal(ev.setSettingsCalls.length, 1);
			assert.deepEqual(ev.setSettingsCalls[0], {
				shownText: [],
				scrollSpeed: 5,
				quadrant: "full",
				gapComp: true,
			});
			assert.equal(ev.setTitleCalls.length, 0);
			assert.equal(timers.getActive().length, 0);

			songInfo.onWillDisappear(ev);
		});
	});

	it("preserves explicit gapComp: false and skips setSettings when all defaults are already valid", async () => {
		await withMockedIntervals(async (timers) => {
			const ws = createMockWsClient();
			const songInfo = new SongInfo(ws);
			const ev = createMockEvent(0, 0, {
				shownText: [],
				scrollSpeed: 5,
				quadrant: "tl",
				gapComp: false,
			});

			await songInfo.onWillAppear(ev);

			assert.equal(ev.setSettingsCalls.length, 0);
			assert.equal(ev.payload.settings.gapComp, false);
			assert.equal(timers.getActive().length, 0);

			songInfo.onWillDisappear(ev);
		});
	});

	it("coerces numeric string scrollSpeed and clamps out-of-range or invalid values", async () => {
		await withMockedIntervals(async (timers) => {
			const ws = createMockWsClient();
			const songInfo = new SongInfo(ws);

			await ws.emit("PLAYER_INFO", {
				song: { title: "Bohemian Rhapsody", artist: "Queen", album: "Night", imageSrc: "" },
				isPlaying: true,
				muted: false,
				position: 0,
				volume: 50,
				repeat: "NONE",
				shuffle: false,
			});

			// Numeric string "8" -> 8 (125ms)
			const ev = createMockEvent(0, 0, {
				shownText: ["title"],
				scrollSpeed: "8",
				quadrant: "full",
				gapComp: true,
			});
			await songInfo.onWillAppear(ev);
			assert.equal(ev.setSettingsCalls.length, 1);
			assert.equal(ev.setSettingsCalls[0].scrollSpeed, 8);
			assert.equal(timers.getActive().length, 1);
			assert.equal(timers.getActive()[0].delay, 125);

			// Out-of-range high (25 -> 10 => 100ms)
			await songInfo.onDidReceiveSettings(
				createMockEvent(0, 0, {
					shownText: ["title"],
					scrollSpeed: 25,
					quadrant: "full",
					gapComp: true,
				})
			);
			assert.equal(timers.getActive().length, 1);
			assert.equal(timers.getActive()[0].delay, 100);

			// Out-of-range low (0 -> 1 => 1000ms)
			await songInfo.onDidReceiveSettings(
				createMockEvent(0, 0, {
					shownText: ["title"],
					scrollSpeed: 0,
					quadrant: "full",
					gapComp: true,
				})
			);
			assert.equal(timers.getActive().length, 1);
			assert.equal(timers.getActive()[0].delay, 1000);

			// Invalid string ("not-a-number" -> 5 => 200ms)
			await songInfo.onDidReceiveSettings(
				createMockEvent(0, 0, {
					shownText: ["title"],
					scrollSpeed: "not-a-number",
					quadrant: "full",
					gapComp: true,
				})
			);
			assert.equal(timers.getActive().length, 1);
			assert.equal(timers.getActive()[0].delay, 200);

			songInfo.onWillDisappear(ev);
			assert.equal(timers.getActive().length, 0);
		});
	});

	it("renders short titles (< 6 chars) once without starting a background timer", async () => {
		await withMockedIntervals(async (timers) => {
			const ws = createMockWsClient();
			const songInfo = new SongInfo(ws);
			const ev = createMockEvent(0, 0, {
				shownText: ["title"],
				scrollSpeed: 5,
				quadrant: "full",
				gapComp: true,
			});

			await songInfo.onWillAppear(ev);
			assert.equal(ev.setTitleCalls.length, 0);
			assert.equal(timers.getActive().length, 0);

			await ws.emit("PLAYER_INFO", {
				song: { title: "Hello", artist: "Adele", album: "25", imageSrc: "" },
				isPlaying: true,
				muted: false,
				position: 0,
				volume: 50,
				repeat: "NONE",
				shuffle: false,
			});

			assert.deepEqual(ev.setTitleCalls, ["Hello"]);
			assert.equal(timers.getActive().length, 0);

			// Duplicate PLAYER_INFO with same short title should not trigger another setTitle
			await ws.emit("PLAYER_INFO", {
				song: { title: "Hello", artist: "Adele", album: "25", imageSrc: "" },
				isPlaying: false,
				muted: false,
				position: 10,
				volume: 50,
				repeat: "NONE",
				shuffle: false,
			});
			assert.deepEqual(ev.setTitleCalls, ["Hello"]);
			assert.equal(timers.getActive().length, 0);

			songInfo.onWillDisappear(ev);
		});
	});

	it("scrolls long titles (>= 6 chars) and stops timer when switching to short or empty text", async () => {
		await withMockedIntervals(async (timers) => {
			const ws = createMockWsClient();
			const songInfo = new SongInfo(ws);
			const ev = createMockEvent(0, 0, {
				shownText: ["title"],
				scrollSpeed: 5,
				quadrant: "full",
				gapComp: true,
			});

			await songInfo.onWillAppear(ev);

			await ws.emit("VIDEO_CHANGED", {
				song: { title: "ABCDEFGH", artist: "Art", album: "Alb", imageSrc: "" },
				position: 0,
			});

			assert.deepEqual(ev.setTitleCalls, ["ABCDEF"]);
			assert.equal(timers.getActive().length, 1);
			assert.equal(timers.getActive()[0].delay, 200);

			await timers.tickAll();
			assert.deepEqual(ev.setTitleCalls, ["ABCDEF", "BCDEFG"]);

			// Switch to short title via VIDEO_CHANGED -> renders once, stops timer
			await ws.emit("VIDEO_CHANGED", {
				song: { title: "Short", artist: "Art", album: "Alb", imageSrc: "" },
				position: 0,
			});
			assert.deepEqual(ev.setTitleCalls, ["ABCDEF", "BCDEFG", "Short"]);
			assert.equal(timers.getActive().length, 0);

			// Switch back to long title -> scroll index resets to 0
			await ws.emit("VIDEO_CHANGED", {
				song: { title: "12345678", artist: "Art", album: "Alb", imageSrc: "" },
				position: 0,
			});
			assert.deepEqual(ev.setTitleCalls, ["ABCDEF", "BCDEFG", "Short", "123456"]);
			assert.equal(timers.getActive().length, 1);

			// Change shownText from non-empty to empty -> one final setTitle("") and stops timer
			await songInfo.onDidReceiveSettings(
				createMockEvent(0, 0, {
					shownText: [],
					scrollSpeed: 5,
					quadrant: "full",
					gapComp: true,
				})
			);
			assert.deepEqual(ev.setTitleCalls, ["ABCDEF", "BCDEFG", "Short", "123456", ""]);
			assert.equal(timers.getActive().length, 0);

			songInfo.onWillDisappear(ev);
		});
	});

	it("does not leak an orphan timer if key disappears while setSettings or setTitle is in flight", async () => {
		await withMockedIntervals(async (timers) => {
			const ws = createMockWsClient();
			const songInfo = new SongInfo(ws);

			await ws.emit("PLAYER_INFO", {
				song: { title: "Very Long Song Title", artist: "Artist", album: "Album", imageSrc: "" },
				isPlaying: true,
				muted: false,
				position: 0,
				volume: 50,
				repeat: "NONE",
				shuffle: false,
			});

			// Case 1: disappears while setSettings is pending
			const settingsDeferred = createDeferred();
			const ev1 = createMockEvent(
				0,
				0,
				{ shownText: ["title"] }, // missing scrollSpeed, quadrant, gapComp -> triggers setSettings
				{ setSettings: () => settingsDeferred.promise }
			);

			const appearPromise1 = songInfo.onWillAppear(ev1);
			songInfo.onWillDisappear(ev1);
			settingsDeferred.resolve();
			await appearPromise1;

			assert.equal(ev1.setTitleCalls.length, 0);
			assert.equal(timers.getActive().length, 0);

			// Case 2: disappears while setTitle is pending
			const titleDeferred = createDeferred();
			const ev2 = createMockEvent(
				1,
				0,
				{ shownText: ["title"], scrollSpeed: 5, quadrant: "full", gapComp: true },
				{ setTitle: () => titleDeferred.promise }
			);

			const appearPromise2 = songInfo.onWillAppear(ev2);
			songInfo.onWillDisappear(ev2);
			titleDeferred.resolve();
			await appearPromise2;

			assert.equal(timers.getActive().length, 0);
		});
	});

	it("guards updateTitle against re-entrancy while applying settings updates once in-flight call finishes", async () => {
		await withMockedIntervals(async (timers) => {
			const ws = createMockWsClient();
			const songInfo = new SongInfo(ws);

			await ws.emit("PLAYER_INFO", {
				song: { title: "Long Scrolling Title", artist: "Artist", album: "Album", imageSrc: "" },
				isPlaying: true,
				muted: false,
				position: 0,
				volume: 50,
				repeat: "NONE",
				shuffle: false,
			});

			let activeTitleCalls = 0;
			let maxConcurrentTitleCalls = 0;
			let currentDeferred = null;

			const ev = createMockEvent(
				0,
				0,
				{ shownText: ["title"], scrollSpeed: 5, quadrant: "full", gapComp: true },
				{
					setTitle: async () => {
						activeTitleCalls++;
						maxConcurrentTitleCalls = Math.max(maxConcurrentTitleCalls, activeTitleCalls);
						if (currentDeferred) {
							const d = currentDeferred;
							currentDeferred = null;
							await d.promise;
						}
						activeTitleCalls--;
					},
				}
			);

			await songInfo.onWillAppear(ev);
			assert.equal(ev.setTitleCalls.length, 1);
			assert.equal(timers.getActive().length, 1);

			// Start a slow tick
			const slowTick = createDeferred();
			currentDeferred = slowTick;
			const tick1 = timers.tickAll();

			// Fire overlapping ticks while first setTitle is still pending
			await timers.tickAll();
			await timers.tickAll();
			assert.equal(ev.setTitleCalls.length, 2); // Only the initial + 1 in-flight tick
			assert.equal(maxConcurrentTitleCalls, 1);

			// Change settings to clear shownText while the tick is still in flight
			const settingsChange = songInfo.onDidReceiveSettings(
				createMockEvent(0, 0, {
					shownText: [],
					scrollSpeed: 5,
					quadrant: "full",
					gapComp: true,
				})
			);

			slowTick.resolve();
			await tick1;
			await settingsChange;

			assert.equal(maxConcurrentTitleCalls, 1);
			assert.equal(ev.setTitleCalls.at(-1), "");
			assert.equal(timers.getActive().length, 0);

			songInfo.onWillDisappear(ev);
		});
	});
});
