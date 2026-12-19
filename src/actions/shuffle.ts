import {action, KeyDownEvent, SingletonAction, WillAppearEvent, WillDisappearEvent} from "@elgato/streamdeck";
import {ApiClient} from "../common/api-client";
import {Endpoints} from "../common/endpoints";
import {PlayerStateChangeEvent, PlayerStateStore} from "../common/player-state-store";
import {findInstance, findInstanceIndex} from "../common/utils";

/**
 * Shuffle queue
 */
@action({ UUID: "com.kimjammer.youtube-music-controller.shuffle" })
export class Shuffle extends SingletonAction<ShuffleSettings> {
	private instances: Instance[] = [];

	constructor(private readonly store: PlayerStateStore) {
		super();
		this.store.subscribe(this.onStateChange.bind(this));
	}

	override async onWillAppear(ev: WillAppearEvent<ShuffleSettings>): Promise<void> {
		//Add current instance to list
		let instance: Instance = {
			ev: ev,
		};
		this.instances.push(instance);
		this.store.registerVisibleInstance(ev.action.id, ["shuffle"]);

		const state = this.store.getState();
		if (state.shuffle !== null) {
			await this.updateImage(state.shuffle);
			return;
		}

		try {
			const shuffleMode = await this.store.ensureShuffleState();
			if (shuffleMode !== null) {
				await this.updateImage(shuffleMode);
			}
		} catch {
			// Ignore transient fetch failures on appear
		}
	}

	override onWillDisappear(ev: WillDisappearEvent<ShuffleSettings>): void {
		this.store.unregisterVisibleInstance(ev.action.id);

		let instance = findInstance(this.instances, ev) as Instance;
		let instanceIndex = findInstanceIndex(this.instances, ev);

		if (instance && instanceIndex != null && instanceIndex >= 0) {
			this.instances.splice(instanceIndex, 1);
			return;
		}

		this.instances = this.instances.filter((item) => item.ev.action.id !== ev.action.id);
	}

	override async onKeyDown(ev: KeyDownEvent<ShuffleSettings>): Promise<void> {
		try {
			await ApiClient.post(Endpoints.Shuffle);
		} catch (error) {
			await ev.action.showAlert();
		}
	}

	private async onStateChange(event: PlayerStateChangeEvent): Promise<void> {
		if (event.reason === "player-info" || event.reason === "shuffle-changed") {
			if (event.state.shuffle !== null) {
				await this.updateImage(event.state.shuffle);
			}
		}
	}

	private async updateImage(state: boolean) {
		for (let instance of this.instances) {
			if (!instance.ev.action.isKey()) continue;
			if (state) {
				await instance.ev.action.setImage("imgs/actions/shuffle/shuffle");
			} else {
				await instance.ev.action.setImage("imgs/actions/shuffle/shuffle-off");
			}
		}
	}
}

/**
 * Settings for {@link Shuffle}.
 */
type ShuffleSettings = {
};

type Instance = {
	ev: WillAppearEvent<ShuffleSettings>;
}