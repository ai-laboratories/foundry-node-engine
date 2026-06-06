import { useState } from "react";
import Stack from "@mui/material/Stack";
import Chip from "@mui/material/Chip";
import Button from "@mui/material/Button";

// HMR target. The "✎ Edit source live" button rewrites THIS file (not App.jsx),
// so the whole showcase stays mounted while just this badge hot-swaps — and the
// counter state below survives the swap, which is the react-refresh HMR proof.
export default function Live() {
  const [n, setN] = useState(0);
  return (
    <Stack direction="row" spacing={1.5} alignItems="center">
      <Chip color="secondary" variant="outlined" size="small" label="Live · edit me" />
      <Button size="small" variant="contained" onClick={() => setN((c) => c + 1)}>count is {n}</Button>
    </Stack>
  );
}
