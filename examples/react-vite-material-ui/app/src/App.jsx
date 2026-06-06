import { useEffect, useState } from "react";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import CssBaseline from "@mui/material/CssBaseline";
import AppBar from "@mui/material/AppBar";
import Toolbar from "@mui/material/Toolbar";
import Container from "@mui/material/Container";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import Paper from "@mui/material/Paper";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import Alert from "@mui/material/Alert";
import AlertTitle from "@mui/material/AlertTitle";
import Avatar from "@mui/material/Avatar";
import AvatarGroup from "@mui/material/AvatarGroup";
import Switch from "@mui/material/Switch";
import FormControlLabel from "@mui/material/FormControlLabel";
import Slider from "@mui/material/Slider";
import Checkbox from "@mui/material/Checkbox";
import TextField from "@mui/material/TextField";
import Rating from "@mui/material/Rating";
import LinearProgress from "@mui/material/LinearProgress";
import Tabs from "@mui/material/Tabs";
import Tab from "@mui/material/Tab";
import Accordion from "@mui/material/Accordion";
import AccordionSummary from "@mui/material/AccordionSummary";
import AccordionDetails from "@mui/material/AccordionDetails";
import Live from "./Live.jsx";

// A dark MUI theme so every component sits natively on the page; indigo/teal
// accents match the FlowFoundry palette.
const theme = createTheme({
  palette: {
    mode: "dark",
    primary: { main: "#818cf8" },
    secondary: { main: "#5eead4" },
    background: { default: "#06070d", paper: "#0c0f1a" },
  },
  shape: { borderRadius: 12 },
  typography: { fontFamily: '"Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif' },
});

const Chevron = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 9l6 6 6-6" />
  </svg>
);
const AVATAR_IMG =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='80' height='80'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0' stop-color='%23818cf8'/%3E%3Cstop offset='1' stop-color='%235eead4'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='80' height='80' fill='url(%23g)'/%3E%3C/svg%3E";

function Cell({ n, title, children }) {
  return (
    <Paper
      variant="outlined"
      sx={{ p: 2.5, borderRadius: 3, display: "flex", flexDirection: "column", gap: 2, bgcolor: "rgba(255,255,255,0.02)", borderColor: "rgba(255,255,255,0.09)" }}
    >
      <Stack direction="row" alignItems="center" justifyContent="space-between">
        <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 600 }}>{title}</Typography>
        <Chip label={n} size="small" variant="outlined" sx={{ height: 20 }} />
      </Stack>
      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.5, alignItems: "center", flexGrow: 1 }}>{children}</Box>
    </Paper>
  );
}

/* ── interactive demos that need state ──────────────────────────────────── */
function ProgressDemo() {
  const [v, setV] = useState(14);
  useEffect(() => {
    const t = setTimeout(() => setV(72), 400);
    return () => clearTimeout(t);
  }, []);
  return (
    <Box sx={{ width: "100%" }}>
      <Stack direction="row" justifyContent="space-between" sx={{ mb: 1 }}>
        <Typography variant="caption" color="text.secondary">Indexing</Typography>
        <Typography variant="caption" color="text.secondary">{v}%</Typography>
      </Stack>
      <LinearProgress variant="determinate" value={v} sx={{ height: 8, borderRadius: 5 }} />
    </Box>
  );
}
function TabsDemo() {
  const [t, setT] = useState(0);
  const body = ["Material UI components, on-device.", "MUI + Emotion — no native deps.", "Installed from npm, in the tab."];
  return (
    <Box sx={{ width: "100%" }}>
      <Tabs value={t} onChange={(_, v) => setT(v)} variant="fullWidth">
        <Tab label="Overview" />
        <Tab label="Stack" />
        <Tab label="Build" />
      </Tabs>
      <Typography variant="body2" sx={{ mt: 1.5, color: "text.secondary" }}>{body[t]}</Typography>
    </Box>
  );
}
function AccordionDemo() {
  return (
    <Accordion disableGutters defaultExpanded sx={{ width: "100%", bgcolor: "transparent", boxShadow: "none", "&:before": { display: "none" } }}>
      <AccordionSummary expandIcon={<Chevron />} sx={{ px: 0, minHeight: 0 }}>
        <Typography variant="body2" sx={{ fontWeight: 500 }}>What runs on-device?</Typography>
      </AccordionSummary>
      <AccordionDetails sx={{ px: 0 }}>
        <Typography variant="body2" color="text.secondary">Vite, esbuild and MUI's Emotion runtime — the whole toolchain, in your tab.</Typography>
      </AccordionDetails>
    </Accordion>
  );
}

export default function App() {
  const [stars, setStars] = useState(4);
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <Box
        sx={{
          minHeight: "100vh",
          background:
            "radial-gradient(900px 600px at 10% -10%, rgba(94,234,212,.14), transparent 60%)," +
            "radial-gradient(800px 640px at 90% 5%, rgba(129,140,248,.17), transparent 58%)," +
            "radial-gradient(700px 700px at 70% 110%, rgba(192,132,252,.12), transparent 60%)," +
            "linear-gradient(180deg, #0a0c16, #06070d)",
        }}
      >
        {/* ── header ───────────────────────────────────────────────────── */}
        <AppBar position="sticky" elevation={0} sx={{ bgcolor: "rgba(6,7,13,0.6)", backdropFilter: "blur(14px)", borderBottom: "1px solid rgba(255,255,255,0.08)" }}>
          <Container maxWidth="lg">
            <Toolbar disableGutters sx={{ gap: 1.5, minHeight: 60 }}>
              <Box sx={{ width: 34, height: 34, display: "grid", placeItems: "center", borderRadius: 2, background: "linear-gradient(135deg,#818cf8,#c084fc)", color: "#fff", fontWeight: 700 }}>M</Box>
              <Box>
                <Typography sx={{ fontWeight: 700, fontSize: 14, lineHeight: 1.1 }}>FlowFoundry</Typography>
                <Typography sx={{ fontSize: 10, letterSpacing: "0.2em", textTransform: "uppercase", color: "text.secondary" }}>Material UI</Typography>
              </Box>
              <Box sx={{ flexGrow: 1 }} />
              <Button color="inherit" size="small" sx={{ color: "text.secondary" }}>Sign in</Button>
              <Button variant="contained" size="small" disableElevation>Get started</Button>
            </Toolbar>
          </Container>
        </AppBar>

        <Container maxWidth="lg" sx={{ pb: 12 }}>
          {/* ── hero ───────────────────────────────────────────────────── */}
          <Box sx={{ pt: { xs: 8, sm: 12 } }}>
            <Box sx={{ mb: 2 }}><Live /></Box>
            <Typography variant="h2" sx={{ fontWeight: 800, lineHeight: 1.05, fontSize: { xs: 34, sm: 56 }, maxWidth: 820 }}>
              A Material UI page,{" "}
              <Box component="span" sx={{ background: "linear-gradient(90deg,#818cf8,#5eead4,#c084fc)", WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent" }}>
                compiled in your browser tab
              </Box>
            </Typography>
            <Typography sx={{ mt: 2.5, maxWidth: 620, color: "text.secondary", fontSize: 16 }}>
              Built entirely with <b>Material UI</b> (MUI + Emotion). No Tailwind, no Radix — just the MUI component library and its
              theming system, installed from npm and compiled on-device by FoundryNodeEngine.
            </Typography>
            <Stack direction="row" spacing={1} sx={{ mt: 3, flexWrap: "wrap", gap: 1 }}>
              {["Vite 7", "React 19", "Material UI", "Emotion", "dark theme", "HMR"].map((t) => (
                <Chip key={t} label={t} size="small" variant="outlined" />
              ))}
            </Stack>
          </Box>

          {/* ── showcase ───────────────────────────────────────────────── */}
          <Box sx={{ mt: 8 }}>
            <Typography variant="overline" sx={{ color: "primary.light", letterSpacing: "0.22em" }}>Components</Typography>
            <Typography variant="h4" sx={{ fontWeight: 700, mb: 0.5 }}>12 components · Material UI</Typography>
            <Typography sx={{ color: "text.secondary", mb: 3 }}>Real MUI components on a dark theme — buttons, inputs, feedback, navigation and data display.</Typography>

            <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr", md: "repeat(3, 1fr)" } }}>
              <Cell n="01" title="Button">
                <Button variant="contained" disableElevation>Contained</Button>
                <Button variant="outlined">Outlined</Button>
                <Button variant="text">Text</Button>
              </Cell>

              <Cell n="02" title="Chip">
                <Chip label="Default" />
                <Chip label="Primary" color="primary" />
                <Chip label="Success" color="success" variant="outlined" />
                <Chip label="Deletable" onDelete={() => {}} />
              </Cell>

              <Cell n="03" title="Alert">
                <Alert severity="info" sx={{ width: "100%" }}>
                  <AlertTitle>On-device</AlertTitle>
                  Compiled in your browser tab.
                </Alert>
              </Cell>

              <Cell n="04" title="Avatar">
                <AvatarGroup max={4}>
                  <Avatar src={AVATAR_IMG} alt="VA" />
                  <Avatar sx={{ bgcolor: "secondary.main", color: "#022" }}>JS</Avatar>
                  <Avatar sx={{ bgcolor: "primary.main", color: "#021" }}>KP</Avatar>
                  <Avatar>+6</Avatar>
                </AvatarGroup>
              </Cell>

              <Cell n="05" title="Switch">
                <FormControlLabel control={<Switch defaultChecked />} label="Auto-scale" />
              </Cell>

              <Cell n="06" title="Slider">
                <Slider defaultValue={40} aria-label="Throughput" sx={{ width: "100%" }} />
              </Cell>

              <Cell n="07" title="Checkbox">
                <FormControlLabel control={<Checkbox defaultChecked />} label="Deploy on push" />
              </Cell>

              <Cell n="08" title="TextField">
                <TextField label="Email" type="email" size="small" placeholder="you@edge.dev" fullWidth />
              </Cell>

              <Cell n="09" title="Rating">
                <Rating value={stars} onChange={(_, v) => setStars(v ?? 0)} />
              </Cell>

              <Cell n="10" title="Progress"><ProgressDemo /></Cell>
              <Cell n="11" title="Tabs"><TabsDemo /></Cell>
              <Cell n="12" title="Accordion"><AccordionDemo /></Cell>
            </Box>
          </Box>

          {/* ── footer ──────────────────────────────────────────────────── */}
          <Box sx={{ mt: 10, pt: 4, borderTop: "1px solid rgba(255,255,255,0.08)", textAlign: "center" }}>
            <Typography variant="caption" sx={{ color: "text.secondary" }}>
              12 Material UI components · built entirely with MUI + Emotion · rendered live on-device by FoundryNodeEngine
            </Typography>
          </Box>
        </Container>
      </Box>
    </ThemeProvider>
  );
}
