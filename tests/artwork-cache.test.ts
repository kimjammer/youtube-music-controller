import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { describe, it } from "node:test";
import { Jimp } from "../src/common/jimp";
import { ArtworkCache } from "../src/common/artwork-cache";
import { DataTypes, MediaType, PlayerInfoData, SongInfo as SongInfoPayload, VideoChangedData } from "../src/common/api-types";
import { ApiClient } from "../src/common/api-client";
import { PlayerStateStore } from "../src/common/player-state-store";
import { SongInfo } from "../src/actions/song-info";
import { NeoSongInfo } from "../src/actions/neo-song-info";
import { NeoSongTime } from "../src/actions/neo-song-time";

const ALBUM_ART_PATH = path.resolve(process.cwd(), "albumart.png");
const ALBUM_ART_BUFFER = fs.readFileSync(ALBUM_ART_PATH);

class FakeWsClient {
	private readonly handlers = new Map<DataTypes, Array<(data: any) => any>>();

	subscribe(type: DataTypes, cb: (data: any) => any): void {
		const list = this.handlers.get(type) ?? [];
		list.push(cb);
		this.handlers.set(type, list);
	}

	async emit(type: DataTypes, data: any): Promise<void> {
		const list = this.handlers.get(type) ?? [];
		await Promise.all(list.map((cb) => cb(data)));
	}
}

async function startImageServer(options?: { failUrls?: Set<string> }) {
	const requests: string[] = [];
	const server = http.createServer((req, res) => {
		const reqUrl = req.url ?? "/";
		requests.push(reqUrl);
		if (options?.failUrls?.has(reqUrl)) {
			res.writeHead(500, { "Content-Type": "text/plain" });
			res.end("Internal Server Error");
			return;
		}
		res.writeHead(200, {
			"Content-Type": "image/png",
			"Content-Length": ALBUM_ART_BUFFER.length,
		});
		res.end(ALBUM_ART_BUFFER);
	});

	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") {
		throw new Error("Failed to bind test HTTP server");
	}

	return {
		baseUrl: `http://127.0.0.1:${address.port}`,
		requests,
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}

function makeSong(imageSrc: string | null | undefined, overrides: Partial<SongInfoPayload> = {}): SongInfoPayload {
	return {
		title: "Test Song",
		artist: "Test Artist",
		album: "Test Album",
		views: 100,
		imageSrc,
		songDuration: 180,
		videoId: "vid-1",
		mediaType: MediaType.Audio,
		...overrides,
	};
}

function makeSongInfoEvent(opts: { id: string; column: number; row: number; quadrant: string; gapComp: boolean }) {
	const images: string[] = [];
	const settings = {
		shownText: [] as string[],
		scrollSpeed: 5,
		quadrant: opts.quadrant,
		gapComp: opts.gapComp,
	};
	const ev: any = {
		action: {
			id: opts.id,
			isKey: () => true,
			setSettings: async (next: any) => { Object.assign(settings, next); },
			setImage: async (img: string) => { images.push(img); },
			setTitle: async () => {},
			showAlert: async () => {},
		},
		payload: {
			isInMultiAction: false,
			coordinates: { column: opts.column, row: opts.row },
			settings,
		},
	};
	return { ev, images };
}

function makeNeoEvent(id: string) {
	const feedbacks: any[] = [];
	const layouts: string[] = [];
	const ev: any = {
		action: {
			id,
			isNeoInfobar: () => true,
			setFeedbackLayout: async (layout: string) => { layouts.push(layout); },
			setFeedback: async (fb: any) => { feedbacks.push(fb); },
		},
		payload: {
			settings: {
				scrollerType: "smooth",
				scrollSpeed: 5,
			},
		},
	};
	return { ev, feedbacks, layouts };
}

describe("ArtworkCache and action active-instance guards", () => {
	it("preserves exact byte-for-byte PNG output for SongInfo quadrants and Neo 50x50 thumbnails", async () => {
		const squareBuffer = await (await Jimp.read(ALBUM_ART_BUFFER)).crop({ x: 0, y: 0, w: 358, h: 358 }).getBuffer("image/png");
		const server = await startImageServer();
		try {
			const squareCache = new ArtworkCache({
				readImage: async () => (await Jimp.read(squareBuffer)) as any,
			});
			const squareUrl = "http://local/square.png";

			const quadrants = ["tl", "tr", "bl", "br", "full"] as const;
			for (const gapComp of [true, false]) {
				const gap = gapComp ? 32 : 0;
				for (const quadrant of quadrants) {
					const actual = await squareCache.getSongInfoImage(squareUrl, quadrant, gapComp);

					const ref = await Jimp.read(squareBuffer);
					let expectedImg = ref.scaleToFit({ w: 288 + gap, h: 288 + gap });
					if (quadrant === "tl") {
						expectedImg = ref.crop({ x: 0, y: 0, w: ref.width / 2 - gap / 2, h: ref.height / 2 - gap / 2 });
					} else if (quadrant === "tr") {
						expectedImg = ref.crop({ x: ref.width / 2 + gap / 2, y: 0, w: ref.width / 2 - gap / 2, h: ref.height / 2 - gap / 2 });
					} else if (quadrant === "bl") {
						expectedImg = ref.crop({ x: 0, y: ref.height / 2 + gap / 2, w: ref.width / 2 - gap / 2, h: ref.height / 2 - gap / 2 });
					} else if (quadrant === "br") {
						expectedImg = ref.crop({ x: ref.width / 2 + gap / 2, y: ref.height / 2 + gap / 2, w: ref.width / 2 - gap / 2, h: ref.height / 2 - gap / 2 });
					} else {
						expectedImg = ref.crop({ x: 0, y: 0, w: ref.width, h: ref.height });
					}
					const expected = await expectedImg.getBase64("image/png");

					assert.equal(actual, expected, `mismatch for quadrant=${quadrant} gapComp=${gapComp}`);
				}
			}

			const url = `${server.baseUrl}/exact.png`;
			const cache = new ArtworkCache();
			for (const quadrant of quadrants) {
				const actual = await cache.getSongInfoImage(url, quadrant, false);
				assert.ok(actual.startsWith("data:image/png;base64,"));
			}
			const actualNeo = await cache.getNeoThumbnail(url);
			const refNeo = (await Jimp.read(ALBUM_ART_BUFFER)).scaleToFit({ w: 50, h: 50 });
			const expectedNeo = await refNeo.getBase64("image/png");
			assert.equal(actualNeo, expectedNeo, "mismatch for Neo 50x50 thumbnail");
			assert.equal(server.requests.length, 1, "should only fetch the URL once across all variants");
		} finally {
			await server.close();
		}
	});

	it("enforces bounded LRU eviction and never caches failed requests", async () => {
		const failUrls = new Set<string>(["/flaky.png"]);
		const server = await startImageServer({ failUrls });
		let readCount = 0;

		try {
			const cache = new ArtworkCache({
				maxEntries: 2,
				readImage: async (url) => {
					readCount++;
					return (await Jimp.read(url)) as any;
				},
			});

			const u1 = `${server.baseUrl}/1.png`;
			const u2 = `${server.baseUrl}/2.png`;
			const u3 = `${server.baseUrl}/3.png`;
			const flaky = `${server.baseUrl}/flaky.png`;

			await cache.getNeoThumbnail(u1);
			await cache.getNeoThumbnail(u2);
			assert.equal(cache.size, 2);

			// Touch u1 so u2 becomes LRU
			await cache.getNeoThumbnail(u1);
			assert.equal(readCount, 2);

			// Adding u3 should evict u2, keeping u1 and u3
			await cache.getNeoThumbnail(u3);
			assert.equal(cache.size, 2);
			assert.equal(cache.has(u1), true);
			assert.equal(cache.has(u2), false);
			assert.equal(cache.has(u3), true);

			// Failed request should reject and not be cached
			await assert.rejects(() => cache.getNeoThumbnail(flaky));
			assert.equal(cache.has(flaky), false);

			// Once server recovers, subsequent request retries and succeeds
			failUrls.delete("/flaky.png");
			const recovered = await cache.getNeoThumbnail(flaky);
			assert.ok(recovered.startsWith("data:image/png;base64,"));
			assert.equal(cache.has(flaky), true);
		} finally {
			await server.close();
		}
	});

	it("skips HTTP fetches and Jimp.read when NeoSongInfo, NeoSongTime, and SongInfo have zero active instances", async () => {
		const server = await startImageServer();
		let readCalls = 0;
		const origApiGet = ApiClient.get;
		let apiGetCalls = 0;
		ApiClient.get = (async () => {
			apiGetCalls++;
			throw new Error("Should not call ApiClient.get when inactive");
		}) as any;

		try {
			const ws = new FakeWsClient();
			const store = new PlayerStateStore(ws as any);
			const cache = new ArtworkCache({
				readImage: async (url) => {
					readCalls++;
					return (await Jimp.read(url)) as any;
				},
			});

			new SongInfo(store, cache);
			new NeoSongInfo(store, cache);
			new NeoSongTime(store, cache);

			const playerInfo: PlayerInfoData = {
				song: makeSong(`${server.baseUrl}/inactive-1.png`),
				isPlaying: true,
				muted: false,
				position: 10,
				volume: 50,
				repeat: "NONE",
				shuffle: false,
			};
			await ws.emit(DataTypes.PlayerInfo, playerInfo);

			const videoChanged: VideoChangedData = {
				song: makeSong(`${server.baseUrl}/inactive-2.png`, { isPaused: true }),
				position: 0,
			};
			await ws.emit(DataTypes.VideoChanged, videoChanged);

			assert.equal(readCalls, 0, "expected zero Jimp.read calls with zero active instances");
			assert.equal(server.requests.length, 0, "expected zero HTTP artwork fetches with zero active instances");
			assert.equal(apiGetCalls, 0, "expected zero ApiClient.get calls when Neo actions are inactive");
		} finally {
			ApiClient.get = origApiGet;
			await server.close();
		}
	});

	it("shares one fetch and one source decode across concurrent SongInfo (2x2), NeoSongInfo, and NeoSongTime updates", async () => {
		const server = await startImageServer();
		let readCalls = 0;
		const origApiGet = ApiClient.get;
		ApiClient.get = (async () => null) as any;

		const ws = new FakeWsClient();
		const store = new PlayerStateStore(ws as any);
		const cache = new ArtworkCache({
			readImage: async (url) => {
				readCalls++;
				return (await Jimp.read(url)) as any;
			},
		});

		const songInfo = new SongInfo(store, cache);
		const neoSongInfo = new NeoSongInfo(store, cache);
		const neoSongTime = new NeoSongTime(store, cache);

		const grid = [
			makeSongInfoEvent({ id: "k1", column: 0, row: 0, quadrant: "tl", gapComp: true }),
			makeSongInfoEvent({ id: "k2", column: 1, row: 0, quadrant: "tr", gapComp: true }),
			makeSongInfoEvent({ id: "k3", column: 0, row: 1, quadrant: "bl", gapComp: true }),
			makeSongInfoEvent({ id: "k4", column: 1, row: 1, quadrant: "br", gapComp: true }),
		];
		const neoInfoEv = makeNeoEvent("neo-info-1");
		const neoTimeEv = makeNeoEvent("neo-time-1");

		try {
			for (const item of grid) {
				await songInfo.onWillAppear(item.ev);
			}
			await neoSongInfo.onWillAppear(neoInfoEv.ev);
			await neoSongTime.onWillAppear(neoTimeEv.ev);

			const url = `${server.baseUrl}/shared-track.png`;
			await ws.emit(DataTypes.VideoChanged, {
				song: makeSong(url, { isPaused: false }),
				position: 0,
			});

			assert.equal(server.requests.length, 1, "expected exactly 1 HTTP request across all 6 active instances");
			assert.equal(readCalls, 1, "expected exactly 1 Jimp.read decode across all 6 active instances");

			for (const item of grid) {
				assert.equal(item.images.length, 1);
				assert.ok(item.images[0].startsWith("data:image/png;base64,"));
			}
			const lastNeoInfo = neoInfoEv.feedbacks.at(-1);
			const lastNeoTime = neoTimeEv.feedbacks.at(-1);
			assert.ok(lastNeoInfo.artwork.startsWith("data:image/png;base64,"));
			assert.equal(lastNeoInfo.artwork, lastNeoTime.artwork);
		} finally {
			for (const item of grid) {
				songInfo.onWillDisappear(item.ev);
			}
			neoSongInfo.onWillDisappear(neoInfoEv.ev);
			neoSongTime.onWillDisappear(neoTimeEv.ev);
			ApiClient.get = origApiGet;
			await server.close();
		}
	});

	it("reuses cached source image with zero extra network calls in SongInfo.onDidReceiveSettings", async () => {
		const server = await startImageServer();
		let readCalls = 0;

		const ws = new FakeWsClient();
		const store = new PlayerStateStore(ws as any);
		const cache = new ArtworkCache({
			readImage: async (url) => {
				readCalls++;
				return (await Jimp.read(url)) as any;
			},
		});

		const songInfo = new SongInfo(store, cache);
		const key = makeSongInfoEvent({ id: "k1", column: 0, row: 0, quadrant: "tl", gapComp: true });

		try {
			await songInfo.onWillAppear(key.ev);
			await ws.emit(DataTypes.VideoChanged, {
				song: makeSong(`${server.baseUrl}/settings-track.png`),
				position: 0,
			});

			assert.equal(server.requests.length, 1);
			assert.equal(readCalls, 1);
			assert.equal(key.images.length, 1);

			// Change quadrant and gapComp
			const updatedEv: any = {
				...key.ev,
				payload: {
					...key.ev.payload,
					settings: {
						...key.ev.payload.settings,
						quadrant: "br",
						gapComp: false,
					},
				},
			};
			await songInfo.onDidReceiveSettings(updatedEv);

			assert.equal(server.requests.length, 1, "expected zero extra HTTP requests on settings change");
			assert.equal(readCalls, 1, "expected zero extra Jimp.read decodes on settings change");
			assert.equal(key.images.length, 2);
			assert.notEqual(key.images[0], key.images[1], "new quadrant/gapComp should produce updated image");
		} finally {
			songInfo.onWillDisappear(key.ev);
			await server.close();
		}
	});

	it("hydrates previously inactive actions from shared cache (or on demand) during onWillAppear and preserves fallback icons", async () => {
		const failUrls = new Set<string>(["/broken.png"]);
		const server = await startImageServer({ failUrls });
		let readCalls = 0;
		const origApiGet = ApiClient.get;

		const ws = new FakeWsClient();
		const store = new PlayerStateStore(ws as any);
		const cache = new ArtworkCache({
			readImage: async (url) => {
				readCalls++;
				return (await Jimp.read(url)) as any;
			},
		});

		const songInfo = new SongInfo(store, cache);
		const neoSongInfo = new NeoSongInfo(store, cache);
		const neoSongTime = new NeoSongTime(store, cache);

		const key = makeSongInfoEvent({ id: "k1", column: 0, row: 0, quadrant: "full", gapComp: true });
		const neoInfoEv = makeNeoEvent("neo-info-1");
		const neoTimeEv = makeNeoEvent("neo-time-1");

		try {
			const trackUrl = `${server.baseUrl}/hydrate.png`;
			ApiClient.get = (async () => makeSong(trackUrl, { isPaused: false })) as any;

			// Track arrives while all three actions are inactive
			await ws.emit(DataTypes.PlayerInfo, {
				song: makeSong(trackUrl),
				isPlaying: true,
				muted: false,
				position: 5,
				volume: 50,
				repeat: "NONE",
				shuffle: false,
			});
			assert.equal(server.requests.length, 0);
			assert.equal(readCalls, 0);

			// SongInfo appears first -> fetches on demand (1 request)
			await songInfo.onWillAppear(key.ev);
			assert.equal(server.requests.length, 1);
			assert.equal(readCalls, 1);
			assert.ok(key.images[0].startsWith("data:image/png;base64,"));

			// NeoSongInfo and NeoSongTime appear later -> hydrate from shared cache (0 extra requests!)
			await neoSongInfo.onWillAppear(neoInfoEv.ev);
			await neoSongTime.onWillAppear(neoTimeEv.ev);
			assert.equal(server.requests.length, 1, "Neo actions should reuse cached source image on onWillAppear");
			assert.equal(readCalls, 1);
			assert.ok(neoInfoEv.feedbacks.at(-1).artwork.startsWith("data:image/png;base64,"));
			assert.ok(neoTimeEv.feedbacks.at(-1).artwork.startsWith("data:image/png;base64,"));

			// Broken URL falls back to default artwork icons and is not cached
			const brokenUrl = `${server.baseUrl}/broken.png`;
			await ws.emit(DataTypes.VideoChanged, {
				song: makeSong(brokenUrl, { isPaused: false }),
				position: 0,
			});
			assert.equal(key.images.at(-1), "imgs/plugin/category-icon");
			assert.equal(neoInfoEv.feedbacks.at(-1).artwork, "imgs/plugin/category-icon.png");
			assert.equal(neoTimeEv.feedbacks.at(-1).artwork, "imgs/plugin/category-icon.png");
			assert.equal(cache.has(brokenUrl), false);
		} finally {
			songInfo.onWillDisappear(key.ev);
			neoSongInfo.onWillDisappear(neoInfoEv.ev);
			neoSongTime.onWillDisappear(neoTimeEv.ev);
			ApiClient.get = origApiGet;
			await server.close();
		}
	});
});
