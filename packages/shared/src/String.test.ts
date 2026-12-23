import { describe, expect, it } from "vite-plus/test";

import { truncate } from "./String.ts";

describe("truncate", () => {
  it("cuts by Unicode code point so emoji stay whole", () => {
    expect(truncate("👍👍👍", 5)).toBe("👍👍👍");
    expect(truncate("👍👍👍👍", 3)).toBe("👍👍👍...");
  });

  it("drops whitespace at the cut before the ellipsis", () => {
    expect(truncate("hello world", 6)).toBe("hello...");
  });

  it("trims surrounding whitespace", () => {
    expect(truncate("   hello world   ")).toBe("hello world");
  });

  it("returns shorter strings unchanged", () => {
    expect(truncate("alpha", 10)).toBe("alpha");
  });

  it("truncates long strings and appends an ellipsis", () => {
    expect(truncate("abcdefghij", 5)).toBe("abcde...");
  });
});

describe("Unicode title boundaries", () => {
  it.each([
    "\u0D9A\u0DCA\u200D\u0DC2",
    "\u0D9A\u200D\u0DCA\u0DC2",
    "กำ".normalize("NFKC"),
    "ກຳ".normalize("NFKC"),
    "👩🏽‍💻",
    "🇺🇸",
    "e\u0301",
    "क्‍ष",
    "한",
  ])("keeps %s whole", (cluster) => {
    const length = Array.from(cluster).length;
    for (let cut = 1; cut < length; cut++) {
      expect(truncate("a" + cluster + "b", 1 + cut)).toBe("a...");
    }
    expect(truncate("a" + cluster + "b", length + 1)).toBe("a" + cluster + "...");
  });
  it("avoids cutting inside a CRLF or after a prepend character", () => {
    expect(truncate("a\r\nb", 2)).toBe("a...");
    expect(truncate("a\u0600b", 2)).toBe("a...");
  });
});
