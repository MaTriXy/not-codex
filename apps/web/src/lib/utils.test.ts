import { describe, assert, it } from "vite-plus/test";
import { isMacOsDesktop, isWindowsPlatform } from "./utils";

describe("isWindowsPlatform", () => {
  it("matches Windows platform identifiers", () => {
    assert.isTrue(isWindowsPlatform("Win32"));
    assert.isTrue(isWindowsPlatform("Windows"));
    assert.isTrue(isWindowsPlatform("windows_nt"));
  });

  it("does not match darwin", () => {
    assert.isFalse(isWindowsPlatform("darwin"));
  });
});

describe("isMacOsDesktop", () => {
  it("excludes iPadOS, which can report a Mac platform", () => {
    assert.isTrue(isMacOsDesktop({ platform: "MacIntel", maxTouchPoints: 0 }));
    assert.isFalse(isMacOsDesktop({ platform: "MacIntel", maxTouchPoints: 5 }));
    assert.isFalse(isMacOsDesktop({ platform: "iPhone", maxTouchPoints: 5 }));
    assert.isFalse(isMacOsDesktop({ platform: "Linux x86_64", maxTouchPoints: 0 }));
  });
});
