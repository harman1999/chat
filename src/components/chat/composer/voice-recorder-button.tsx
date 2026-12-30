"use client";

import { Mic, Square, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** The container `MediaRecorder` actually produces, in the order a browser is asked for one. */
const PREFERRED_MIME_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  return PREFERRED_MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
}

function extensionFor(mimeType: string): string {
  if (mimeType.includes("mp4")) return "m4a";
  if (mimeType.includes("ogg")) return "ogg";
  return "webm";
}

function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * A voice message: hold the mic button, or click it, to record; click it again (or Stop) to attach
 * what was said, as a regular audio attachment — the same upload pipeline as picking a file, so
 * scanning, size limits and storage are all unchanged. Needs `MediaRecorder` and a microphone the
 * person allows; where that is missing, the button does not appear at all rather than fail when pressed.
 */
export function VoiceRecorderButton({
  onRecorded,
  disabled,
}: {
  onRecorded: (file: File) => void;
  disabled?: boolean;
}) {
  const [isRecording, setIsRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const discardRef = useRef(false);

  const stopTracks = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
  }, []);

  // The mic indicator in the browser chrome must go away when the composer does mid-recording.
  useEffect(() => stopTracks, [stopTracks]);

  const start = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      toast.error("Voice messages need microphone access, which this browser does not offer here.");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      toast.error("Microphone access was not given", { description: "Allow it in the browser's site settings to record a voice message." });
      return;
    }

    const mimeType = pickMimeType();
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    streamRef.current = stream;
    recorderRef.current = recorder;
    chunksRef.current = [];
    discardRef.current = false;

    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunksRef.current.push(event.data);
    };
    recorder.onstop = () => {
      stopTracks();
      recorderRef.current = null;
      if (!discardRef.current && chunksRef.current.length > 0) {
        const type = recorder.mimeType || "audio/webm";
        const blob = new Blob(chunksRef.current, { type });
        onRecorded(new File([blob], `voice-message.${extensionFor(type)}`, { type }));
      }
      chunksRef.current = [];
    };

    recorder.start();
    setElapsed(0);
    setIsRecording(true);
    timerRef.current = setInterval(() => setElapsed((current) => current + 1), 1000);
  }, [onRecorded, stopTracks]);

  const stop = useCallback((discard: boolean) => {
    discardRef.current = discard;
    setIsRecording(false);
    recorderRef.current?.stop();
  }, []);

  if (!isRecording) {
    return (
      <Hint label="Record a voice message">
        <Button type="button" variant="ghost" size="icon-sm" disabled={disabled} onClick={() => void start()} aria-label="Record a voice message">
          <Mic />
        </Button>
      </Hint>
    );
  }

  return (
    <div className="flex items-center gap-1.5 rounded-md border border-border bg-surface-subtle px-2 py-1">
      <span className={cn("size-2 shrink-0 rounded-full bg-danger", "animate-pulse")} aria-hidden />
      <span className="min-w-[2.5rem] text-xs tabular-nums text-fg-muted" role="status">
        {formatElapsed(elapsed)}
      </span>
      <Hint label="Discard">
        <Button type="button" variant="ghost" size="icon-sm" onClick={() => stop(true)} aria-label="Discard the recording">
          <Trash2 />
        </Button>
      </Hint>
      <Hint label="Stop and attach">
        <Button type="button" variant="ghost" size="icon-sm" onClick={() => stop(false)} aria-label="Stop recording and attach it">
          <Square />
        </Button>
      </Hint>
    </div>
  );
}
