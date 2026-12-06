import { useEffect, useState } from "react";
import { mediaURL, type Track } from "./model";
import type { Playback } from "./player";

interface AudioInfo {
  trackId: string;
  revision: string;
  output: {
    codec: string;
    bitDepth?: number;
    sampleRate?: number;
    bitrate?: number;
  };
}

function formatAudio({
  codec,
  bitDepth,
  sampleRate,
  bitrate,
}: AudioInfo["output"]) {
  const format = codec.startsWith("pcm_") ? "PCM" : codec.toUpperCase();
  const parts = [];
  if (bitDepth && bitDepth > 0) parts.push(`${bitDepth}-bit`);
  if (sampleRate && sampleRate > 0) parts.push(`${sampleRate / 1000} kHz`);
  if (bitrate && bitrate > 0) parts.push(`${Math.round(bitrate / 1000)} kbps`);
  return [format, parts.join(" / ")].filter(Boolean).join(" · ");
}

export function PlaybackAudioInfo({
  track,
  remote,
  parameters,
}: {
  track: Track;
  remote: boolean;
  parameters?: Playback["audioParameters"];
}) {
  const [result, setResult] = useState<{ url: string; label: string }>();
  const { id, revision } = track;
  const url =
    track.missing || (remote && !parameters)
      ? ""
      : mediaURL(
          track,
          "audio-info",
          remote && parameters
            ? {
                output: "airplay",
                ruleSet: parameters.ruleSet,
                gain: parameters.gain,
                preamp: String(parameters.preamp),
                protect: String(parameters.protect),
              }
            : {},
        );
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    void fetch(url, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const info: AudioInfo = await response.json();
        if (
          !controller.signal.aborted &&
          info.trackId === id &&
          info.revision === revision
        )
          setResult({ url, label: formatAudio(info.output) });
      })
      .catch(() => {}); // Output metadata is optional.
    return () => controller.abort();
  }, [url, id, revision]);
  const label = result?.url === url ? result.label : "";
  return (
    <p
      className="now-playing-audio"
      title={label || undefined}
      aria-hidden={!label}
    >
      {label}
    </p>
  );
}
