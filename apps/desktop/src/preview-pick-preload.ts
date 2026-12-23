import "./preview/PickPreload.ts";

// Only the host closes a preview tab. Sign-in popups use a separate window without this preload.
window.close = () => {};
