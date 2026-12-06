// Preloaded into the server under test: each SIGUSR2 moves Date.now() forward 61 seconds.
const realNow = Date.now;
let offset = 0;
Date.now = () => realNow() + offset;
process.on("SIGUSR2", () => { offset += 61 * 1000; });
