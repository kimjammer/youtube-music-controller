import streamDeck from "@elgato/streamdeck";

import {TogglePlay} from "./actions/toggle-play";
import {Next} from "./actions/next";
import {Previous} from "./actions/previous";
import {SongInfo} from "./actions/song-info";
import {Shuffle} from "./actions/shuffle";
import {ToggleMute} from "./actions/toggle-mute";
import {Repeat} from "./actions/repeat";
import {Like} from "./actions/like";
import {Dislike} from "./actions/dislike";
import {WsClient} from "./common/ws-client";
import {PlayerStateStore} from "./common/player-state-store";
import {VolumeUp} from "./actions/volume-up";
import {VolumeDown} from "./actions/volume-down";
import {NeoSongInfo} from "./actions/neo-song-info";
import {NeoSongTime} from "./actions/neo-song-time";

streamDeck.logger.setLevel("debug");

const wsClient = new WsClient();
const playerStateStore = new PlayerStateStore(wsClient);

// Register actions
streamDeck.actions.registerAction(new Next());
streamDeck.actions.registerAction(new Previous());
streamDeck.actions.registerAction(new Like());
streamDeck.actions.registerAction(new Dislike());
streamDeck.actions.registerAction(new Shuffle(playerStateStore));
streamDeck.actions.registerAction(new Repeat(playerStateStore));
streamDeck.actions.registerAction(new SongInfo(playerStateStore));
streamDeck.actions.registerAction(new ToggleMute(playerStateStore));
streamDeck.actions.registerAction(new TogglePlay(playerStateStore));
streamDeck.actions.registerAction(new VolumeUp(playerStateStore));
streamDeck.actions.registerAction(new VolumeDown(playerStateStore));
streamDeck.actions.registerAction(new NeoSongInfo(playerStateStore));
streamDeck.actions.registerAction(new NeoSongTime(playerStateStore));

// Connect to the Stream Deck.
await streamDeck.connect();

// Load cached GlobalSettings once and subscribe to reactive updates
await playerStateStore.initialize();

// Connect to WebSocket
await wsClient.connect();