import {
	action,
	DidReceiveSettingsEvent,
	KeyDownEvent,
	SingletonAction,
	WillAppearEvent,
	WillDisappearEvent,
} from "@elgato/streamdeck";
import {ApiClient} from "../common/api-client";
import {Endpoints} from "../common/endpoints";
import {Jimp} from "jimp";
import {PlayerStateChangeEvent, PlayerStateStore} from "../common/player-state-store";
import {findInstance, findInstanceIndex} from "../common/utils";

/**
 * Display info about current song
 */
@action({ UUID: "com.kimjammer.youtube-music-controller.song-info" })
export class SongInfo extends SingletonAction<SongInfoSettings> {
	private crrImageURL: string = "";
	private title: string = "";
	private artist: string = "";
	private album: string = "";

	private instances: Instance[] = [];

	constructor(private readonly store: PlayerStateStore) {
		super();
		this.store.subscribe(this.onStateChange.bind(this));
	}

	override async onWillAppear(ev: WillAppearEvent<SongInfoSettings>): Promise<void> {
		//Add current instance to list
		let instance: Instance = {
			ev: ev,
			scrollingInterval: setInterval(this.updateTitle.bind(this), 1000/(ev.payload.settings.scrollSpeed || 5), ev),
			scrollIndices: [0, 0, 0],
		};
		this.instances.push(instance);
		this.store.registerVisibleInstance(ev.action.id, ["song"]);

		//Initialize empty settings to default values
		if (!ev.payload.settings.shownText) {
			let newSettings = ev.payload.settings;
			newSettings.shownText = [];
			await ev.action.setSettings(newSettings);
		}
		if (!ev.payload.settings.scrollSpeed ||
			ev.payload.settings.scrollSpeed < 1 ||
			ev.payload.settings.scrollSpeed > 10) {
			let newSettings = ev.payload.settings;
			newSettings.scrollSpeed = 5;
			await ev.action.setSettings(newSettings);
		}
		if (!ev.payload.settings.quadrant) {
			let newSettings = ev.payload.settings;
			newSettings.quadrant = "full";
			await ev.action.setSettings(newSettings);
		}
		if (!ev.payload.settings.gapComp) {
			let newSettings = ev.payload.settings;
			newSettings.gapComp = true;
			await ev.action.setSettings(newSettings);
		}

		// Render cached song state immediately if available
		const state = this.store.getState();
		if (state.song) {
			this.crrImageURL = state.song.imageSrc ?? "";
			this.title = state.song.title;
			this.artist = state.song.artist;
			this.album = state.song.album ?? "";
			if (this.crrImageURL !== "") {
				await this.updateImage(ev);
			} else if (ev.action.isKey()) {
				await ev.action.setImage("imgs/plugin/category-icon");
			}
		}
	}

	override onWillDisappear(ev: WillDisappearEvent<SongInfoSettings>): void {
		this.store.unregisterVisibleInstance(ev.action.id);

		let instance = findInstance(this.instances, ev) as Instance;
		let instanceIndex = findInstanceIndex(this.instances, ev);

		if (instance && instanceIndex != null && instanceIndex >= 0) {
			this.instances.splice(instanceIndex, 1);
			clearInterval(instance.scrollingInterval);
			instance.scrollingInterval = undefined;
			return;
		}

		const fallback = this.instances.find((item) => item.ev.action.id === ev.action.id);
		if (fallback) {
			clearInterval(fallback.scrollingInterval);
			fallback.scrollingInterval = undefined;
			this.instances = this.instances.filter((item) => item.ev.action.id !== ev.action.id);
		}
	}

	override async onKeyDown(ev: KeyDownEvent<SongInfoSettings>): Promise<void> {
		try {
			await ApiClient.post(Endpoints.TogglePlay);
		} catch (error) {
			await ev.action.showAlert();
		}
	}

	override async onDidReceiveSettings(ev: DidReceiveSettingsEvent<SongInfoSettings>): Promise<void> {
		//Find instance
		let instance = findInstance(this.instances, ev) as Instance;

		if (!instance) {
			return;
		}

		//Update settings
		instance.ev.payload.settings = ev.payload.settings;

		clearInterval(instance.scrollingInterval);
		instance.scrollingInterval = setInterval(this.updateTitle.bind(this), 1000/instance.ev.payload.settings.scrollSpeed, ev);
		await this.updateImage(ev);
	}

	private async onStateChange(event: PlayerStateChangeEvent): Promise<void> {
		if (event.reason !== "player-info" && event.reason !== "video-changed") {
			return;
		}

		if (event.state.song) {
			this.crrImageURL = event.state.song.imageSrc ?? "";
			this.title = event.state.song.title;
			this.artist = event.state.song.artist;
			this.album = event.state.song.album ?? "";
		} else {
			this.crrImageURL = "";
			this.title = "";
			this.artist = "";
			this.album = "";
		}

		for (let instance of this.instances) {
			if (!instance.ev.action.isKey()) continue;
			if (this.crrImageURL !== "") {
				await this.updateImage(instance.ev);
			} else {
				await instance.ev.action.setImage("imgs/plugin/category-icon");
			}
		}
	}

	private async updateImage(ev: WillAppearEvent<SongInfoSettings> | DidReceiveSettingsEvent<SongInfoSettings>) {
		if (!ev.action.isKey() || !this.crrImageURL) return;
		let gap = ev.payload.settings.gapComp ? 32: 0;
		let albumImage = await Jimp.read(this.crrImageURL);
		let processed = albumImage.scaleToFit({w: 288+gap, h:288+gap});

		//Crop image to quadrant
		if (ev.payload.settings.quadrant == "tl") {
			processed = albumImage.crop({x: 0, y: 0, w: albumImage.width/2 - gap/2, h: albumImage.height/2 - gap/2});
		} else if (ev.payload.settings.quadrant == "tr") {
			processed = albumImage.crop({x: albumImage.width/2 + gap/2, y: 0, w: albumImage.width/2 - gap/2, h: albumImage.height/2 - gap/2});
		} else if (ev.payload.settings.quadrant == "bl") {
			processed = albumImage.crop({x: 0, y: albumImage.height/2 + gap/2, w: albumImage.width/2 - gap/2, h: albumImage.height/2 - gap/2});
		} else if (ev.payload.settings.quadrant == "br") {
			processed = albumImage.crop({x: albumImage.width/2 + gap/2, y: albumImage.height/2 + gap/2, w: albumImage.width/2 - gap/2, h: albumImage.height/2 - gap/2});
		} else {
			processed = albumImage.crop({x: 0, y: 0, w: albumImage.width, h: albumImage.height});
		}

		await ev.action.setImage(await processed.getBase64("image/png"));
	}

	//Scroll position of title, artist, album
	private async updateTitle(ev: WillAppearEvent<SongInfoSettings> | DidReceiveSettingsEvent<SongInfoSettings>): Promise<void> {
		if (!ev.action.isKey()) return;
		let instance = findInstance(this.instances, ev) as Instance;
		if (!instance) return;

		let text = "";
		let numShown = 0;
		if (ev.payload.settings.shownText.includes("title")) {
			text += this.transformText(this.title, 0, instance);
			numShown++;
		}
		if (ev.payload.settings.shownText.includes("artist")) {
			if (numShown > 0) {
				text += "\n";
			}
			text += this.transformText(this.artist, 1, instance);
		}
		if (ev.payload.settings.shownText.includes("album")) {
			if (numShown > 0) {
				text += "\n";
			}
			text += this.transformText(this.album, 2, instance);
		}
		await ev.action.setTitle(text);
	}

	public transformText(text: string | undefined, indexId: number, instance: Instance): string {
		if (typeof text != "string") return "";

		let output = "";
		//Check if title needs to be scrolled
		if (text.length < 6) {
			return text;
		}

		//Get substring and pad
		if (instance.scrollIndices[indexId] < text.length) {
			output = text.substring(instance.scrollIndices[indexId], instance.scrollIndices[indexId] + 6).padEnd(6, " ");
		} else {
			output = text.substring(0, instance.scrollIndices[indexId] - text.length).padStart(6, " ");
		}

		//Increment index
		if (instance.scrollIndices[indexId] >= text.length + 5) {
			instance.scrollIndices[indexId] = 0;
		} else {
			instance.scrollIndices[indexId]++;
		}

		return output;
	}
}

/**
 * Settings for {@link SongInfo}.
 */
type SongInfoSettings = {
	shownText: string[];
	scrollSpeed: number;
	quadrant: string;
	gapComp: boolean;
};

type Instance = {
	ev: WillAppearEvent<SongInfoSettings>;
	scrollingInterval: NodeJS.Timeout | undefined;
	scrollIndices: number[];
}