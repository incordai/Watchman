// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { formatBytes, formatLatencyUs } from "./inmetricClient";

describe("inmetricClient formatting helpers", () => {
  it("formats microsecond, millisecond, and second latencies cleanly", () => {
    expect(formatLatencyUs(0)).toBe("0 µs");
    expect(formatLatencyUs(22)).toBe("22 µs");
    expect(formatLatencyUs(12_500)).toBe("12.5 ms");
    expect(formatLatencyUs(3_060_000)).toBe("3.06 s");
  });

  it("formats SQLite storage sizes cleanly", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(48 * 1024)).toBe("48.0 KB");
    expect(formatBytes(2.5 * 1024 * 1024)).toBe("2.50 MB");
  });
});
