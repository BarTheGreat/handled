// The app tests use fixed dates (early October 2026). Pin "now" there, still ticking, so they don't go stale.
// Loaded by app.test.js, and preloaded into the server it starts (node -r).
const T0 = Number(process.env.TEST_NOW || 0);
if (T0 && !globalThis.__pinnedClock) {
  const RealDate = Date, start = RealDate.now();
  class PinnedDate extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(PinnedDate.now()); }
    static now() { return T0 + (RealDate.now() - start); }
  }
  globalThis.Date = PinnedDate; globalThis.__pinnedClock = true;
}
module.exports = globalThis.Date;
