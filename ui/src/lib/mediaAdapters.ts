/** The page's <video> and <audio> elements as the playback controller and the master clock see them. */
import type { AudioLike } from "./clock";
import type { FollowerVideo } from "./playback";

// One adapter per element: the controller compares followers by element identity.
const adapters = new WeakMap<HTMLVideoElement, FollowerVideo>();

/**
 * A follower <video> as the controller sees it. play() is fire-and-forget: a play interrupted by a
 * pause or a seek rejects, and the next tick simply asks again.
 */
export function mediaAdapter(el: HTMLVideoElement): FollowerVideo {
  let a = adapters.get(el);
  if (!a) {
    a = {
      get currentTime() {
        return el.currentTime;
      },
      set currentTime(v: number) {
        el.currentTime = v;
      },
      get playbackRate() {
        return el.playbackRate;
      },
      set playbackRate(v: number) {
        el.playbackRate = v;
      },
      get paused() {
        return el.paused;
      },
      get seeking() {
        return el.seeking;
      },
      play: () => void el.play()?.catch(() => {}),
      pause: () => el.pause(),
      // its own files' players have none: a landed seek counts there
      ...(typeof el.requestVideoFrameCallback === "function" && { nextPicture: (done: () => void) => void el.requestVideoFrameCallback(() => done()) }),
    };
    adapters.set(el, a);
  }
  return a;
}

/** The master <audio> as the clock sees it: play() hands back its promise, so a refusal is reported. */
export function audioAdapter(el: HTMLAudioElement): AudioLike {
  return {
    get currentTime() {
      return el.currentTime;
    },
    set currentTime(v: number) {
      el.currentTime = v;
    },
    get paused() {
      return el.paused;
    },
    get ended() {
      return el.ended;
    },
    get duration() {
      return el.duration;
    },
    play: () => el.play(),
    pause: () => el.pause(),
  };
}

/**
 * Stop a media element downloading once it leaves the page. Checked a moment later, and only if it really left:
 * React's StrictMode (the dev server) detaches every ref once and attaches it again to the same element, and
 * dropping `src` then left every picture blank in dev.
 */
export function release(el: HTMLMediaElement) {
  queueMicrotask(() => {
    if (el.isConnected) return;
    el.pause();
    el.removeAttribute("src");
    el.load();
  });
}
