import { mount } from "svelte";
import App from "./App.svelte";

// Svelte 5 mounts via `mount(Component, { target })` (the old `new App({ target })`
// class API is gone).
mount(App, { target: document.getElementById("app") });
