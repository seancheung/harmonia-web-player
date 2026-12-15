// Keep diagnostic URLs out of the UI and redact credentials before logging.
export function errorMessage(error: unknown): string {
  const message =
    error instanceof Error ? error.message : String(error || "error");
  const detail = message.replace(
    /(token(?:=|%3D))[^&\s",]*(?=&|\s|"|,|$)/gi,
    "$1[redacted]",
  );
  console.error("[Harmonia]", detail);
  if (/^duplicate track:/.test(message)) return "playlistDuplicateTracks";
  if (/^Remote Play is disabled\b/i.test(message))
    return "remotePlayUnavailable";
  if (/^(?:select|only) one Remote Play output\b/i.test(message))
    return "remotePlaySelectDevice";
  if (/^selected Remote Play output is unavailable\b/i.test(message))
    return "remotePlayDeviceUnavailable";
  if (/^Remote Play output requires pairing\b/i.test(message))
    return "remotePlayPairDevice";
  if (/deadline exceeded|timeout|timed out/i.test(message))
    return "requestTimeout";
  if (message.length > 180 || /https?:\/\//i.test(message))
    return "errorDetails";
  return message;
}
