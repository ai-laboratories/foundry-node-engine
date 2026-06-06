<script>
  import Live from "./Live.svelte";
  import Stat from "./Stat.svelte";

  // Svelte 5 runes: $state for reactive locals, $derived for computed values.
  let count = $state(0);
  let speed = $state(40);
  let auto = $state(true);

  let todos = $state([
    { text: "Boot the engine", done: true },
    { text: "Install Svelte from npm", done: true },
    { text: "Compile .svelte on-device", done: false },
  ]);
  let draft = $state("");
  let remaining = $derived(todos.filter((t) => !t.done).length);

  function addTodo() {
    const text = draft.trim();
    if (!text) return;
    todos.push({ text, done: false }); // Svelte 5 deep reactivity — push just works
    draft = "";
  }

  const stats = [
    { label: "Components", value: "3", delta: "live" },
    { label: "Compiler", value: "100% JS", delta: "on-device" },
    { label: "Reactivity", value: "$state", delta: "runes · v5" },
  ];
</script>

<header>
  <div class="brand">
    <span class="mark">S</span>
    <div>
      <div class="name">FlowFoundry</div>
      <div class="kicker">Svelte 5 · Vite</div>
    </div>
  </div>
  <nav>
    <a href="#docs">Docs</a>
    <a href="#runes">Runes</a>
    <a href="#pricing">Pricing</a>
  </nav>
  <button class="cta">Get started</button>
</header>

<main>
  <section class="hero">
    <div class="badge"><Live /></div>
    <h1>A Svelte app, <span class="grad">compiled in your browser tab</span></h1>
    <p class="sub">
      Built with <b>Svelte 5</b> — runes, bindings and scoped styles. The Svelte compiler is
      100% JavaScript, so Vite + the <code>vite-plugin-svelte</code> transform run entirely on-device,
      installed from npm by FoundryNodeEngine.
    </p>
    <div class="tags">
      {#each ["Vite 7", "Svelte 5", "$state runes", "scoped CSS", "HMR"] as t}
        <span class="tag">{t}</span>
      {/each}
    </div>
  </section>

  <section class="stats">
    {#each stats as s}
      <Stat label={s.label} value={s.value} delta={s.delta} />
    {/each}
  </section>

  <section class="grid">
    <!-- counter ($state) -->
    <div class="card">
      <div class="card-h">Counter · <code>$state</code></div>
      <div class="row">
        <button class="btn" onclick={() => count++}>count is {count}</button>
        <button class="btn ghost" onclick={() => (count = 0)}>reset</button>
      </div>
    </div>

    <!-- slider (two-way bind:value + $derived) -->
    <div class="card">
      <div class="card-h">Binding · <code>bind:value</code></div>
      <input class="range" type="range" min="0" max="100" bind:value={speed} />
      <div class="muted">throughput <b>{speed}</b>/s · {speed > 66 ? "🔥 fast" : speed > 33 ? "steady" : "idle"}</div>
    </div>

    <!-- toggle ($state boolean + {#if}) -->
    <div class="card">
      <div class="card-h">Toggle · <code>{`{#if}`}</code></div>
      <button class="switch" class:on={auto} onclick={() => (auto = !auto)} aria-pressed={auto} aria-label="Toggle auto-scale">
        <span class="knob"></span>
      </button>
      <div class="muted">auto-scale is {#if auto}<b style="color:#5eead4">on</b>{:else}<b>off</b>{/if}</div>
    </div>

    <!-- reactive list ({#each} + deep reactivity + $derived) -->
    <div class="card wide">
      <div class="card-h">Reactive list · <code>{`{#each}`}</code> · {remaining} left</div>
      <form class="row" onsubmit={(e) => { e.preventDefault(); addTodo(); }}>
        <input class="text" placeholder="Add a task…" bind:value={draft} />
        <button class="btn" type="submit">Add</button>
      </form>
      <ul class="todos">
        {#each todos as todo, i}
          <li class:done={todo.done}>
            <label>
              <input type="checkbox" bind:checked={todo.done} />
              <span>{todo.text}</span>
            </label>
            <button class="x" onclick={() => todos.splice(i, 1)} aria-label="remove">×</button>
          </li>
        {/each}
      </ul>
    </div>
  </section>

  <footer>
    Built with Svelte 5 + Vite · compiled live on-device by <b>FoundryNodeEngine</b>
  </footer>
</main>

<style>
  :global(body) { margin: 0; }
  header, main { max-width: 980px; margin: 0 auto; padding: 0 24px; }
  header { display: flex; align-items: center; gap: 14px; padding-top: 18px; padding-bottom: 18px; }
  .brand { display: flex; align-items: center; gap: 10px; }
  .mark { width: 34px; height: 34px; display: grid; place-items: center; border-radius: 10px; background: linear-gradient(135deg, #ff5722, #ff8a50); color: #fff; font-weight: 800; box-shadow: 0 8px 20px -8px rgba(255, 87, 34, 0.7); }
  .name { font-weight: 700; font-size: 14px; color: #fff; }
  .kicker { font-size: 10px; letter-spacing: 0.2em; text-transform: uppercase; color: #93a0b8; }
  nav { display: flex; gap: 4px; margin-left: 18px; }
  nav a { color: #cbd5e1; text-decoration: none; font-size: 14px; padding: 6px 11px; border-radius: 8px; }
  nav a:hover { background: rgba(255, 255, 255, 0.06); color: #fff; }
  header .cta { margin-left: auto; border: 0; border-radius: 10px; padding: 9px 15px; font-weight: 600; font-size: 13px; color: #fff; cursor: pointer; background: #ff5722; box-shadow: 0 10px 24px -10px rgba(255, 87, 34, 0.7); }
  header .cta:hover { background: #ff6a3c; }

  .hero { padding: 48px 0 8px; }
  .badge { margin-bottom: 16px; }
  h1 { font-size: clamp(34px, 5vw, 56px); line-height: 1.04; letter-spacing: -0.02em; color: #fff; margin: 0; max-width: 760px; }
  .grad { background: linear-gradient(90deg, #ff8a50, #5eead4, #818cf8); -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent; }
  .sub { margin: 18px 0 0; max-width: 620px; color: #93a0b8; font-size: 16px; line-height: 1.6; }
  code { font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 0.86em; background: rgba(255, 255, 255, 0.08); padding: 1px 6px; border-radius: 5px; color: #e9eef7; }
  .tags { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 22px; }
  .tag { font-size: 12px; color: #cbd5e1; border: 1px solid rgba(255, 255, 255, 0.1); background: rgba(255, 255, 255, 0.05); border-radius: 999px; padding: 4px 11px; }

  .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; margin-top: 44px; }

  .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px; margin-top: 16px; }
  .card { border: 1px solid rgba(255, 255, 255, 0.09); background: rgba(255, 255, 255, 0.03); border-radius: 18px; padding: 20px; }
  .card.wide { grid-column: 1 / -1; }
  .card-h { font-size: 13px; color: #93a0b8; margin-bottom: 14px; }
  .row { display: flex; gap: 10px; align-items: center; }

  .btn { border: 0; border-radius: 11px; padding: 10px 16px; font: inherit; font-size: 14px; font-weight: 600; color: #fff; cursor: pointer; background: #6366f1; box-shadow: 0 10px 24px -12px rgba(99, 102, 241, 0.8); }
  .btn:hover { background: #818cf8; }
  .btn.ghost { background: rgba(255, 255, 255, 0.06); box-shadow: none; }
  .btn.ghost:hover { background: rgba(255, 255, 255, 0.12); }

  .range { width: 100%; accent-color: #818cf8; }
  .muted { color: #93a0b8; font-size: 13px; margin-top: 10px; }
  .muted b { color: #e9eef7; }

  .switch { position: relative; width: 46px; height: 26px; border-radius: 999px; border: 0; background: #475569; cursor: pointer; transition: background 0.2s; }
  .switch.on { background: #6366f1; }
  .knob { position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 50%; background: #fff; transition: left 0.2s; }
  .switch.on .knob { left: 23px; }

  .text { flex: 1; border: 1px solid rgba(255, 255, 255, 0.12); background: rgba(0, 0, 0, 0.25); color: #e9eef7; border-radius: 10px; padding: 9px 12px; font: inherit; font-size: 14px; outline: none; }
  .text:focus { border-color: rgba(129, 140, 248, 0.6); }
  .todos { list-style: none; margin: 14px 0 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  .todos li { display: flex; align-items: center; justify-content: space-between; padding: 8px 10px; border-radius: 10px; background: rgba(255, 255, 255, 0.03); }
  .todos label { display: flex; align-items: center; gap: 10px; color: #e9eef7; font-size: 14px; cursor: pointer; }
  .todos input[type="checkbox"] { accent-color: #5eead4; width: 16px; height: 16px; }
  .todos li.done span { text-decoration: line-through; color: #64748b; }
  .x { border: 0; background: transparent; color: #64748b; font-size: 18px; line-height: 1; cursor: pointer; padding: 2px 6px; border-radius: 6px; }
  .x:hover { background: rgba(255, 255, 255, 0.08); color: #fb7185; }

  footer { margin: 56px 0 40px; padding-top: 24px; border-top: 1px solid rgba(255, 255, 255, 0.08); text-align: center; color: #5d6a83; font-size: 12px; }
  footer b { color: #93a0b8; }

  @media (max-width: 720px) {
    .stats { grid-template-columns: 1fr; }
    .grid { grid-template-columns: 1fr; }
  }
</style>
