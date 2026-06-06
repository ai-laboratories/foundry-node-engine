import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
// No CSS import — MUI styles via Emotion at runtime, and <CssBaseline> (in App)
// provides the baseline reset + the dark background.
createRoot(document.getElementById("root")).render(<App />);
