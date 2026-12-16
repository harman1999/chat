"use client";

import { Mic, MicOff, MonitorUp, PhoneOff, Video, VideoOff } from "lucide-react";
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { useCurrentUser, useUserMap } from "@/hooks";
import { callManager } from "@/services";
import { useCallStore } from "@/store";
import { cn } from "@/lib/utils";

/** One picture (or, for someone with no camera, their name) with its sound. */
function Tile({ stream, label, muted = false, note }: { stream: MediaStream | null; label: string; muted?: boolean; note?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  const hasPicture = stream !== null && stream.getVideoTracks().length > 0;
  return (
    <figure className="relative aspect-video overflow-hidden rounded-md bg-surface-sunken" aria-label={label}>
      {/* The element always exists so a voice-only person's sound still plays. */}
      <video ref={ref} autoPlay playsInline muted={muted} className={cn("size-full object-cover", !hasPicture && "hidden")} />
      {!hasPicture && <div className="grid size-full place-items-center px-2 text-center text-xs text-fg-muted">{stream ? label : `${label} · connecting…`}</div>}
      <figcaption className="absolute bottom-1 left-1 rounded bg-black/60 px-1.5 py-0.5 text-2xs text-white">{label}{note ? ` · ${note}` : ""}</figcaption>
    </figure>
  );
}

/**
 * The call this tab is in: everyone's picture or name, and the controls. Voice, camera and screen sharing
 * are all the same call; a person with only a microphone shows as their name.
 */
export function CallDock() {
  const { status, channelId, rosters, streams, local, screen, isMuted, isCameraOn, error, peerCount } = useCallStore();
  const { data: me } = useCurrentUser();
  const users = useUserMap();
  if (status === "idle" && !error) return null;

  const nameOf = (id: string) => users[id]?.displayName ?? "Someone";
  const others = (channelId ? rosters[channelId] ?? [] : []).filter((id) => id !== me?.id);

  return (
    <aside aria-label="Call" data-peers={peerCount} className="fixed bottom-4 right-4 z-40 flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2 rounded-xl border border-border bg-surface-raised p-2 shadow-panel">
      {error && <p role="alert" className="rounded bg-danger/10 px-2 py-1 text-xs text-danger">{error}</p>}
      {status !== "idle" && (
        <>
          <div className="grid max-h-80 grid-cols-2 gap-2 overflow-y-auto">
            <Tile stream={local} label="You" muted />
            {screen && <Tile stream={screen} label="Your screen" muted />}
            {others.flatMap((id) => {
              const list = streams[id] ?? [];
              return list.length === 0
                ? [<Tile key={id} stream={null} label={nameOf(id)} />]
                : list.map((entry) => <Tile key={`${id}-${entry.stream.id}`} stream={entry.stream} label={nameOf(id)} note={entry.kind === "screen" ? "screen" : undefined} />);
            })}
          </div>
          <div className="flex items-center justify-center gap-1.5" role="toolbar" aria-label="Call controls">
            <Button variant={isMuted ? "danger" : "secondary"} size="icon-sm" aria-label={isMuted ? "Unmute" : "Mute"} aria-pressed={isMuted} onClick={() => callManager.toggleMute()}>
              {isMuted ? <MicOff /> : <Mic />}
            </Button>
            <Button variant="secondary" size="icon-sm" aria-label={isCameraOn ? "Turn camera off" : "Turn camera on"} aria-pressed={isCameraOn} onClick={() => void callManager.toggleCamera()}>
              {isCameraOn ? <Video /> : <VideoOff />}
            </Button>
            <Button variant="secondary" size="icon-sm" aria-label={screen ? "Stop sharing screen" : "Share screen"} aria-pressed={Boolean(screen)} onClick={() => void callManager.toggleScreen()}>
              <MonitorUp />
            </Button>
            <Button variant="danger" size="icon-sm" aria-label="Leave call" onClick={() => callManager.leave()}>
              <PhoneOff />
            </Button>
          </div>
        </>
      )}
      {status === "idle" && error && <Button size="sm" variant="secondary" onClick={() => useCallStore.getState().patch({ error: null })}>Dismiss</Button>}
    </aside>
  );
}
