// Builds the browser demo: the real app and the real server in one page, with demo/world.js standing in for the
// phone network. Run after changing public/index.html or server.js:  node demo/build.js  ->  demo/dist/
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, ".."), out = path.join(__dirname, "dist");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const inline = (js) => js.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");

const server = `function runServer(require, process, Buffer, fetch, setInterval, console, __dirname) {\n${read("server.js")}\n}`;
const bar = `<div id="demoBar"><span><b id="demoHint" role="status"></b><small>Demo: pretend offices, no real call.</small></span><button id="demoReset" type="button">Start over</button></div>`;
const css = `<style>#demoBar{display:flex;gap:12px;align-items:center;justify-content:space-between;padding:10px 16px;background:#0B7A84;color:#fff;font:500 14px/1.4 -apple-system,system-ui,sans-serif;min-height:72px;position:sticky;top:0;z-index:1;margin:0 calc(50% - min(50vw,300px)) 8px}\n.sheet{max-height:calc(100% - 96px)!important}\n#demoBar b,#demoBar small{display:block}#demoBar small{opacity:.85;font-size:12.5px}
#demoBar button{flex:none;font:600 13px -apple-system,system-ui,sans-serif;color:#fff;background:rgba(255,255,255,.18);border:0;border-radius:14px;padding:8px 12px;cursor:pointer}</style>`;

let page = read("public/index.html");
const swap = (a, b) => { if (!page.includes(a)) throw new Error("Not found in public/index.html: " + a); page = page.replace(a, () => b); };
swap(`<link rel="manifest" href="/manifest.webmanifest" />\n`, "");
swap("<title>Handled</title>", `<title>Handled demo: an AI on the line for your healthcare calls</title>
<meta name="description" content="Try Handled with a pretend insurer. No real call is made.">
<link rel="canonical" href="https://barmerin.com/work/handled/">${css}`);
page = page.replace(/<body([^>]*)>/, (m) => `${m}\n${bar}\n<script>${inline(server)}</script>\n<script>${inline(read("demo/world.js"))}</script>`);
page = page.replace(/(href|src)="\/(?!\/)/g, '$1="./');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, "index.html"), page);
for (const f of ["apple-touch-icon.png", "icon-192.png"]) fs.copyFileSync(path.join(root, "public", f), path.join(out, f));
console.log("demo/dist/index.html", Math.round(page.length / 1024) + " KB");
