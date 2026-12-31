// Loaded into the demo server: moves its clock by the milliseconds in the file DEMO_CLOCK, so that
// a few minutes of work look like two days.
import * as NodeFS from "node:fs";

const file = process.env.DEMO_CLOCK;
if (file) {
  const RealDate = Date;
  const now = RealDate.now.bind(RealDate);
  let offset = 0;
  const read = () => {
    offset = Number(NodeFS.readFileSync(file, "utf8")) || 0;
  };
  read();
  setInterval(read, 50).unref();
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(now() + offset);
      else super(...args);
    }
    static now() {
      return now() + offset;
    }
  };
}
