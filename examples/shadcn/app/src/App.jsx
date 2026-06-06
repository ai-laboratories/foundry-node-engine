import * as React from "react";
import { Button } from "./components/ui/button.jsx";
import { Badge } from "./components/ui/badge.jsx";
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from "./components/ui/card.jsx";
import { Alert, AlertTitle, AlertDescription } from "./components/ui/alert.jsx";
import { Input } from "./components/ui/input.jsx";
import { Textarea } from "./components/ui/textarea.jsx";
import { Label } from "./components/ui/label.jsx";
import { Separator } from "./components/ui/separator.jsx";
import { Skeleton } from "./components/ui/skeleton.jsx";
import { Avatar, AvatarFallback } from "./components/ui/avatar.jsx";
import { Progress } from "./components/ui/progress.jsx";
import { Switch } from "./components/ui/switch.jsx";
import { Checkbox } from "./components/ui/checkbox.jsx";
import { Slider } from "./components/ui/slider.jsx";
import { Tooltip, TooltipProvider } from "./components/ui/tooltip.jsx";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "./components/ui/tabs.jsx";
import { Accordion, AccordionItem, AccordionTrigger, AccordionContent } from "./components/ui/accordion.jsx";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "./components/ui/table.jsx";
import { Dialog, DialogTrigger, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogClose } from "./components/ui/dialog.jsx";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from "./components/ui/dropdown-menu.jsx";

const Icon = ({ d, className = "size-4" }) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    {Array.isArray(d) ? d.map((p, i) => <path key={i} d={p} />) : <path d={d} />}
  </svg>
);
const I = {
  spark: "M12 3l1.9 5.3L19 10l-5.1 1.7L12 17l-1.9-5.3L5 10l5.1-1.7L12 3z",
  bolt: "M13 2L3 14h7l-1 8 10-12h-7l1-8z",
  check: "M5 12l5 5L20 6",
  arrow: "M5 12h14M13 6l6 6-6 6",
  dots: "M5 12h.01M12 12h.01M19 12h.01",
  chevron: "M6 9l6 6 6-6",
  trend: "M3 17l6-6 4 4 7-7",
  trash: ["M3 6h18", "M8 6V4h8v2", "M19 6l-1 14H6L5 6"],
  copy: ["M9 9h10v10H9z", "M5 15V5h10"],
  alert: ["M12 9v4", "M12 17h.01", "M10.3 3.9L2 18a2 2 0 001.7 3h16.6a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z"],
};

function BrandBar() {
  return (
    <header className="sticky top-0 z-40 glass border-b border-border">
      <div className="mx-auto flex max-w-6xl items-center gap-3 px-5 py-3">
        <div className="grid size-8 place-items-center rounded-lg bg-primary/15 text-primary">
          <Icon d={I.spark} className="size-5" />
        </div>
        <div className="leading-tight">
          <div className="text-sm font-bold tracking-tight text-gradient">FlowFoundry</div>
          <div className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">UI Kit · shadcn/ui + Tailwind</div>
        </div>
        <Badge variant="outline" className="ml-1 hidden sm:inline-flex">DIAMS</Badge>
        <div className="flex-1" />
        <Tooltip content="Built with class-variance-authority">
          <Badge variant="secondary" className="hidden gap-1.5 md:inline-flex"><Icon d={I.bolt} className="size-3" /> on-device</Badge>
        </Tooltip>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="gap-1.5">Menu <Icon d={I.chevron} className="size-3.5" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>AI Laboratories</DropdownMenuLabel>
            <DropdownMenuItem><Icon d={I.copy} /> Documentation</DropdownMenuItem>
            <DropdownMenuItem><Icon d={I.spark} /> Components</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem><Icon d={I.arrow} /> FlowFoundry Hub</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}

const NODES = [
  { id: "ff-hub-01", role: "Orchestrator", status: "active", load: 72, who: "VA" },
  { id: "ff-local-04", role: "Edge worker", status: "active", load: 41, who: "RN" },
  { id: "ff-local-07", role: "Edge worker", status: "idle", load: 8, who: "ML" },
  { id: "ff-hub-02", role: "Scheduler", status: "degraded", load: 93, who: "KP" },
];
const statusVariant = { active: "success", idle: "secondary", degraded: "warning" };

export default function App() {
  const [progress, setProgress] = React.useState(13);
  const [vol, setVol] = React.useState(60);
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    const t = setInterval(() => setProgress((p) => (p >= 100 ? 18 : p + 11)), 1200);
    return () => clearInterval(t);
  }, []);

  return (
    <TooltipProvider delayDuration={150}>
    <div className="relative z-10 min-h-screen">
      <BrandBar />

      <main className="mx-auto max-w-6xl px-5 pb-20 pt-10">
        {/* hero */}
        <section className="mb-10">
          <div className="mb-3 inline-flex items-center gap-2 text-xs uppercase tracking-widest text-muted-foreground">
            <span className="h-px w-6 bg-primary" /> shadcn/ui · Radix · CVA · Tailwind
          </div>
          <h1 className="max-w-3xl text-4xl font-extrabold leading-[1.05] tracking-tight sm:text-5xl">
            A real component kit, <span className="text-gradient">built in your browser tab</span>
          </h1>
          <p className="mt-4 max-w-2xl text-base text-muted-foreground">
            Every element below is the genuine shadcn/ui stack — class-variance-authority variants, a Radix
            Slot button, and Tailwind's token-driven theming — compiled on-device by FoundryNodeEngine. No backend.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Button className="gap-2">Get started <Icon d={I.arrow} /></Button>
            <Dialog>
              <DialogTrigger asChild><Button variant="outline">Open a dialog</Button></DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Deploy to FlowFoundry</DialogTitle>
                  <DialogDescription>This modal, its overlay, focus and Escape-to-close are all driven by the kit — rendered live in the iframe.</DialogDescription>
                </DialogHeader>
                <div className="space-y-3 py-2">
                  <div className="space-y-1.5"><Label>Deployment name</Label><Input placeholder="diams-prod-eu" /></div>
                  <div className="flex items-center gap-2"><Checkbox defaultChecked id="agree" /><Label htmlFor="agree" className="text-muted-foreground">I understand this runs on-device</Label></div>
                </div>
                <DialogFooter>
                  <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
                  <DialogClose asChild><Button>Deploy</Button></DialogClose>
                </DialogFooter>
              </DialogContent>
            </Dialog>
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Avatar className="size-7 ring-2 ring-background"><AvatarFallback className="bg-primary/20 text-xs text-primary">VA</AvatarFallback></Avatar>
              <span>by AI Laboratories</span>
            </div>
          </div>
          <div className="mt-6 flex flex-wrap gap-2">
            {["20 components", "CVA variants", "dark tokens", "fully responsive", "zero backend"].map((t) => (
              <Badge key={t} variant="secondary">{t}</Badge>
            ))}
          </div>
        </section>

        <Tabs defaultValue="buttons">
          <TabsList className="flex w-full flex-wrap justify-start gap-1">
            <TabsTrigger value="buttons">Buttons &amp; badges</TabsTrigger>
            <TabsTrigger value="cards">Cards</TabsTrigger>
            <TabsTrigger value="forms">Forms</TabsTrigger>
            <TabsTrigger value="data">Data</TabsTrigger>
            <TabsTrigger value="feedback">Feedback</TabsTrigger>
            <TabsTrigger value="faq">Accordion</TabsTrigger>
          </TabsList>

          {/* BUTTONS & BADGES */}
          <TabsContent value="buttons">
            <Card>
              <CardHeader><CardTitle>Buttons</CardTitle><CardDescription>Six CVA variants × four sizes, with icons and states.</CardDescription></CardHeader>
              <CardContent className="space-y-6">
                <div className="flex flex-wrap items-center gap-3">
                  <Button>Default</Button>
                  <Button variant="secondary">Secondary</Button>
                  <Button variant="destructive">Destructive</Button>
                  <Button variant="outline">Outline</Button>
                  <Button variant="ghost">Ghost</Button>
                  <Button variant="link">Link</Button>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <Button size="sm">Small</Button>
                  <Button>Default</Button>
                  <Button size="lg">Large</Button>
                  <Button size="icon" aria-label="spark"><Icon d={I.spark} /></Button>
                  <Button className="gap-2"><Icon d={I.bolt} /> With icon</Button>
                  <Button disabled>Disabled</Button>
                  <Button onClick={() => { setLoading(true); setTimeout(() => setLoading(false), 1400); }} className="gap-2">
                    {loading ? <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : <Icon d={I.check} />} {loading ? "Working…" : "Click me"}
                  </Button>
                </div>
                <Separator />
                <div className="flex flex-wrap items-center gap-2">
                  <Badge>Default</Badge>
                  <Badge variant="secondary">Secondary</Badge>
                  <Badge variant="accent">Accent</Badge>
                  <Badge variant="success">Success</Badge>
                  <Badge variant="warning">Warning</Badge>
                  <Badge variant="destructive">Destructive</Badge>
                  <Badge variant="outline">Outline</Badge>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          {/* CARDS */}
          <TabsContent value="cards">
            <div className="grid gap-5 md:grid-cols-3">
              <Card>
                <CardHeader className="pb-2"><CardDescription>Active nodes</CardDescription><CardTitle className="text-3xl">128</CardTitle></CardHeader>
                <CardContent><div className="flex items-center gap-1 text-sm text-success"><Icon d={I.trend} className="size-4" /> +12% this hour</div></CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2"><CardDescription>Throughput</CardDescription><CardTitle className="text-3xl">2.4k<span className="text-base font-normal text-muted-foreground">/s</span></CardTitle></CardHeader>
                <CardContent><Progress value={progress} /><p className="mt-2 text-xs text-muted-foreground">queue {progress}% drained</p></CardContent>
              </Card>
              <Card className="bg-linear-to-br from-primary/15 via-card to-card">
                <CardHeader><CardTitle className="flex items-center gap-2"><Icon d={I.spark} className="size-5 text-primary" /> Pro</CardTitle><CardDescription>FlowFoundry Hub</CardDescription></CardHeader>
                <CardContent className="space-y-2 text-sm text-muted-foreground">
                  {["Unlimited edge workers", "Priority scheduling", "DIAMS analytics"].map((f) => (
                    <div key={f} className="flex items-center gap-2"><Icon d={I.check} className="size-4 text-primary" /> {f}</div>
                  ))}
                </CardContent>
                <CardFooter><Button className="w-full">Upgrade</Button></CardFooter>
              </Card>
            </div>
          </TabsContent>

          {/* FORMS */}
          <TabsContent value="forms">
            <div className="grid gap-5 md:grid-cols-2">
              <Card>
                <CardHeader><CardTitle>Create deployment</CardTitle><CardDescription>Inputs, labels, textarea and a native select.</CardDescription></CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-1.5"><Label htmlFor="name">Name</Label><Input id="name" placeholder="diams-prod-eu" /></div>
                  <div className="space-y-1.5"><Label htmlFor="email">Owner email</Label><Input id="email" type="email" placeholder="vasile@ai-labs.uk" /></div>
                  <div className="space-y-1.5">
                    <Label htmlFor="region">Region</Label>
                    <select id="region" className="flex h-10 w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <option className="bg-popover">London (uk-south)</option>
                      <option className="bg-popover">Frankfurt (eu-central)</option>
                      <option className="bg-popover">Virginia (us-east)</option>
                    </select>
                  </div>
                  <div className="space-y-1.5"><Label htmlFor="notes">Notes</Label><Textarea id="notes" placeholder="Anything the scheduler should know…" /></div>
                </CardContent>
                <CardFooter className="justify-end gap-2"><Button variant="ghost">Reset</Button><Button>Save</Button></CardFooter>
              </Card>

              <Card>
                <CardHeader><CardTitle>Preferences</CardTitle><CardDescription>Switch, checkboxes and a slider.</CardDescription></CardHeader>
                <CardContent className="space-y-5">
                  <div className="flex items-center justify-between"><div><p className="text-sm font-medium">Auto-scale</p><p className="text-xs text-muted-foreground">Spawn workers on demand</p></div><Switch defaultChecked /></div>
                  <Separator />
                  <div className="space-y-3">
                    <label className="flex items-center gap-3 text-sm"><Checkbox defaultChecked /> Enable DIAMS telemetry</label>
                    <label className="flex items-center gap-3 text-sm"><Checkbox /> Beta features</label>
                    <label className="flex items-center gap-3 text-sm"><Checkbox defaultChecked /> Email alerts</label>
                  </div>
                  <Separator />
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-sm"><Label>Max concurrency</Label><span className="tabular-nums text-muted-foreground">{vol}</span></div>
                    <Slider value={[vol]} onValueChange={(a) => setVol(a[0])} />
                  </div>
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          {/* DATA */}
          <TabsContent value="data">
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <div><CardTitle>Nodes</CardTitle><CardDescription>Table, avatars, status badges and a row menu.</CardDescription></div>
                <Badge variant="outline">{NODES.length} total</Badge>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader><TableRow><TableHead>Node</TableHead><TableHead>Role</TableHead><TableHead>Owner</TableHead><TableHead>Load</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {NODES.map((n) => (
                      <TableRow key={n.id}>
                        <TableCell className="font-mono text-xs">{n.id}</TableCell>
                        <TableCell className="text-muted-foreground">{n.role}</TableCell>
                        <TableCell><Avatar className="size-6"><AvatarFallback className="bg-secondary text-[10px]">{n.who}</AvatarFallback></Avatar></TableCell>
                        <TableCell className="w-28"><div className="flex items-center gap-2"><Progress value={n.load} className="h-1.5" /><span className="w-8 text-right text-xs tabular-nums text-muted-foreground">{n.load}</span></div></TableCell>
                        <TableCell><Badge variant={statusVariant[n.status]}>{n.status}</Badge></TableCell>
                        <TableCell className="text-right">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" className="size-8" aria-label="row menu"><Icon d={I.dots} /></Button></DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem><Icon d={I.copy} /> Copy id</DropdownMenuItem>
                              <DropdownMenuItem><Icon d={I.spark} /> Restart</DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem className="text-destructive hover:bg-destructive/10 hover:text-destructive"><Icon d={I.trash} /> Drain</DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          {/* FEEDBACK */}
          <TabsContent value="feedback">
            <div className="grid gap-5 md:grid-cols-2">
              <div className="space-y-4">
                <Alert variant="info"><Icon d={I.spark} /><AlertTitle>Heads up</AlertTitle><AlertDescription>These alerts use semantic tokens — recolor everything from the CSS variables.</AlertDescription></Alert>
                <Alert variant="success"><Icon d={I.check} /><AlertTitle>Deployed</AlertTitle><AlertDescription>diams-prod-eu is live across 3 regions.</AlertDescription></Alert>
                <Alert variant="destructive"><Icon d={I.alert} /><AlertTitle>Node degraded</AlertTitle><AlertDescription>ff-hub-02 is at 93% load.</AlertDescription></Alert>
              </div>
              <Card>
                <CardHeader><CardTitle>Progress &amp; loading</CardTitle><CardDescription>Animated progress, tooltip, skeletons.</CardDescription></CardHeader>
                <CardContent className="space-y-5">
                  <div className="space-y-2"><div className="flex justify-between text-sm"><span>Sync</span><span className="tabular-nums text-muted-foreground">{progress}%</span></div><Progress value={progress} /></div>
                  <div className="flex items-center gap-3">
                    <Tooltip content="Tooltip on the popover surface"><Button variant="outline" size="sm">Hover me</Button></Tooltip>
                    <Tooltip content="Right side" side="right"><Badge variant="secondary">and me</Badge></Tooltip>
                  </div>
                  <Separator />
                  <div className="flex items-center gap-3">
                    <Skeleton className="size-12 rounded-full" />
                    <div className="flex-1 space-y-2"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-1/3" /></div>
                  </div>
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          {/* ACCORDION */}
          <TabsContent value="faq">
            <Card>
              <CardHeader><CardTitle>FAQ</CardTitle><CardDescription>An accordion with animated height.</CardDescription></CardHeader>
              <CardContent>
                <Accordion type="single" collapsible defaultValue="a">
                  <AccordionItem value="a"><AccordionTrigger>Is this really shadcn/ui?</AccordionTrigger><AccordionContent>Yes — the Button is the canonical Radix Slot + CVA component, and every element reads the same HSL design tokens through the Tailwind config.</AccordionContent></AccordionItem>
                  <AccordionItem value="b"><AccordionTrigger>Where does it run?</AccordionTrigger><AccordionContent>Entirely in this browser tab. FoundryNodeEngine installed Vite + React + Tailwind from npm and compiled it on-device — no server.</AccordionContent></AccordionItem>
                  <AccordionItem value="c"><AccordionTrigger>Can I theme it?</AccordionTrigger><AccordionContent>Edit the CSS variables in src/index.css. Every component recolors at once — that's the point of the token system.</AccordionContent></AccordionItem>
                </Accordion>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        <p className="mt-12 text-center text-xs text-muted-foreground">
          Rendered live on-device by <span className="font-medium text-foreground">FoundryNodeEngine</span> · FlowFoundry · AI Laboratories
        </p>
      </main>
    </div>
    </TooltipProvider>
  );
}
