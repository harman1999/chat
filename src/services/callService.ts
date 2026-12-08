import { useCallStore } from "@/store/callStore";
import type { CallStream } from "@/store/callStore";
import { realtimeClient } from "./realtimeClient";
import { request } from "./http";

/** Of two people, the one whose id sorts later gives way when both start setting up a connection at once. */
export const isPolite = (me: string, peer: string) => me > peer;

/** A stream with sound is a person's camera and microphone; one with only pictures is a shared screen. */
export const streamKind = (stream: MediaStream): CallStream["kind"] => (stream.getAudioTracks().length > 0 ? "camera" : "screen");

interface Peer {
  id: string;
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  senders: Map<MediaStreamTrack, RTCRtpSender>;
}

type Signal = { type?: string; sdp?: string; candidate?: RTCIceCandidateInit | null };

const store = () => useCallStore.getState();

/**
 * Calls, between browsers: every participant connects to every other (a mesh, so a call holds up to
 * eight). The server only announces who is in a call and relays the small setup messages; sound and
 * pictures never pass through it. Setup follows the "perfect negotiation" pattern, so two people who
 * start at the same moment, or who add a screen to a running call, do not get in each other's way.
 */
class CallManager {
  private peers = new Map<string, Peer>();
  private iceServers: RTCIceServer[] = [];
  private me = "";
  private joined = false;

  /** Starts or joins the call in a channel. `video` also turns the camera on. */
  async join(channelId: string, userId: string, video: boolean): Promise<void> {
    if (store().status !== "idle") return;
    this.me = userId;
    store().patch({ channelId, status: "joining", error: null, isMuted: false, isCameraOn: false, streams: {} });
    try {
      const [config, local] = await Promise.all([
        request<{ iceServers: RTCIceServer[] }>("/calls/config"),
        this.getMedia(video),
      ]);
      this.iceServers = config.iceServers;
      if (store().status !== "joining" || store().channelId !== channelId) {
        local.getTracks().forEach((track) => track.stop()); // left while the browser was asking
        return;
      }
      store().patch({ local, isCameraOn: local.getVideoTracks().length > 0 });
      this.joined = false;
      realtimeClient.send("call.join", { channelId });
    } catch (error) {
      this.reset(this.describe(error));
    }
  }

  leave(): void {
    const channelId = store().channelId;
    if (channelId) realtimeClient.send("call.leave", { channelId });
    this.reset(null);
  }

  toggleMute(): void {
    const local = store().local;
    if (!local) return;
    const muted = !store().isMuted;
    local.getAudioTracks().forEach((track) => { track.enabled = !muted; });
    store().patch({ isMuted: muted });
  }

  async toggleCamera(): Promise<void> {
    const { local, isCameraOn } = store();
    if (!local) return;
    try {
      if (isCameraOn) {
        for (const track of local.getVideoTracks()) {
          this.peers.forEach((peer) => this.removeTrack(peer, track));
          track.stop();
          local.removeTrack(track);
        }
        store().patch({ isCameraOn: false, local: new MediaStream(local.getTracks()) });
      } else {
        const camera = await navigator.mediaDevices.getUserMedia({ video: true });
        const track = camera.getVideoTracks()[0];
        local.addTrack(track);
        this.peers.forEach((peer) => this.addTrack(peer, track, local));
        store().patch({ isCameraOn: true, local: new MediaStream(local.getTracks()) });
      }
    } catch (error) {
      store().patch({ error: this.describe(error) });
    }
  }

  async toggleScreen(): Promise<void> {
    const current = store().screen;
    if (current) return this.stopScreen();
    try {
      const screen = await navigator.mediaDevices.getDisplayMedia({ video: true });
      screen.getVideoTracks()[0].addEventListener("ended", () => void this.stopScreen());
      this.peers.forEach((peer) => screen.getTracks().forEach((track) => this.addTrack(peer, track, screen)));
      store().patch({ screen });
    } catch (error) {
      // Closing the picker is not an error worth showing.
      if ((error as DOMException)?.name !== "NotAllowedError") store().patch({ error: this.describe(error) });
    }
  }

  private async stopScreen(): Promise<void> {
    const screen = store().screen;
    if (!screen) return;
    screen.getTracks().forEach((track) => {
      this.peers.forEach((peer) => this.removeTrack(peer, track));
      track.stop();
    });
    store().patch({ screen: null });
  }

  /** `call.state`: who is in a channel's call now. */
  onState(payload: { channelId: string; participants: string[] }): void {
    store().setRoster(payload.channelId, payload.participants);
    const { channelId, status } = store();
    if (payload.channelId !== channelId || status === "idle") return;
    const inIt = payload.participants.includes(this.me);
    if (!inIt) {
      // Joined elsewhere or removed from the channel: this tab is no longer in the call. Not before our own join is announced.
      if (this.joined) this.reset("You are no longer in this call.");
      return;
    }
    const first = !this.joined;
    this.joined = true;
    if (first) store().patch({ status: "active" });
    // Whoever is already here waits to be called; the one who just arrived calls everyone.
    for (const id of payload.participants) if (id !== this.me && first && !this.peers.has(id)) this.connect(id);
    for (const id of [...this.peers.keys()]) if (!payload.participants.includes(id)) this.drop(id);
  }

  /** `call.signal`: a description or candidate from another participant. */
  async onSignal(payload: { channelId: string; from: string; data: Signal }): Promise<void> {
    if (store().status === "idle" || payload.channelId !== store().channelId || !this.joined) return;
    const peer = this.peers.get(payload.from) ?? this.connect(payload.from);
    const { pc } = peer;
    const data = payload.data;
    try {
      if (data.type === "offer" || data.type === "answer") {
        const collision = data.type === "offer" && (peer.makingOffer || pc.signalingState !== "stable");
        peer.ignoreOffer = !peer.polite && collision;
        if (peer.ignoreOffer) return;
        await pc.setRemoteDescription({ type: data.type, sdp: data.sdp });
        if (data.type === "offer") {
          await pc.setLocalDescription();
          this.signal(peer.id, pc.localDescription as RTCSessionDescription);
        }
      } else if ("candidate" in data) {
        try {
          await pc.addIceCandidate(data.candidate ?? undefined);
        } catch (error) {
          if (!peer.ignoreOffer) throw error;
        }
      }
    } catch (error) {
      console.error("[call] could not handle a signal:", String(error));
    }
  }

  onError(payload: { code: string }): void {
    const text = payload.code === "full" ? "This call is full." : payload.code === "already_in_call" ? "You are already in a call." : "You cannot join this call.";
    this.reset(text);
  }

  private connect(id: string): Peer {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const peer: Peer = { id, pc, polite: isPolite(this.me, id), makingOffer: false, ignoreOffer: false, senders: new Map() };
    this.peers.set(id, peer);
    store().patch({ peerCount: this.peers.size });

    pc.onicecandidate = ({ candidate }) => { if (candidate) this.signal(id, { candidate: candidate.toJSON() }); };
    pc.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        this.signal(id, pc.localDescription as RTCSessionDescription);
      } catch (error) {
        console.error("[call] could not make an offer:", String(error));
      } finally {
        peer.makingOffer = false;
      }
    };
    pc.ontrack = ({ streams, track }) => {
      const stream = streams[0];
      if (!stream) return;
      const publish = () => {
        const all = store().streams[id] ?? [];
        const next: CallStream = { stream, kind: streamKind(stream) };
        store().patch({ streams: { ...store().streams, [id]: [...all.filter((entry) => entry.stream.id !== stream.id), next] } });
      };
      publish();
      // A screen that stops sharing, or a camera turned off, removes its track: refresh or remove the tile.
      track.addEventListener("ended", publish);
      stream.addEventListener("removetrack", () => {
        const remaining = stream.getTracks().length;
        const all = (store().streams[id] ?? []).filter((entry) => entry.stream.id !== stream.id || remaining > 0);
        store().patch({ streams: { ...store().streams, [id]: remaining > 0 ? [...all.filter((entry) => entry.stream.id !== stream.id), { stream, kind: streamKind(stream) }] : all } });
      });
    };
    pc.onconnectionstatechange = () => { if (pc.connectionState === "failed") pc.restartIce(); };

    // What we are sending already: microphone, camera, and a screen if one is being shared.
    const { local, screen } = store();
    local?.getTracks().forEach((track) => this.addTrack(peer, track, local));
    screen?.getTracks().forEach((track) => this.addTrack(peer, track, screen));
    return peer;
  }

  private addTrack(peer: Peer, track: MediaStreamTrack, stream: MediaStream) {
    if (peer.senders.has(track)) return;
    peer.senders.set(track, peer.pc.addTrack(track, stream));
  }

  private removeTrack(peer: Peer, track: MediaStreamTrack) {
    const sender = peer.senders.get(track);
    if (!sender) return;
    try { peer.pc.removeTrack(sender); } catch { /* the connection is already closed */ }
    peer.senders.delete(track);
  }

  private drop(id: string) {
    this.peers.get(id)?.pc.close();
    this.peers.delete(id);
    store().patch({ peerCount: this.peers.size });
    const rest = { ...store().streams };
    delete rest[id];
    store().patch({ streams: rest });
  }

  private signal(to: string, data: unknown) {
    const channelId = store().channelId;
    if (channelId) realtimeClient.send("call.signal", { channelId, to, data });
  }

  private getMedia(video: boolean) {
    return navigator.mediaDevices.getUserMedia({ audio: true, video });
  }

  private describe(error: unknown): string {
    const name = (error as DOMException)?.name;
    if (name === "NotAllowedError") return "The browser did not allow the microphone or camera.";
    if (name === "NotFoundError") return "No microphone or camera was found.";
    return "The call could not start.";
  }

  /** Back to no call: closes connections and lets go of the microphone, camera and screen. */
  private reset(error: string | null) {
    this.peers.forEach((peer) => peer.pc.close());
    this.peers.clear();
    const { local, screen } = store();
    local?.getTracks().forEach((track) => track.stop());
    screen?.getTracks().forEach((track) => track.stop());
    this.joined = false;
    store().patch({ channelId: null, status: "idle", streams: {}, local: null, screen: null, isMuted: false, isCameraOn: false, peerCount: 0, error });
  }
}

export const callManager = new CallManager();

export const callService = {
  /** Who is in a channel's call (to show "Join" before anyone opens it). */
  async participants(channelId: string): Promise<string[]> {
    return (await request<{ participants: string[] }>(`/channels/${channelId}/call`)).participants;
  },
};
