/**
 * Hear the room under the music while the timeline plays: one <audio> per room recording, held to the playhead by
 * lib/roomFollow.ts. Both sounds leave by the same output, so no output delay is taken off.
 */
import { useEffect, useRef } from "react";
import { api } from "../api/client";
import type { MasterClock } from "../lib/clock";
import type { FollowerVideo } from "../lib/playback";
import { RoomFollower } from "../lib/roomFollow";
import { toRecording } from "../lib/syncMap";
import type { PlacedSound } from "../lib/useRoomSound";

/** under the music, loud enough to hear an echo */
const VOLUME = 0.5;

const adapter = (el: HTMLAudioElement): FollowerVideo => ({
  get currentTime() {
    return el.currentTime;
  },
  set currentTime(t) {
    el.currentTime = t;
  },
  get playbackRate() {
    return el.playbackRate;
  },
  set playbackRate(r) {
    el.playbackRate = r;
  },
  get paused() {
    return el.paused;
  },
  get seeking() {
    return el.seeking;
  },
  play: () => void el.play()?.catch(() => {}),
  pause: () => el.pause(),
});

export default function RoomAudition({ projectId, sounds, clock, playing }: { projectId: string; sounds: PlacedSound[]; clock: MasterClock; playing: boolean }) {
  const els = useRef(new Map<string, HTMLAudioElement>());
  useEffect(() => {
    if (!playing) {
      // stopped: read ahead from the playhead, so Play starts with both
      for (const s of sounds) {
        const el = els.current.get(s.recId);
        const at = toRecording(s.sync, clock.currentTime);
        if (el && at >= 0 && at <= s.duration) el.currentTime = at;
      }
      return;
    }
    const followers = sounds.flatMap((s) => {
      const el = els.current.get(s.recId);
      if (!el) return [];
      el.volume = VOLUME;
      el.preservesPitch = false; // a plain change of speed: keeping the pitch would delay the sound
      return [new RoomFollower(adapter(el), s.sync, s.duration)];
    });
    let raf = 0;
    const tick = () => {
      for (const f of followers) f.tick(clock.currentTime, clock.paused);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      for (const f of followers) f.tick(clock.currentTime, true);
    };
  }, [clock, playing, sounds]);
  return (
    <>
      {sounds.map((s) => (
        <audio
          key={s.key}
          data-room={s.recId}
          ref={(el) => {
            if (!el) return;
            const map = els.current;
            map.set(s.recId, el);
            return () => {
              el.pause();
              if (map.get(s.recId) === el) map.delete(s.recId);
            };
          }}
          src={`${api.proxyUrl(projectId, s.recId)}?v=${encodeURIComponent(s.key)}`}
          preload="auto"
        />
      ))}
    </>
  );
}
