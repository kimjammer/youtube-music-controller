import streamDeck, {
	action,
	DidReceiveSettingsEvent,
	KeyDownEvent,
	SingletonAction,
	WillAppearEvent,
	WillDisappearEvent,
} from "@elgato/streamdeck";
import {ApiClient} from "../common/api-client";
import {Endpoints} from "../common/endpoints";
import {ArtworkCache, artworkCache as sharedArtworkCache} from "../common/artwork-cache";
import {WsClient} from "../common/ws-client";
import {DataTypes, PlayerInfoData, VideoChangedData} from "../common/api-types";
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
	private readonly artworkCache: ArtworkCache;

	constructor(wsClient: WsClient, artworkCache: ArtworkCache = sharedArtworkCache) {
		super();
		this.artworkCache = artworkCache;
		wsClient.subscribe(DataTypes.PlayerInfo, this.onPlayerInfo.bind(this));
		wsClient.subscribe(DataTypes.VideoChanged, this.onVideoChanged.bind(this));
	}

	override async onWillAppear(ev: WillAppearEvent<SongInfoSettings>): Promise<void> {
		//Add current instance to list
		let instance: Instance = {
			ev: ev,
			scrollingInterval: setInterval(this.updateTitle.bind(this), 1000/ev.payload.settings.scrollSpeed, ev),
			scrollIndices: [0, 0, 0],
		}
		this.instances.push(instance);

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
		if (ev.payload.settings.gapComp === undefined) {
			let newSettings = ev.payload.settings;
			newSettings.gapComp = true;
			await ev.action.setSettings(newSettings);
		}

		if (this.crrImageURL !== "") {
			await this.updateImage(ev);
		}
	}

	override onWillDisappear(ev: WillDisappearEvent<SongInfoSettings>): void {
		let instance = findInstance(this.instances, ev) as Instance;
		let instanceIndex = findInstanceIndex(this.instances, ev);

		if (!instance || instanceIndex == null) return;

		//Remove instance from list
		this.instances.splice(instanceIndex, 1);

		clearInterval(instance.scrollingInterval);
		instance.scrollingInterval = undefined;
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

	private async onPlayerInfo(data: PlayerInfoData): Promise<void> {
		if (data.song) {
			this.crrImageURL = data.song.imageSrc ?? "";
			this.title = data.song.title;
			this.artist = data.song.artist;
			this.album = data.song.album ?? "";
		} else {
			this.crrImageURL = "";
			this.title = "";
			this.artist = "";
			this.album = "";
		}
		if (this.instances.length === 0) return;
		await this.updateAllImages();
	}

	private async onVideoChanged(data: VideoChangedData): Promise<void> {
		this.crrImageURL = data.song.imageSrc ?? "";
		this.title = data.song.title;
		this.artist = data.song.artist;
		this.album = data.song.album ?? "";
		if (this.instances.length === 0) return;
		await this.updateAllImages();
	}

	private async updateAllImages(): Promise<void> {
		const keyInstances = this.instances.filter((instance) => instance.ev.action.isKey());
		if (keyInstances.length === 0) return;

		await Promise.all(keyInstances.map((instance) => this.updateImage(instance.ev)));
	}

	private async updateImage(ev: WillAppearEvent<SongInfoSettings> | DidReceiveSettingsEvent<SongInfoSettings>) {
		if (!ev.action.isKey()) return;
		const targetUrl = this.crrImageURL;
		if (targetUrl === "") {
			await ev.action.setImage("imgs/plugin/category-icon");
			return;
		}

		try {
			const rendered = await this.artworkCache.getSongInfoImage(
				targetUrl,
				ev.payload.settings.quadrant,
				ev.payload.settings.gapComp
			);
			if (this.crrImageURL !== targetUrl) return;
			await ev.action.setImage(rendered);
		} catch {
			if (this.crrImageURL !== targetUrl) return;
			await ev.action.setImage("imgs/plugin/category-icon");
		}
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