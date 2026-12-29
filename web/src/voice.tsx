import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Mic, Square, Volume2 } from "lucide-react";
import { ApiError, demoOnly } from "./api.ts";
import { toast } from "./ui.tsx";

const LONGEST = 60_000;
async function post(path: string, body: BodyInit, type: string): Promise<Response> {
  let r: Response;
  try { r = await fetch(`/api/voice/${path}`, { method: "POST", headers: { "content-type": type }, body }); } catch { throw new ApiError("I can't reach your Elf. Check your connection and try again.", 0); }
  if (!r.ok) { const j = await r.json().catch(() => ({})); if (j.demoOnly) demoOnly(); throw new ApiError(j.error ?? "Something went wrong.", r.status); }
  return r;
}

/** Records one question. The words go into the box to be checked, never straight to the Elf. */
export function MicButton({ onText, disabled }: { onText: (t: string) => void; disabled?: boolean }) {
  const [state, setState] = useState<"idle" | "recording" | "working">("idle"), rec = useRef<MediaRecorder | null>(null), gone = useRef(false), starting = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; const r = rec.current; if (r?.state === "recording") r.stop(); }; }, []);
  const start = async () => {
    if (starting.current) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") return toast("This browser can't record. Please type your question.", true);
    starting.current = true;
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const off = () => stream!.getTracks().forEach((t) => t.stop());
      if (gone.current) return off();
      const type = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"].find((t) => MediaRecorder.isTypeSupported(t)), r = new MediaRecorder(stream, type ? { mimeType: type } : {}), parts: Blob[] = [];
      const timer = setTimeout(() => { if (r.state === "recording") r.stop(); }, LONGEST);
      r.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
      r.onstop = async () => {
        clearTimeout(timer); off(); rec.current = null;
        if (gone.current) return;
        setState("working");
        try { const { text } = await (await post("transcribe", new Blob(parts), r.mimeType || "audio/webm")).json(); if (!gone.current) onText(text); }
        catch (e) { toast((e as Error).message, true); } finally { if (!gone.current) setState("idle"); }
      };
      rec.current = r; r.start(); setState("recording");
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop());
      const n = (e as Error).name;
      toast(n === "NotAllowedError" ? "I need permission to use the microphone. You can allow it in your browser's settings for this site." : n === "NotFoundError" ? "I can't find a microphone on this device." : "The microphone didn't start. Please type your question.", true);
    } finally { starting.current = false; }
  };
  const on = state === "recording", label = on ? "Stop recording" : state === "working" ? "Writing down what you said" : "Speak your question";
  return <button type="button" className="btn ghost mic" data-on={on} aria-label={label} title={label} disabled={disabled || state === "working"} onClick={() => on ? rec.current?.stop() : void start()}>
    {on ? <><Square size={16} aria-hidden /><span role="status">Listening</span></> : state === "working" ? <LoaderCircle size={18} className="spin" aria-hidden /> : <Mic size={18} aria-hidden />}</button>;
}

let playing: HTMLAudioElement | null = null;
export function ListenButton({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "loading" | "playing">("idle"), audio = useRef<HTMLAudioElement | null>(null), url = useRef("");
  useEffect(() => () => { audio.current?.pause(); if (url.current) URL.revokeObjectURL(url.current); url.current = ""; }, []);
  const play = async () => {
    const a = audio.current ??= new Audio();
    a.onpause = a.onended = () => setState("idle");
    try {
      if (!url.current) {
        a.load(); // Tells iPhones that a tap asked for this sound, because it arrives a moment later.
        setState("loading");
        url.current = URL.createObjectURL(await (await post("speak", JSON.stringify({ text }), "application/json")).blob());
        a.src = url.current;
      }
      if (playing !== a) playing?.pause();
      playing = a; a.currentTime = 0; await a.play(); setState("playing");
    } catch (e) { setState("idle"); if ((e as Error).name !== "AbortError") toast((e as Error).name === "NotAllowedError" ? "It's ready. Tap Listen again to hear it." : (e as Error).message, (e as Error).name !== "NotAllowedError"); }
  };
  return <button type="button" className="textbtn listen" disabled={state === "loading"} onClick={() => state === "playing" ? audio.current?.pause() : void play()}>
    {state === "playing" ? <Square size={14} aria-hidden /> : state === "loading" ? <LoaderCircle size={15} className="spin" aria-hidden /> : <Volume2 size={15} aria-hidden />}{state === "playing" ? "Stop" : state === "loading" ? "Getting it ready" : "Listen"}</button>;
}
