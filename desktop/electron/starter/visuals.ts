// A small original pixel illustration, embedded so static previews need only a stylesheet.
export const landscape = `<svg viewBox="0 0 160 54" shape-rendering="crispEdges" aria-hidden="true">
        <defs>
          <path id="cloud" d="M0 5h4V2h5V0h8v2h4v3h6v3H0z" fill="#fffdf0"/>
          <g id="flower">
            <path d="M2 4h1v4H2zM0 5h2v2H0z" fill="#478267"/>
            <path d="M1 0h3v1h1v3H4v1H1V4H0V1h1z" fill="#fff8d9"/>
            <path d="M2 2h1v1H2z" fill="#f39349"/>
          </g>
          <path id="fir" d="M5 0h2v3h2v4h2v2H9v2h2v3h2v3H0v-3h2v-3h2V9H2V7h1V4h2z"/>
        </defs>
        <path fill="#bce5e7" d="M0 0h160v54H0z"/>
        <path fill="#ffe896" d="M122 5h8v2h3v3h2v8h-2v3h-3v2h-8v-2h-3v-3h-2v-8h2V7h3z"/>
        <use href="#cloud" x="12" y="8"/><use href="#cloud" x="41" y="15"/>
        <use href="#cloud" x="128" y="13"/>
        <path fill="#8fc6bc" d="M0 28h10v-3h10v3h9v3h18v-3h8v-3h7v-3h7v-3h7v3h15v4h18v-4h9v3h8v3h34v18H0z"/>
        <path fill="#72a889" d="M0 24h13v3h7v3h12v4h9v3h56v-4h17v-4h12v-3h11v-3h11v-3h12v25H0z"/>
        <g fill="#458573">
          <use href="#fir" x="16" y="21"/><use href="#fir" x="29" y="26"/>
          <use href="#fir" x="113" y="25"/><use href="#fir" x="132" y="22"/>
        </g>
        <g fill="#2e685a">
          <use href="#fir" transform="translate(-5 13) scale(1.6)"/>
          <use href="#fir" x="8" y="24"/><use href="#fir" transform="translate(142 14) scale(1.5)"/>
        </g>
        <path fill="#a9d17c" d="M0 34h21v3h16v3h56v-3h24v-2h22v-3h21v22H0z"/>
        <path fill="#7ab36c" d="M0 39h14v3h20v3h9v2h62v-3h15v-3h18v-2h22v15H0z"/>
        <path fill="#4f8a63" d="M60 46h41v2H60zM8 46h5v1H8zM35 49h5v1h-5zM104 50h5v1h-5zM145 45h5v1h-5z"/>
        <use href="#flower" x="18" y="39"/><use href="#flower" x="48" y="43"/>
        <use href="#flower" x="43" y="40"/><use href="#flower" x="118" y="42"/>
        <use href="#flower" x="134" y="37"/><use href="#flower" x="139" y="41"/>
        <g transform="translate(64 6)">
          <path fill="#264f43" d="M15 16V9h-4V7H8V4H6V1h8v2h2v2h2V3h2V1h3V0h5v6h-2v2h-3v2h-6v6z"/>
          <path fill="#90c456" d="M8 3h5v1h2v3h-3V6h-2V5H8zM18 8V6h2V4h3V2h3v3h-2v2h-2v1z"/>
          <path fill="#3f4436" d="M3 10h4v2h3v2h12v-2h3v-2h4v3h1v7h2v13h-2v4h-3v3H5v-3H2v-4H0V20h2v-7h1z"/>
          <path fill="#eb9457" d="M5 12h2v2h2v2h14v-2h2v-2h2v3h1v6h2v11h-2v4h-3v2H7v-2H4v-4H2V21h2v-6h1z"/>
          <path fill="#ffc171" d="M4 21h4v-3h16v3h4v7H4z"/>
          <path fill="#ffe8bc" d="M11 27h10v3h3v5h-2v3H10v-3H8v-5h3z"/>
          <path fill="#3f4436" d="M8 22h2v4H8zM22 22h2v4h-2zM14 27h4v1h-1v1h-2v-1h-1z"/>
          <path fill="#ed7c58" d="M5 27h5v2H5zM22 27h5v2h-5z"/>
          <path fill="#fff0c9" d="M6 35h5v3H6zM21 35h5v3h-5z"/>
        </g>
      </svg>`;

export const styles = `:root {
  --ink: #1d4339;
  --green: #21634e;
  --paper: #fffdf6;
  --soft: #e4efdf;
  --line: #d4dece;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: clamp(12px, 4vw, 36px);
  font: 15px/1.5 system-ui, sans-serif;
  color: var(--ink);
  background: radial-gradient(#c9d7c0 1px, transparent 1px) 0 0 / 16px 16px #eff4e8;
}
main {
  width: min(100%, 810px);
  display: grid;
  grid-template-columns: 1fr 1fr;
  background: var(--paper);
  border: 1px solid #b6c9ae;
  border-radius: 22px;
  box-shadow: 0 7px 0 #d1dec8;
  overflow: hidden;
}
h1, h2 { margin: 0; letter-spacing: -.035em; }
h1 { font-size: 24px; margin: 14px 0 12px; }
h2 { font-size: 21px; }
button, input { font: inherit; color: inherit; }
button {
  background: var(--soft);
  border: 0;
  font-weight: 600;
  border-radius: 10px;
  padding: 10px 17px;
  cursor: pointer;
}
button:enabled:hover { filter: brightness(.92); }
button:enabled:active { transform: translateY(1px); }
:disabled { cursor: default; opacity: 1; }
:focus-visible { outline: 3px solid #cf6e33; outline-offset: 2px; }
.clock {
  background: #f6f9ef;
  text-align: center;
  border-right: 1px solid var(--line);
  padding-bottom: 25px;
}
svg { display: block; width: 100%; }
.modes { display: inline-flex; background: var(--soft); padding: 3px; border-radius: 12px; }
.modes button { font-size: 14px; padding: 5px 16px; }
[aria-pressed="true"] { background: var(--paper); box-shadow: 0 1px 3px #24352424; }
[role="timer"] {
  font: 600 clamp(52px, 9vw, 76px) / 1.35 ui-monospace, monospace;
  font-variant-numeric: tabular-nums;
  letter-spacing: -.06em;
}
.controls, form, header, li, label { display: flex; align-items: center; gap: 10px; }
.controls { justify-content: center; }
#toggle, [type="submit"] { background: var(--green); color: white; }
#toggle { min-width: 115px; }
.plan { padding: clamp(20px, 4vw, 36px); align-self: center; }
header { justify-content: space-between; }
output { font: 600 13px ui-monospace, monospace; padding: 5px 9px; border-radius: 8px; background: var(--soft); }
ul { list-style: none; padding: 0; margin: 12px 0 20px; }
li { min-height: 52px; border-bottom: 1px solid var(--line); }
label { flex: 1; overflow-wrap: anywhere; padding: 9px 0; }
input[type="checkbox"] { flex: none; width: 18px; height: 18px; accent-color: var(--green); margin: 0; }
:checked + span { text-decoration: line-through; color: #61776b; }
li button { font-size: 20px; background: none; color: #587368; padding: 0 8px; }
li button:hover { background: var(--soft); }
#task { min-width: 0; flex: 1; padding: 10px; border-radius: 10px; border: 1px solid #b6c9ae; background: white; }
#note { font-size: 13px; color: #50695c; margin: 16px 0 0; min-height: 3em; }
@media (max-width: 660px) {
  main { grid-template-columns: minmax(0, 1fr); max-width: 410px; }
  .clock { border: 0; border-bottom: 1px solid var(--line); }
}
`;
