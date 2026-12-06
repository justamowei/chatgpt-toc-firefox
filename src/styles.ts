export const styles = `
:host{all:initial;display:none;position:fixed;z-index:2147483000;right:14px;top:80px;color:#27272a;font:14px/1.5 system-ui,-apple-system,sans-serif;--bg:#ffffff;--surface:#f4f4f5;--border:#e4e4e7;--ink:#27272a;--accent:#6366f1;--muted:#71717a;color-scheme:light}
*{box-sizing:border-box}button,input{font:inherit}button{cursor:pointer;border:1px solid var(--border);background:var(--bg);color:var(--ink);border-radius:8px;padding:7px 10px}button:hover{background:var(--surface)}button:disabled{opacity:.5;cursor:default}button:focus-visible,input:focus-visible{outline:3px solid var(--accent);outline-offset:2px}[hidden]{display:none!important}
.shell{display:flex;align-items:flex-start;gap:8px}.rail{display:flex;flex-direction:column;align-items:center;background:var(--bg);border:1px solid var(--border);border-radius:14px;padding:6px;box-shadow:0 5px 24px #18181b14}.toggle{writing-mode:horizontal-tb;white-space:nowrap;letter-spacing:.04em;border:0;padding:8px 6px;font-weight:650}
.markers{max-height:50vh;overflow:auto;overscroll-behavior:contain;padding:3px 5px}
.mark-track{position:relative;--mark-size:14px;--mark-line:5px}
.mark-list{display:flex;flex-direction:column}
.mark{position:relative;width:24px;height:var(--mark-size);padding:0;background:none;border:0}
.mark::before,.mark-cursor{position:absolute;inset-inline:0;inset-block-start:calc((var(--mark-size) - var(--mark-line))/2);height:var(--mark-line);border-radius:999px;pointer-events:none}
.mark::before{content:'';background:var(--border)}
.mark:hover::before{background:var(--muted)}
.mark-cursor{background:var(--accent)}
@media(prefers-reduced-motion:no-preference){
  .mark-cursor{transition:transform .28s ease-out}
  .mark-motion{position:absolute;inset-block:0;inset-inline-start:-4px;width:2px;overflow:hidden;pointer-events:none}
  .markers[data-direction] .mark-motion::after{content:'';position:absolute;inset:0;background:linear-gradient(var(--accent),var(--accent)) top / 100% var(--mark-line) no-repeat;animation:mark-travel .9s linear infinite}
  .markers[data-direction=older] .mark-motion::after{animation-direction:reverse}
  .markers[data-waiting] .mark-motion::after{animation-play-state:paused}
  @keyframes mark-travel{from{transform:translateY(0);opacity:0}15%,85%{opacity:1}to{transform:translateY(calc(100% - var(--mark-line)));opacity:0}}
}
.panel{width:min(320px,calc(100vw - 80px));max-height:calc(100vh - 190px);display:flex;flex-direction:column;overflow:hidden;background:var(--bg);border:1px solid var(--border);border-radius:16px;box-shadow:0 8px 40px #18181b20;color:var(--ink)}header{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid var(--border)}h2{font-size:16px;margin:0;letter-spacing:.02em}.close{padding:3px 8px;border:0;font-size:17px}.search{padding:12px 14px 6px}label{display:block;color:var(--muted);font-size:12px;margin-bottom:5px}input{display:block;width:100%;padding:9px 10px;border:1px solid var(--border);background:var(--bg);border-radius:8px;color:var(--ink)}.scope{padding:4px 14px 10px;font-size:12px;color:var(--muted)}.list{list-style:none;margin:0;padding:4px 8px;overflow:auto;overscroll-behavior:contain;min-height:65px;max-height:42vh}.entry{display:block;text-align:left;width:100%;border:0;border-radius:8px;padding:10px;overflow-wrap:anywhere}.entry[aria-current=true]{background:var(--surface);box-shadow:inset 3px 0 var(--accent)}.empty{padding:14px 8px;color:var(--muted)}.status{margin:0;padding:10px 14px;color:var(--muted);font-size:12px;min-height:38px;border-top:1px solid var(--border)}footer{padding:6px 12px 12px;display:flex;flex-wrap:wrap;gap:6px}footer button{font-size:12px}.hint{padding:0 14px 12px;color:var(--muted);font-size:11px}.notice{color:var(--accent)}
:host([data-theme=dark]){--bg:#18181b;--surface:#27272a;--border:#3f3f46;--ink:#f4f4f5;--accent:#a5b4fc;--muted:#a1a1aa;color-scheme:dark}
.nav-progress{white-space:nowrap;background:var(--surface);color:var(--ink);border-radius:6px;padding:3px 5px;margin-bottom:3px;font-size:11px;font-weight:600}
.nav-progress:empty,.toggle[aria-expanded=true]+.nav-progress{display:none}
:host([data-navigation=loading]) .status{color:var(--ink)}
@media(prefers-color-scheme:dark){:host:not([data-theme=light]){--bg:#18181b;--surface:#27272a;--border:#3f3f46;--ink:#f4f4f5;--accent:#a5b4fc;--muted:#a1a1aa;color-scheme:dark}}
@media(max-width:600px){:host{right:8px;top:60px}.shell{gap:4px}.panel{width:calc(100vw - 96px);max-height:calc(100vh - 170px)}.list{max-height:35vh}}
@media(prefers-reduced-motion:no-preference){button{transition:background .12s ease}}
`;
