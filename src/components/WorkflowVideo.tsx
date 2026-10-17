import { useEffect, useRef, type VideoHTMLAttributes } from 'react';
import { studio } from '../core/store';

let activeVideo: HTMLVideoElement | null = null;

/** Workflow videos share the editor clock; only the last used preview controls it. */
export default function WorkflowVideo(props: VideoHTMLAttributes<HTMLVideoElement>) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current!;
    const projectId = studio.get().project.id;
    let pendingSeek: number | null = null;
    let updatingFromVideo = false;
    const blocked = () => {
      const s = studio.get();
      return s.exporting || s.phoneControl || !!s.preview || s.project.id !== projectId;
    };
    const activate = () => {
      if (blocked()) { video.pause(); return false; }
      if (activeVideo !== video) {
        const previous = activeVideo;
        activeVideo = video;
        previous?.pause();
      }
      return true;
    };
    const sync = () => {
      if (activeVideo !== video || updatingFromVideo) return;
      const s = studio.get();
      if (blocked()) {
        activeVideo = null; video.pause();
        studio.patch({ workflowPlaybackDuration: undefined });
        return;
      }
      const time = Math.min(s.time, Number.isFinite(video.duration) ? video.duration : s.time);
      if (video.readyState >= 1 && Math.abs(video.currentTime - time) > (s.playing ? .2 : .001)) {
        pendingSeek = time;
        video.currentTime = time;
      }
      if (s.playing && video.paused && time < video.duration) {
        void video.play().catch(() => {
          if (activeVideo === video) studio.patch({ playing: false });
        });
      } else if (!s.playing && !video.paused) video.pause();
    };
    const play = () => {
      // Unloaded history previews fire play before their duration is available.
      if (!Number.isFinite(video.duration) || video.duration <= 0) return;
      if (activeVideo === video && studio.get().playing) return;
      if (!activate()) return;
      // Native controls can change playback rate; the scene clock runs in seconds.
      video.playbackRate = 1;
      updatingFromVideo = true;
      studio.patch({ editingClip: null, workflowPlaybackDuration: video.duration });
      studio.seek(video.currentTime);
      studio.patch({ playing: true });
      updatingFromVideo = false;
      sync();
    };
    const pause = () => {
      if (activeVideo === video && video.paused && !video.ended && studio.get().playing) studio.patch({ playing: false });
    };
    const seek = () => {
      if (pendingSeek !== null && Math.abs(video.currentTime - pendingSeek) < .05) return;
      pendingSeek = null;
      if (!activate()) return;
      const playing = !video.paused;
      updatingFromVideo = true;
      studio.patch({ editingClip: null, workflowPlaybackDuration: video.duration });
      studio.seek(video.currentTime);
      studio.patch({ playing });
      updatingFromVideo = false;
      sync();
    };
    const seeked = () => { pendingSeek = null; };
    const ended = () => {
      if (activeVideo !== video) return;
      if (studio.get().loop) { studio.patch({ time: 0 }); sync(); }
      else studio.patch({ time: video.duration, playing: false });
    };
    const rateChange = () => { if (video.playbackRate !== 1) video.playbackRate = 1; };
    const metadata = () => { if (!video.paused) play(); };
    video.addEventListener('play', play);
    video.addEventListener('pause', pause);
    video.addEventListener('seeking', seek);
    video.addEventListener('seeked', seeked);
    video.addEventListener('ended', ended);
    video.addEventListener('ratechange', rateChange);
    video.addEventListener('loadedmetadata', metadata);
    const unsubscribe = studio.subscribe(sync);
    return () => {
      unsubscribe();
      video.removeEventListener('play', play);
      video.removeEventListener('pause', pause);
      video.removeEventListener('seeking', seek);
      video.removeEventListener('seeked', seeked);
      video.removeEventListener('ended', ended);
      video.removeEventListener('ratechange', rateChange);
      video.removeEventListener('loadedmetadata', metadata);
      if (activeVideo === video) {
        activeVideo = null;
        studio.patch({ playing: false, workflowPlaybackDuration: undefined });
        studio.seek(studio.get().time);
      }
      video.pause();
    };
  }, [props.src]);
  return <video {...props} ref={ref} controls playsInline />;
}
