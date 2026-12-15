import { expect, it, vi } from "vitest";
import { errorMessage } from "./errors";

it("summarizes timeouts and redacts stream credentials in diagnostics", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(
      errorMessage(
        new Error(
          'Post "http://own/add?uris=http%3A%2F%2Fhost%2Fstream%3Ftoken%3Dsecret": context deadline exceeded',
        ),
      ),
    ).toBe("requestTimeout");
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
    expect(errorMessage("x".repeat(2000))).toBe("errorDetails");
  } finally {
    log.mockRestore();
  }
});

it("localizes Remote Play errors and preserves protocol details", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(
      errorMessage(
        "Remote Play is disabled. Set HARMONIA_ENABLE_REMOTE_PLAY=true to enable it.",
      ),
    ).toBe("remotePlayUnavailable");
    expect(errorMessage("select one Remote Play output first")).toBe(
      "remotePlaySelectDevice",
    );
    expect(
      errorMessage(
        "selected Remote Play output is unavailable. Refresh devices",
      ),
    ).toBe("remotePlayDeviceUnavailable");
    expect(
      errorMessage(
        "Remote Play output requires pairing. Start pairing and enter its PIN",
      ),
    ).toBe("remotePlayPairDevice");
    const protocolError = "AirPlay 1 PIN pairing is not supported";
    expect(errorMessage(protocolError)).toBe(protocolError);
  } finally {
    log.mockRestore();
  }
});
