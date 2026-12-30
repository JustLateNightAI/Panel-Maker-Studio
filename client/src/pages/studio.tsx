import { useState, useMemo, useEffect, useRef } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Slider } from "@/components/ui/slider";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import {
  Wand2,
  Image as ImageIcon,
  Brush,
  Eraser,

  ArrowLeft,
  ArrowRight,
  Layers,
  Dice5,
  Cpu,
  Settings2,
  Sparkles,
  History,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  X,
  BookOpen,
  FolderOpen,
  Save,
  Trash2,
  Download,
  ChevronDown,
  ChevronUp,
  SlidersHorizontal,
  Type,
  Plus,
  FlaskConical,
  Loader2,
} from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { Job, Panel, Project, Comic } from "@shared/schema";
import { PromptBuilder, DEFAULT_SECTIONS, type PromptSections, composeFinalPrompt } from "@/components/prompt-builder";
import { PanelToggle, StudioPanel, useStudioPanels } from "@/components/studio-panels";
import { DrawCanvas } from "@/components/draw-canvas";
import type { DrawCanvasHandle, SavedDrawing } from "@/components/draw/types";
import { loadCanvasImage } from "@/components/draw/persistence";
import { ComicRail, LetteringEditor, parseLettering, type LetteringItem } from "@/components/comic-rail";
import { useToast } from "@/hooks/use-toast";
import type { ComfyOptions, EndpointSettings, ModelFamilyId } from "@shared/schema";
import { MODEL_FAMILIES, MODEL_FAMILY_IDS, DEFAULT_MODEL_FAMILY, DEFAULT_ENDPOINT_SETTINGS, isModelFamilyId, findMissingAssets, modelsForFamily, resolveCheckpoint } from "@shared/models";

type Mode = "text2image" | "img2img" | "inpaint" | "draw";
type GenerationMode = Exclude<Mode, "draw">;
type GalleryItem = {
  url: string;
  prompt: string;
  negativePrompt: string;
  panelId?: number;
  jobId?: number;
  batchIndex?: number;
  mode?: string;
  createdAt?: number;
  filename?: string;
  // Generation metadata
  model?: string;
  sampler?: string;
  scheduler?: string;
  steps?: number;
  cfg?: number;
  seed?: number;
  width?: number;
  height?: number;
  denoise?: number;
};
type GalleryByMode = Record<GenerationMode, GalleryItem[]>;

const EMPTY_GALLERY_BY_MODE: GalleryByMode = {
  text2image: [],
  img2img: [],
  inpaint: [],
};

const GENERATION_MODES: GenerationMode[] = ["text2image", "img2img", "inpaint"];
const DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|webp);base64,/;

function safeFilename(name: string | undefined, fallback = "Panel_Maker_Studio_image.png") {
  return (name || fallback).replace(/[^\w.\-]+/g, "_");
}

function downloadImageUrl(url: string, filename?: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = safeFilename(filename, "Panel_Maker_Studio_image.png");
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function persistSnapshotImages<T>(value: T, cache = new Map<string, string>()): Promise<T> {
  if (typeof value === "string") {
    if (!DATA_IMAGE_RE.test(value)) return value;
    const cached = cache.get(value);
    if (cached) return cached as T;
    const res = await apiRequest("POST", "/api/assets", { dataUrl: value });
    const saved = await res.json() as { url: string };
    cache.set(value, saved.url);
    return saved.url as T;
  }
  if (Array.isArray(value)) {
    const items = await Promise.all(value.map((item) => persistSnapshotImages(item, cache)));
    return items as T;
  }
  if (value && typeof value === "object") {
    const entries = await Promise.all(
      Object.entries(value as Record<string, unknown>).map(async ([key, item]) => [key, await persistSnapshotImages(item, cache)] as const),
    );
    return Object.fromEntries(entries) as T;
  }
  return value;
}

const MODELS = [
  "anything-v5-pruned",
  "meinaMix-meinaV11",
  "rev-animated-v122",
  "counterfeit-v3.0",
  "sdxl-base-1.0",
];
const SAMPLERS = ["euler_ancestral", "euler", "dpmpp_2m", "dpmpp_sde", "uni_pc", "ddim"];
const SCHEDULERS = ["karras", "normal", "exponential", "simple"];
const FALLBACK_COMFY_OPTIONS: ComfyOptions = {
  ok: false,
  sourceUrl: DEFAULT_ENDPOINT_SETTINGS.comfyUrl,
  refreshedAt: Date.now(),
  checkpoints: MODELS,
  diffusionModels: [],
  textEncoders: [],
  clipTypes: [],
  nodes: [],
  samplers: SAMPLERS,
  schedulers: SCHEDULERS,
  vaes: [],
  loras: [],
  controlnets: [],
  upscaleModels: [],
  ipAdapters: [],
  clipVisionModels: [],
  ipAdapterNodes: [],
  embeddings: [],
  error: "Using built-in fallback values.",
};

function imagesForJob(job: Job): Array<{ url: string; filename?: string }> {
  if (job.generatedImagesJson) {
    try {
      const parsed = JSON.parse(job.generatedImagesJson);
      if (Array.isArray(parsed)) {
        return parsed
          .map((item) => {
            if (typeof item === "string" && item.length > 0) return { url: item };
            if (item && typeof item.url === "string") {
              return { url: item.url, filename: typeof item.filename === "string" ? item.filename : undefined };
            }
            return null;
          })
          .filter((item): item is { url: string; filename?: string } => Boolean(item));
      }
    } catch {
      // Fall back to imageUrl below.
    }
  }
  return job.imageUrl ? [{ url: job.imageUrl }] : [];
}

function paramsToMeta(paramsJson: string | null | undefined): Pick<GalleryItem, "model" | "sampler" | "scheduler" | "steps" | "cfg" | "seed" | "width" | "height" | "denoise"> {
  if (!paramsJson) return {};
  try {
    const p = JSON.parse(paramsJson) as Record<string, unknown>;
    return {
      model: typeof p.model === "string" ? p.model : undefined,
      sampler: typeof p.sampler === "string" ? p.sampler : undefined,
      scheduler: typeof p.scheduler === "string" ? p.scheduler : undefined,
      steps: typeof p.steps === "number" ? p.steps : undefined,
      cfg: typeof p.cfg === "number" ? p.cfg : undefined,
      seed: typeof p.seed === "number" ? p.seed : undefined,
      width: typeof p.width === "number" ? p.width : undefined,
      height: typeof p.height === "number" ? p.height : undefined,
      denoise: typeof p.denoise === "number" ? p.denoise : undefined,
    };
  } catch {
    return {};
  }
}

function galleryItemsForJob(job: Job): GalleryItem[] {
  const meta = paramsToMeta(job.paramsJson);
  return imagesForJob(job).map((image, index) => ({
    url: image.url,
    filename: image.filename,
    prompt: job.prompt || "",
    negativePrompt: job.negativePrompt || "",
    jobId: job.id,
    batchIndex: index,
    mode: job.mode,
    createdAt: job.createdAt,
    ...meta,
  }));
}

export default function Studio() {
  const { toast } = useToast();
  const [mode, setMode] = useState<Mode>("text2image");
  const [modelFamily, setModelFamilyState] = useState<ModelFamilyId>(() => {
    const stored = localStorage.getItem("modelFamily");
    return isModelFamilyId(stored) ? stored : DEFAULT_MODEL_FAMILY;
  });
  const [sections, setSections] = useState<PromptSections>(DEFAULT_SECTIONS);
  const [promptMode, setPromptMode] = useState<"full" | "blocks">("full");
  const [fullPrompt, setFullPrompt] = useState("");
  const [fullNegativePrompt, setFullNegativePrompt] = useState("blurry, lowres, watermark, text, signature, bad anatomy");
  const [projectName, setProjectName] = useState("Untitled comic");
  const [selectedProjectId, setSelectedProjectId] = useState("");

  const [model, setModel] = useState(MODEL_FAMILIES[modelFamily].defaultCheckpoint);
  const [mossSlg, setMossSlg] = useState(false);
  const [sampler, setSampler] = useState(MODEL_FAMILIES[modelFamily].defaults.sampler);
  const [scheduler, setScheduler] = useState(MODEL_FAMILIES[modelFamily].defaults.scheduler);
  const [vae, setVae] = useState("automatic");
  const [lora, setLora] = useState("none");
  const [loraStrength, setLoraStrength] = useState(1);
  const [controlnet, setControlnet] = useState("none");
  const [controlnetEnabled, setControlnetEnabled] = useState(false);
  const [controlnetImage, setControlnetImage] = useState<string | null>(null);
  const [controlnetStrength, setControlnetStrength] = useState(0.75);
  const [controlnetStart, setControlnetStart] = useState(0);
  const [controlnetEnd, setControlnetEnd] = useState(1);
  const [upscaleModel, setUpscaleModel] = useState("none");
  const [ipAdapterEnabled, setIpAdapterEnabled] = useState(false);
  const [ipAdapterImage, setIpAdapterImage] = useState<string | null>(null);
  const [ipAdapterModel, setIpAdapterModel] = useState("none");
  const [clipVisionModel, setClipVisionModel] = useState("none");
  const [ipAdapterWeight, setIpAdapterWeight] = useState(0.75);
  const [ipAdapterStart, setIpAdapterStart] = useState(0);
  const [ipAdapterEnd, setIpAdapterEnd] = useState(1);
  const [ipAdapterCollapsed, setIpAdapterCollapsed] = useState(true);
  const [controlnetCollapsed, setControlnetCollapsed] = useState(true);
  const [cfg, setCfg] = useState(MODEL_FAMILIES[modelFamily].defaults.cfg);
  const [guidance, setGuidance] = useState(MODEL_FAMILIES[DEFAULT_MODEL_FAMILY].defaults.guidance);
  const [steps, setSteps] = useState(MODEL_FAMILIES[modelFamily].defaults.steps);
  const [seed, setSeed] = useState(-1);
  const [width, setWidth] = useState(MODEL_FAMILIES[modelFamily].defaults.width);
  const [height, setHeight] = useState(MODEL_FAMILIES[modelFamily].defaults.height);
  const [denoise, setDenoiseState] = useState(MODEL_FAMILIES[modelFamily].defaults.denoise);
  const denoiseRef = useRef(MODEL_FAMILIES[modelFamily].defaults.denoise);
  const setDenoise = (value: number) => {
    const next = Math.max(0, Math.min(1, Number.isFinite(value) ? value : denoiseRef.current));
    denoiseRef.current = next;
    setDenoiseState(next);
  };
  const [batch, setBatch] = useState(1);

  // Switching model family persists the choice and applies that family's
  // sensible generation defaults (sampler/scheduler/steps/cfg/guidance/size).
  // The concrete model is reset to the family's documented default because each
  // family draws from a different ComfyUI inventory (SDXL -> checkpoints,
  // Anima/Krea2 -> diffusion_models); the comfyOptions reconcile effect then
  // swaps in the first discovered entry for the new family when one exists.
  const setModelFamily = (next: ModelFamilyId) => {
    setModelFamilyState(next);
    localStorage.setItem("modelFamily", next);
    const d = MODEL_FAMILIES[next].defaults;
    setModel(resolveCheckpoint(next, endpointSettings));
    setVae("automatic");
    setMossSlg(false);
    setSelectedTestModels([]);
    setSampler(d.sampler);
    setScheduler(d.scheduler);
    setSteps(d.steps);
    setCfg(d.cfg);
    setGuidance(d.guidance);
    setWidth(d.width);
    setHeight(d.height);
    setDenoise(d.denoise);
  };

  const [selectedImage, setSelectedImage] = useState<string | null>(null);
  const latestPreviewedJobId = useRef<number | null>(null);
  const latestErroredJobId = useRef<number | null>(null);
  const hasHydratedJobs = useRef(false);
  const preserveRestoredPreviewRef = useRef(false);
  // Cache of parsed GalleryItem[] per job, keyed by a cheap signature that
  // changes only when the job's image payload changes. Avoids re-parsing
  // potentially large generated_images_json strings on every poll tick.
  const jobImagesCacheRef = useRef<Map<number, { sig: string; items: GalleryItem[] }>>(new Map());
  // Signature of the set of done-job ids seen by the gallery effect, used to
  // skip the merge work entirely when no new completions arrived this tick.
  const lastDoneSignatureRef = useRef<string>("");
  const toastRef = useRef(toast);
  useEffect(() => { toastRef.current = toast; }, [toast]);
  const [galleryByMode, setGalleryByMode] = useState<GalleryByMode>(EMPTY_GALLERY_BY_MODE);
  const [viewerState, setViewerState] = useState<{ mode: GenerationMode; index: number } | null>(null);
  const [comicViewerIndex, setComicViewerIndex] = useState<number | null>(null);
  const [letteringPanel, setLetteringPanel] = useState<Panel | null>(null);
  const [letteringDraft, setLetteringDraft] = useState<LetteringItem[]>([]);
  const [selectedLetteringId, setSelectedLetteringId] = useState<string | null>(null);
  const layout = useStudioPanels();

  // --- View state (comic vs testing) ---
  const [view, setView] = useState<"comic" | "testing">(() => {
    const stored = localStorage.getItem("studioView");
    return stored === "testing" ? "testing" : "comic";
  });
  const setViewAndPersist = (v: "comic" | "testing") => {
    setView(v);
    localStorage.setItem("studioView", v);
  };

  // --- Test run state ---
  const [testRunId, setTestRunId] = useState<number | null>(() => {
    const stored = localStorage.getItem("testRunId");
    return stored ? Number(stored) : null;
  });
  const [selectedTestModels, setSelectedTestModels] = useState<string[]>([]);
  const setTestRunIdAndPersist = (id: number | null) => {
    setTestRunId(id);
    if (id !== null) localStorage.setItem("testRunId", String(id));
    else localStorage.removeItem("testRunId");
  };

  // --- Comic tabs ---
  const [activeComicId, setActiveComicIdState] = useState<number | null>(() => {
    const stored = localStorage.getItem("activeComicId");
    return stored ? Number(stored) : null;
  });
  const [renamingTabId, setRenamingTabId] = useState<number | null>(null);
  const [renamingTabValue, setRenamingTabValue] = useState("");
  const isSwitchingTabRef = useRef(false);
  const hydratedComicIdRef = useRef<number | null>(null);
  const [switchingComic, setSwitchingComic] = useState(false);

  const setActiveComicId = (id: number | null) => {
    setActiveComicIdState(id);
    if (id !== null) localStorage.setItem("activeComicId", String(id));
    else localStorage.removeItem("activeComicId");
  };

  const { data: comicsData = [] } = useQuery<Comic[]>({
    queryKey: ["/api/comics"],
    refetchOnWindowFocus: true,
  });

  // Resolve active comic: if stored id is not in the list, fall back to first
  const activeComic = comicsData.find((c) => c.id === activeComicId) ?? comicsData[0] ?? null;
  const resolvedActiveComicId = activeComic?.id ?? null;

  // Sync resolved id back to state
  useEffect(() => {
    if (comicsData.length > 0 && resolvedActiveComicId !== null && resolvedActiveComicId !== activeComicId) {
      setActiveComicId(resolvedActiveComicId);
    }
  }, [resolvedActiveComicId]); // eslint-disable-line react-hooks/exhaustive-deps

  const [inpaintBase, setInpaintBase] = useState<string | null>(null);
  const [inpaintMask, setInpaintMask] = useState<string | null>(null);
  const [i2iBase, setI2iBase] = useState<string | null>(null);
  const [drawBase, setDrawBase] = useState<string | null>(null);
  const drawRef = useRef<DrawCanvasHandle>(null);
  const [drawDocument, setDrawDocument] = useState<SavedDrawing | null>(null);
  const [drawDocumentKey, setDrawDocumentKey] = useState(0);
  const resetDrawing = (base: string | null, document: SavedDrawing | null = null) => {
    setDrawBase(base);
    setDrawDocument(document);
    setDrawDocumentKey((key) => key + 1);
  };

  const { data: endpointSettings = DEFAULT_ENDPOINT_SETTINGS } = useQuery<EndpointSettings>({
    queryKey: ["/api/settings"],
  });

  const { data: panels = [] } = useQuery<Panel[]>({
    queryKey: ["/api/panels", resolvedActiveComicId],
    queryFn: async () => {
      if (resolvedActiveComicId === null) return [];
      const res = await apiRequest("GET", `/api/panels?comicId=${resolvedActiveComicId}`, undefined);
      return res.json() as Promise<Panel[]>;
    },
    enabled: resolvedActiveComicId !== null,
  });

  const { data: projects = [] } = useQuery<Project[]>({ queryKey: ["/api/projects"] });

  const { data: comfyOptions = FALLBACK_COMFY_OPTIONS, refetch: refetchComfyOptions, isFetching: loadingComfyOptions } = useQuery<ComfyOptions>({
    queryKey: ["/api/comfy/options"],
    refetchInterval: false,
  });

  const selectedProject = projects.find((project) => String(project.id) === selectedProjectId);
  const availableModel = (family: ModelFamilyId, requested = resolveCheckpoint(family, endpointSettings)) => {
    const installed = modelsForFamily(family, comfyOptions);
    if (!comfyOptions.ok || !installed.length || installed.includes(requested)) return requested;
    return installed.find((name) => name.toLowerCase().includes(family)) ?? installed[0];
  };
  const activeGalleryMode: GenerationMode = mode === "draw" ? "text2image" : mode;
  const activeGallery = galleryByMode[activeGalleryMode] || [];

  useEffect(() => {
    if (selectedProject) setProjectName(selectedProject.name);
  }, [selectedProject]);

  const saveEndpointSettings = useMutation({
    mutationFn: async (next: EndpointSettings) => {
      const res = await apiRequest("PUT", "/api/settings", next);
      return res.json() as Promise<EndpointSettings>;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/settings"] });
      queryClient.invalidateQueries({ queryKey: ["/api/comfy/options"] });
      toast({ title: "Settings saved", description: "ComfyUI settings updated." });
    },
  });

  const addViewedImageToComic = useMutation({
    mutationFn: async (item: GalleryItem) => {
      if (resolvedActiveComicId === null) throw new Error("No active comic");
      const metadataJson = JSON.stringify({
        model: item.model,
        sampler: item.sampler,
        scheduler: item.scheduler,
        steps: item.steps,
        cfg: item.cfg,
        seed: item.seed,
        width: item.width,
        height: item.height,
        denoise: item.denoise,
        mode: item.mode,
        prompt: item.prompt,
        negativePrompt: item.negativePrompt,
        jobId: item.jobId,
        createdAt: item.createdAt,
      });
      const r = await apiRequest("POST", "/api/panels", { imageUrl: item.url, caption: "", comicId: resolvedActiveComicId, metadataJson });
      return r.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/panels", resolvedActiveComicId] });
      toast({ title: "Added to comic", description: "Image appended to the comic rail." });
    },
  });

  const updatePanelLettering = useMutation({
    mutationFn: async ({ id, bubbles }: { id: number; bubbles: LetteringItem[] }) => {
      const r = await apiRequest("PATCH", `/api/panels/${id}`, { letteringJson: JSON.stringify(bubbles) });
      return r.json() as Promise<Panel>;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/panels", resolvedActiveComicId] });
      setLetteringPanel(null);
      toast({ title: "Lettering saved", description: "Text and bubbles updated for this panel." });
    },
  });

  const openPanelLettering = (panel: Panel) => {
    const bubbles = parseLettering(panel.letteringJson);
    setLetteringPanel(panel);
    setLetteringDraft(bubbles);
    setSelectedLetteringId(bubbles[0]?.id || null);
  };

  const openImageLettering = async (item: GalleryItem) => {
    if (typeof item.panelId === "number") {
      const panel = panels.find((p) => p.id === item.panelId);
      if (panel) {
        openPanelLettering(panel);
        return;
      }
    }
    if (resolvedActiveComicId === null) return;
    const metadataJson = JSON.stringify({
      model: item.model,
      sampler: item.sampler,
      scheduler: item.scheduler,
      steps: item.steps,
      cfg: item.cfg,
      seed: item.seed,
      width: item.width,
      height: item.height,
      denoise: item.denoise,
      mode: item.mode,
      prompt: item.prompt,
      negativePrompt: item.negativePrompt,
      jobId: item.jobId,
      createdAt: item.createdAt,
    });
    const res = await apiRequest("POST", "/api/panels", { imageUrl: item.url, caption: item.prompt || "", letteringJson: "[]", comicId: resolvedActiveComicId, metadataJson });
    const panel = await res.json() as Panel;
    queryClient.invalidateQueries({ queryKey: ["/api/panels", resolvedActiveComicId] });
    toast({ title: "Added to comic", description: "Now add text and speech bubbles to the new panel." });
    openPanelLettering(panel);
  };

  const addLetteringBubble = (kind: LetteringItem["kind"]) => {
    const next: LetteringItem = {
      id: `letter-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      kind,
      text: kind === "caption" ? "CAPTION TEXT" : "Speech bubble",
      x: kind === "caption" ? 0.5 : 0.55,
      y: kind === "caption" ? 0.12 : 0.22,
      width: kind === "caption" ? 0.72 : 0.5,
      fontSize: kind === "caption" ? 34 : 30,
      align: "center",
      fill: kind === "caption" ? "#111111" : "#ffffff",
      stroke: "#0f0f14",
      color: kind === "caption" ? "#ffffff" : "#0f0f14",
    };
    setLetteringDraft((items) => [...items, next]);
    setSelectedLetteringId(next.id);
  };

  // Build a snapshot object of the current studio state (without persisting images).
  const buildSnapshotRaw = () => ({
    version: 3,
    savedAt: Date.now(),
    mode,
    modelFamily,
    promptMode,
    sections,
    fullPrompt,
    fullNegativePrompt,
    generation: { modelFamily, guidance, mossSlg, model, sampler, scheduler, vae, lora, loraStrength, controlnet, controlnetEnabled, controlnetImage, controlnetStrength, controlnetStart, controlnetEnd, upscaleModel, ipAdapterEnabled, ipAdapterImage, ipAdapterModel, clipVisionModel, ipAdapterWeight, ipAdapterStart, ipAdapterEnd, cfg, steps, seed, width, height, denoise: denoiseRef.current, batch },
    selectedImage,
    galleryByMode,
    localGallery: [...galleryByMode.text2image, ...galleryByMode.img2img, ...galleryByMode.inpaint],
    inpaintBase,
    inpaintMask,
    i2iBase,
    drawBase,
    drawing: drawRef.current?.capture() ?? drawDocument,
    panels,
  });

  // Persist any data-URL images to assets, then return a snapshot safe to serialize.
  const buildSnapshot = async () => persistSnapshotImages(buildSnapshotRaw());

  // Apply a snapshot object to current studio state.
  const applySnapshot = (snapshot: Record<string, unknown>) => {
    const g = (snapshot.generation || {}) as Record<string, unknown>;
    const family = isModelFamilyId(g.modelFamily) ? g.modelFamily : isModelFamilyId(snapshot.modelFamily) ? snapshot.modelFamily : modelFamily;
    const defaults = MODEL_FAMILIES[family].defaults;
    setModelFamilyState(family);
    localStorage.setItem("modelFamily", family);
    setMode(["text2image", "img2img", "inpaint", "draw"].includes(String(snapshot.mode)) ? snapshot.mode as Mode : "text2image");
    setPromptMode(snapshot.promptMode === "blocks" ? "blocks" : "full");
    setSections(Array.isArray(snapshot.sections) ? snapshot.sections as PromptSections : DEFAULT_SECTIONS);
    setFullPrompt(typeof snapshot.fullPrompt === "string" ? snapshot.fullPrompt : "");
    setFullNegativePrompt(typeof snapshot.fullNegativePrompt === "string" ? snapshot.fullNegativePrompt : "blurry, lowres, watermark, text, signature, bad anatomy");
    setGuidance(typeof g.guidance === "number" ? g.guidance : defaults.guidance);
    setMossSlg(g.mossSlg === true);
    setSelectedTestModels([]);
    setModel(availableModel(family, typeof g.model === "string" ? g.model : undefined));
    setSampler(typeof g.sampler === "string" ? g.sampler : defaults.sampler);
    setScheduler(typeof g.scheduler === "string" ? g.scheduler : defaults.scheduler);
    setVae(typeof g.vae === "string" ? g.vae : "automatic");
    setLora(typeof g.lora === "string" ? g.lora : "none");
    setLoraStrength(typeof g.loraStrength === "number" ? g.loraStrength : 1);
    setControlnet(typeof g.controlnet === "string" ? g.controlnet : "none");
    setControlnetEnabled(g.controlnetEnabled === true);
    setControlnetImage(typeof g.controlnetImage === "string" ? g.controlnetImage : null);
    setControlnetStrength(typeof g.controlnetStrength === "number" ? g.controlnetStrength : 0.75);
    setControlnetStart(typeof g.controlnetStart === "number" ? g.controlnetStart : 0);
    setControlnetEnd(typeof g.controlnetEnd === "number" ? g.controlnetEnd : 1);
    setUpscaleModel(typeof g.upscaleModel === "string" ? g.upscaleModel : "none");
    setIpAdapterEnabled(g.ipAdapterEnabled === true);
    setIpAdapterImage(typeof g.ipAdapterImage === "string" ? g.ipAdapterImage : null);
    setIpAdapterModel(typeof g.ipAdapterModel === "string" ? g.ipAdapterModel : "none");
    setClipVisionModel(typeof g.clipVisionModel === "string" ? g.clipVisionModel : "none");
    setIpAdapterWeight(typeof g.ipAdapterWeight === "number" ? g.ipAdapterWeight : 0.75);
    setIpAdapterStart(typeof g.ipAdapterStart === "number" ? g.ipAdapterStart : 0);
    setIpAdapterEnd(typeof g.ipAdapterEnd === "number" ? g.ipAdapterEnd : 1);
    setCfg(typeof g.cfg === "number" ? g.cfg : defaults.cfg);
    setSteps(typeof g.steps === "number" ? g.steps : defaults.steps);
    setSeed(typeof g.seed === "number" ? g.seed : -1);
    setWidth(typeof g.width === "number" ? g.width : defaults.width);
    setHeight(typeof g.height === "number" ? g.height : defaults.height);
    setDenoise(typeof g.denoise === "number" ? g.denoise : defaults.denoise);
    setBatch(typeof g.batch === "number" ? g.batch : 1);
    setSelectedImage(typeof snapshot.selectedImage === "string" ? snapshot.selectedImage : null);
    preserveRestoredPreviewRef.current = typeof snapshot.selectedImage === "string";
    if (snapshot.galleryByMode && typeof snapshot.galleryByMode === "object") {
      const gbm = snapshot.galleryByMode as Record<string, unknown>;
      setGalleryByMode({
        text2image: Array.isArray(gbm.text2image) ? gbm.text2image as GalleryItem[] : [],
        img2img: Array.isArray(gbm.img2img) ? gbm.img2img as GalleryItem[] : [],
        inpaint: Array.isArray(gbm.inpaint) ? gbm.inpaint as GalleryItem[] : [],
      });
    } else {
      const oldGallery = Array.isArray(snapshot.localGallery) ? snapshot.localGallery as GalleryItem[] : [];
      setGalleryByMode({
        text2image: oldGallery.filter((item) => !item.mode || item.mode === "text2image" || item.mode === "draw"),
        img2img: oldGallery.filter((item) => item.mode === "img2img"),
        inpaint: oldGallery.filter((item) => item.mode === "inpaint"),
      });
    }
    setInpaintBase(typeof snapshot.inpaintBase === "string" ? snapshot.inpaintBase : null);
    setInpaintMask(typeof snapshot.inpaintMask === "string" ? snapshot.inpaintMask : null);
    setI2iBase(typeof snapshot.i2iBase === "string" ? snapshot.i2iBase : null);
    resetDrawing(typeof snapshot.drawBase === "string" ? snapshot.drawBase : null, (snapshot.drawing as SavedDrawing | null) ?? null);
    setViewerState(null);
    setComicViewerIndex(null);
    setLetteringPanel(null);
    hasHydratedJobs.current = false;
    latestPreviewedJobId.current = null;
    latestErroredJobId.current = null;
    lastDoneSignatureRef.current = "";
    jobImagesCacheRef.current.clear();
  };

  // Restore once after the active comic arrives. Refetches must never replace
  // edits in progress. All later transitions go through the save/load handler.
  useEffect(() => {
    if (!activeComic || hydratedComicIdRef.current !== null) return;
    try {
      applySnapshot(JSON.parse(activeComic.snapshotJson || "{}"));
      hydratedComicIdRef.current = activeComic.id;
    } catch {
      toast({ title: "Could not restore comic", description: "The saved workspace is invalid. It has not been overwritten.", variant: "destructive" });
    }
  }, [activeComic]); // eslint-disable-line react-hooks/exhaustive-deps

  const patchComicSnapshot = async (id: number, snapshotJson: string) => {
    const response = await apiRequest("PATCH", `/api/comics/${id}`, { snapshotJson });
    const saved = await response.json() as Comic;
    queryClient.setQueryData<Comic[]>(["/api/comics"], (current = []) => current.map((comic) => comic.id === id ? saved : comic));
  };

  const persistCurrentComic = async () => {
    const id = hydratedComicIdRef.current;
    if (id === null || id !== resolvedActiveComicId) throw new Error("Wait for the current comic to finish loading.");
    const snapshot = await buildSnapshot();
    await patchComicSnapshot(id, JSON.stringify(snapshot));
    return snapshot;
  };

  const saveProject = useMutation({
    mutationFn: async () => {
      const name = projectName.trim();
      if (!name) throw new Error("Name the project before saving.");
      if (isSwitchingTabRef.current) throw new Error("Wait for the workspace to finish saving.");
      isSwitchingTabRef.current = true;
      setSwitchingComic(true);
      try {
        const snapshot = await persistCurrentComic();
        const res = await apiRequest("POST", "/api/projects", { name, snapshotJson: JSON.stringify(snapshot) });
        return await res.json() as Project;
      } finally {
        isSwitchingTabRef.current = false;
        setSwitchingComic(false);
      }
    },
    onSuccess: (project) => {
      setSelectedProjectId(String(project.id));
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      toast({ title: "Project saved", description: `${project.name} can be loaded from Project Browser.` });
    },
    onError: (err) => {
      toast({ title: "Could not save project", description: err instanceof Error ? err.message : "Try again.", variant: "destructive" });
    },
  });

  const deleteProject = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/projects/${id}`, undefined);
    },
    onSuccess: () => {
      setSelectedProjectId("");
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      toast({ title: "Project deleted" });
    },
  });

  const loadSelectedProject = async () => {
    if (!selectedProject) {
      toast({ title: "Pick a project first", description: "Select a saved project to load." });
      return;
    }
    if (resolvedActiveComicId === null) {
      toast({ title: "No active comic", description: "Create a comic tab first.", variant: "destructive" });
      return;
    }
    if (isSwitchingTabRef.current) return;
    isSwitchingTabRef.current = true;
    setSwitchingComic(true);
    try {
      const snapshot = JSON.parse(selectedProject.snapshotJson || "{}") as Record<string, unknown>;
      const currentPanels = await (await apiRequest("GET", `/api/panels?comicId=${resolvedActiveComicId}`, undefined)).json() as Panel[];
      for (const panel of currentPanels) await apiRequest("DELETE", `/api/panels/${panel.id}`, undefined);
      const restoredPanels: Panel[] = [];
      for (const panel of Array.isArray(snapshot.panels) ? snapshot.panels as Record<string, unknown>[] : []) {
        if (typeof panel?.imageUrl === "string") {
          const response = await apiRequest("POST", "/api/panels", {
            imageUrl: panel.imageUrl,
            caption: typeof panel.caption === "string" ? panel.caption : "",
            letteringJson: typeof panel.letteringJson === "string" ? panel.letteringJson : "[]",
            metadataJson: typeof panel.metadataJson === "string" ? panel.metadataJson : null,
            comicId: resolvedActiveComicId,
          });
          restoredPanels.push(await response.json() as Panel);
        }
      }
      snapshot.panels = restoredPanels;
      await patchComicSnapshot(resolvedActiveComicId, JSON.stringify(snapshot));
      applySnapshot(snapshot);
      queryClient.setQueryData(["/api/panels", resolvedActiveComicId], restoredPanels);
      queryClient.invalidateQueries({ queryKey: ["/api/panels", resolvedActiveComicId] });
      toast({ title: "Project loaded", description: selectedProject.name });
    } catch (err) {
      toast({ title: "Could not load project", description: err instanceof Error ? err.message : "Saved project data was invalid.", variant: "destructive" });
    } finally {
      isSwitchingTabRef.current = false;
      setSwitchingComic(false);
    }
  };

  const startNewProject = async () => {
    setProjectName("Untitled comic");
    setSelectedProjectId("");
    setMode("text2image");
    setPromptMode("full");
    setSections(DEFAULT_SECTIONS);
    setFullPrompt("");
    setFullNegativePrompt("blurry, lowres, watermark, text, signature, bad anatomy");
    setSelectedImage(null);
    setGalleryByMode(EMPTY_GALLERY_BY_MODE);
    setInpaintBase(null);
    setInpaintMask(null);
    setI2iBase(null);
    resetDrawing(null);
    for (const panel of panels) await apiRequest("DELETE", `/api/panels/${panel.id}`, undefined);
    queryClient.invalidateQueries({ queryKey: ["/api/panels", resolvedActiveComicId] });
    toast({ title: "New project started" });
  };

  // Jobs polling. Only poll while something is actually in flight; once every
  // job is done/errored we stop polling entirely (React Query resumes when a
  // mutation invalidates the key, e.g. after queueing a new job). Background
  // polling is disabled so a hidden tab doesn't keep churning. gcTime caps how
  // long old cached job arrays linger in memory.
  const { data: jobs = [], isFetched: jobsFetched } = useQuery<Job[]>({
    queryKey: ["/api/jobs", resolvedActiveComicId],
    queryFn: async () => {
      if (resolvedActiveComicId === null) return [];
      const res = await apiRequest("GET", `/api/jobs?comicId=${resolvedActiveComicId}`, undefined);
      return res.json() as Promise<Job[]>;
    },
    enabled: resolvedActiveComicId !== null,
    refetchInterval: (query) => {
      const data = query.state.data as Job[] | undefined;
      const hasActive = Array.isArray(data) && data.some((j) => j.status !== "done" && j.status !== "error");
      return hasActive ? 1500 : false;
    },
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    gcTime: 60_000,
  });

  // Merge done-job images into per-mode local galleries on completion (most recent first),
  // then promote the newest completed generation into the big preview. Without
  // this, a generated image could land only in the thumbnail strip while the
  // preview kept showing an older selected image.
  //
  // Polling-tick perf: we maintain a per-job cache of parsed GalleryItem[]
  // and a "done jobs signature" so a tick where no job state changed bails
  // out before parsing or calling setGalleryByMode (which would re-render
  // the workspace preview unnecessarily).
  useEffect(() => {
    if (!jobsFetched || hydratedComicIdRef.current !== resolvedActiveComicId) return;
    const cache = jobImagesCacheRef.current;
    const cachedGalleryItemsForJob = (job: Job): GalleryItem[] => {
      const sig = `${job.status}|${job.generatedImagesJson?.length ?? 0}|${job.imageUrl?.length ?? 0}`;
      const hit = cache.get(job.id);
      if (hit && hit.sig === sig) return hit.items;
      const items = galleryItemsForJob(job);
      cache.set(job.id, { sig, items });
      return items;
    };
    // Drop cache entries for jobs no longer in the list (e.g. paged out past
    // the server's LIMIT 40).
    const liveIds = new Set(jobs.map((j) => j.id));
    cache.forEach((_, id) => { if (!liveIds.has(id)) cache.delete(id); });

    // Build a cheap signature of all done jobs (id + payload size). If
    // unchanged from the previous tick, skip the merge entirely.
    const doneJobs: Job[] = [];
    for (const j of jobs) {
      if (j.status === "done" && (j.generatedImagesJson?.length || j.imageUrl)) doneJobs.push(j);
    }
    doneJobs.sort((a, b) => b.id - a.id);
    const doneSignature = doneJobs.map((j) => `${j.id}:${j.generatedImagesJson?.length ?? 0}:${j.imageUrl?.length ?? 0}`).join(",");

    if (doneSignature !== lastDoneSignatureRef.current) {
      lastDoneSignatureRef.current = doneSignature;
      const doneItems = doneJobs.flatMap(cachedGalleryItemsForJob);
      if (doneItems.length > 0) {
        setGalleryByMode((prev) => {
          let changed = false;
          const next: GalleryByMode = {
            text2image: prev.text2image,
            img2img: prev.img2img,
            inpaint: prev.inpaint,
          };
          for (const galleryMode of GENERATION_MODES) {
            const modeItems = doneItems.filter((item) => item.mode === galleryMode);
            if (modeItems.length === 0) continue;
            const seen = new Set<string>();
            const merged = [...modeItems, ...prev[galleryMode]].filter((item) => {
              if (seen.has(item.url)) return false;
              seen.add(item.url);
              return true;
            }).slice(0, 24);
            // Skip the assignment when content is identical — keeps the
            // reference stable so downstream memoised components don't redraw.
            const prevList = prev[galleryMode];
            if (
              merged.length !== prevList.length ||
              merged.some((item, i) => item.url !== prevList[i]?.url || item.jobId !== prevList[i]?.jobId)
            ) {
              next[galleryMode] = merged;
              changed = true;
            }
          }
          return changed ? next : prev;
        });
        const newest = doneJobs[0];
        if (newest && newest.id !== latestPreviewedJobId.current) {
          latestPreviewedJobId.current = newest.id;
          const newestItems = cachedGalleryItemsForJob(newest);
          if (hasHydratedJobs.current || !preserveRestoredPreviewRef.current) {
            setSelectedImage(newestItems[0]?.url || null);
          }
          if (hasHydratedJobs.current) {
            const count = newestItems.length;
            toastRef.current({
              title: count > 1 ? `${count} images ready` : "Image ready",
              description: `Job #${newest.id} ${count > 1 ? "added the batch to Output history" : "is now selected in the preview"}.`,
            });
          }
        }
      }
    }

    let newestError: Job | undefined;
    for (const j of jobs) {
      if (j.status === "error" && (!newestError || j.id > newestError.id)) newestError = j;
    }
    if (newestError && newestError.id !== latestErroredJobId.current) {
      latestErroredJobId.current = newestError.id;
      if (hasHydratedJobs.current) {
        toastRef.current({
          title: `ComfyUI job #${newestError.id} failed`,
          description: newestError.errorMessage || "Check Settings and confirm ComfyUI is reachable.",
          variant: "destructive",
        });
      }
    }
    hasHydratedJobs.current = true;
  }, [jobs, jobsFetched, resolvedActiveComicId]);

  useEffect(() => {
    // Each family lists from a different ComfyUI inventory: checkpoint families
    // (SDXL) from `checkpoints`, UNET families (Anima/Krea2) from
    // `diffusion_models`. Reconcile the selected model against the right list.
    if (!comfyOptions.ok) return;
    const modelList = modelsForFamily(modelFamily, comfyOptions);
    if (modelList.length) {
      const preferred = resolveCheckpoint(modelFamily, endpointSettings);
      setModel((current) => modelList.includes(current) ? current : modelList.includes(preferred) ? preferred : modelList.find((name) => name.toLowerCase().includes(modelFamily)) ?? modelList[0]);
    }
    if (comfyOptions.samplers.length) setSampler((current) => comfyOptions.samplers.includes(current) ? current : comfyOptions.samplers[0]);
    if (comfyOptions.schedulers.length) setScheduler((current) => comfyOptions.schedulers.includes(current) ? current : comfyOptions.schedulers[0]);
    setVae((current) => current === "automatic" || comfyOptions.vaes.includes(current) ? current : "automatic");
    setLora((current) => comfyOptions.loras.includes(current) ? current : "none");
    setUpscaleModel((current) => comfyOptions.upscaleModels.includes(current) ? current : "none");
    setIpAdapterModel((current) => comfyOptions.ipAdapters.includes(current) ? current : comfyOptions.ipAdapters[0] ?? "none");
    setClipVisionModel((current) => comfyOptions.clipVisionModels.includes(current) ? current : comfyOptions.clipVisionModels[0] ?? "none");
    setControlnet((current) => comfyOptions.controlnets.includes(current) ? current : comfyOptions.controlnets[0] ?? "none");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comfyOptions, modelFamily]);

  const queue = useMutation({
    mutationFn: async () => {
      if (resolvedActiveComicId === null) throw new Error("No active comic");
      // Pre-flight: for UNET families (Anima/Krea2), block before hitting the
      // server if a required model/text-encoder/VAE file isn't in the discovered
      // ComfyUI inventory. Only when ComfyUI is reachable (comfyOptions.ok) so
      // offline/manual overrides still work. This surfaces one clear message
      // instead of ComfyUI's opaque validation error.
      if (comfyOptions.ok && MODEL_FAMILIES[modelFamily].loader.kind === "unet") {
        const effectiveSettings = model.trim()
          ? { ...endpointSettings, [`${modelFamily}Checkpoint`]: model.trim() }
          : endpointSettings;
        const missing = findMissingAssets(modelFamily, effectiveSettings, comfyOptions, {}, { vae });
        if (missing.length > 0) {
          const details = missing.map((m) => `${m.label}: "${m.filename}"`).join(", ");
          throw new Error(
            `${MODEL_FAMILIES[modelFamily].label} needs file(s) not installed in ComfyUI — ${details}. Pick installed files in Settings → Text encoder / VAE.`,
          );
        }
      }
      const composed = promptMode === "blocks"
        ? composeFinalPrompt(sections)
        : { positive: fullPrompt, negative: fullNegativePrompt };
      const params = {
        modelFamily, guidance, mossSlg,
        model, sampler, scheduler, cfg, steps, seed,
        width, height, denoise: denoiseRef.current, batch, vae, lora, loraStrength, controlnet, controlnetEnabled, controlnetImageUrl: controlnetImage, controlnetStrength, controlnetStart, controlnetEnd, upscaleModel, sections,
        ipAdapterEnabled,
        ipAdapterImageUrl: ipAdapterImage,
        ipAdapterModel,
        clipVisionModel,
        ipAdapterWeight,
        ipAdapterStart,
        ipAdapterEnd,
        maskPadding: 0,
        sourceImageUrl: mode === "img2img" ? i2iBase || selectedImage : mode === "inpaint" ? inpaintBase || selectedImage : null,
        maskImageUrl: mode === "inpaint" ? inpaintMask : null,
      };
      const body = {
        mode,
        comicId: resolvedActiveComicId,
        prompt: composed.positive,
        negativePrompt: composed.negative,
        paramsJson: JSON.stringify(params),
        imageUrl: null as string | null,
        status: "queued" as const,
        createdAt: Date.now(),
      };
      const res = await apiRequest("POST", "/api/jobs", body);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/jobs", resolvedActiveComicId] });
      toast({ title: "Queued", description: `${MODEL_FAMILIES[modelFamily].label} · ${mode} · ${model}` });
    },
    onError: (err) => {
      toast({
        title: "Could not queue generation",
        description: err instanceof Error ? err.message : "Check the current mode setup and try again.",
        variant: "destructive",
      });
    },
  });

  const sendImageToMode = (imageUrl: string, target: Mode) => {
    setSelectedImage(imageUrl);
    if (target === "img2img") setI2iBase(imageUrl);
    if (target === "inpaint") {
      setInpaintBase(imageUrl);
      setInpaintMask(null);
    }
    if (target === "draw") resetDrawing(imageUrl);
    setMode(target);
  };

  // --- Comic tab management ---

  const createComic = useMutation({
    mutationFn: async (name: string) => {
      if (isSwitchingTabRef.current) throw new Error("A comic is already being opened.");
      isSwitchingTabRef.current = true;
      setSwitchingComic(true);
      try {
        await persistCurrentComic();
        const res = await apiRequest("POST", "/api/comics", { name });
        return await res.json() as Comic;
      } finally {
        isSwitchingTabRef.current = false;
        setSwitchingComic(false);
      }
    },
    onSuccess: (comic) => {
      queryClient.setQueryData<Comic[]>(["/api/comics"], (current = []) => [...current, comic]);
      hydratedComicIdRef.current = comic.id;
      setActiveComicId(comic.id);
      applySnapshot({});
    },
    onError: (err) => {
      toast({ title: "Could not create comic", description: err instanceof Error ? err.message : "Try again.", variant: "destructive" });
    },
  });

  const renameComic = useMutation({
    mutationFn: async ({ id, name }: { id: number; name: string }) => {
      const res = await apiRequest("PATCH", `/api/comics/${id}`, { name });
      return res.json() as Promise<Comic>;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/comics"] });
    },
  });

  const switchComicTab = async (targetId: number) => {
    if (targetId === resolvedActiveComicId || isSwitchingTabRef.current) return;
    isSwitchingTabRef.current = true;
    setSwitchingComic(true);
    try {
      await persistCurrentComic();
      const res = await apiRequest("GET", `/api/comics/${targetId}`);
      const targetComic = await res.json() as Comic;
      const snapshot = JSON.parse(targetComic.snapshotJson || "{}");
      applySnapshot(snapshot);
      hydratedComicIdRef.current = targetId;
      setActiveComicId(targetId);
    } catch (err) {
      toast({ title: "Could not switch comics", description: err instanceof Error ? err.message : "Try again.", variant: "destructive" });
    } finally {
      isSwitchingTabRef.current = false;
      setSwitchingComic(false);
    }
  };

  const deleteComic = useMutation({
    mutationFn: async (id: number) => {
      if (resolvedActiveComicId === id) {
        const remaining = comicsData.find((comic) => comic.id !== id);
        if (!remaining) throw new Error("Cannot delete the last remaining comic.");
        await switchComicTab(remaining.id);
        if (hydratedComicIdRef.current === id) throw new Error("Could not open the remaining comic. Nothing was deleted.");
      }
      await apiRequest("DELETE", `/api/comics/${id}`);
      return id;
    },
    onSuccess: (id) => {
      queryClient.setQueryData<Comic[]>(["/api/comics"], (current = []) => current.filter((comic) => comic.id !== id));
    },
    onError: (err) => {
      toast({ title: "Could not delete comic", description: err instanceof Error ? err.message : "Try again.", variant: "destructive" });
    },
  });

  const sendBackFromDraw = (dataUrl: string, target: "img2img" | "inpaint" = "img2img") => {
    setGalleryByMode((prev) => ({
      ...prev,
      [target]: [{
        url: dataUrl,
        prompt: "Drawing / touch-up export",
        negativePrompt: "",
        mode: "draw",
        createdAt: Date.now(),
      }, ...prev[target]].slice(0, 24),
    }));
    setSelectedImage(dataUrl);
    if (target === "img2img") setI2iBase(dataUrl);
    else {
      setInpaintBase(dataUrl);
      setInpaintMask(null);
    }
    setMode(target);
    toast({ title: "Touch-up saved", description: `Sent to ${target}` });
  };

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden text-foreground">
      {switchingComic && <div className="fixed inset-0 z-[100] bg-background/60 flex items-center justify-center" role="status">Saving workspace…</div>}
      <TopBar
        running={jobs.filter((j) => j.status !== "done" && j.status !== "error").length}
        onQueue={() => queue.mutate()}
        queueing={queue.isPending}
        disabled={hydratedComicIdRef.current === null || switchingComic}
        mode={mode}
        endpointSettings={endpointSettings}
      />

      {/* Comic tabs bar */}
      <div className="flex shrink-0 border-b border-border bg-background/80">
        <PanelToggle panel={layout.left} />
        <ComicTabBar
          comics={comicsData}
          activeComicId={resolvedActiveComicId}
          renamingTabId={renamingTabId}
          renamingTabValue={renamingTabValue}
          activeView={view}
          onTabClick={(id) => { layout.dismiss(); setViewAndPersist("comic"); void switchComicTab(id); }}
          onTestingTabClick={() => { layout.dismiss(); setViewAndPersist("testing"); }}
          onAddComic={() => {
            layout.dismiss();
            const next = comicsData.length + 1;
            createComic.mutate(`Comic ${next}`);
          }}
          onRenameStart={(comic) => { setRenamingTabId(comic.id); setRenamingTabValue(comic.name); }}
          onRenameChange={setRenamingTabValue}
          onRenameCommit={() => {
            if (renamingTabId !== null && renamingTabValue.trim()) {
              renameComic.mutate({ id: renamingTabId, name: renamingTabValue.trim() });
            }
            setRenamingTabId(null);
            setRenamingTabValue("");
          }}
          onRenameCancel={() => { setRenamingTabId(null); setRenamingTabValue(""); }}
          onDeleteComic={(id) => deleteComic.mutate(id)}
        />
        <PanelToggle panel={layout.right} />
      </div>

      <div className="relative flex min-h-0 flex-1">
        {layout.activeDrawer && (
          <div className="absolute inset-0 z-30 bg-black/50" aria-hidden="true" onClick={layout.dismiss} data-testid="panel-backdrop" />
        )}
        <StudioPanel panel={layout.left}>
          <ControlsPanel
            modelFamily={modelFamily} setModelFamily={setModelFamily}
            mossSlg={mossSlg} setMossSlg={setMossSlg}
            guidance={guidance} setGuidance={setGuidance}
            model={model} setModel={setModel}
            sampler={sampler} setSampler={setSampler}
            scheduler={scheduler} setScheduler={setScheduler}
            vae={vae} setVae={setVae}
            lora={lora} setLora={setLora}
            loraStrength={loraStrength} setLoraStrength={setLoraStrength}
            controlnet={controlnet} setControlnet={setControlnet}
            controlnetEnabled={controlnetEnabled} setControlnetEnabled={setControlnetEnabled}
            controlnetImage={controlnetImage} setControlnetImage={setControlnetImage}
            controlnetStrength={controlnetStrength} setControlnetStrength={setControlnetStrength}
            controlnetStart={controlnetStart} setControlnetStart={setControlnetStart}
            controlnetEnd={controlnetEnd} setControlnetEnd={setControlnetEnd}
            controlnetCollapsed={controlnetCollapsed} setControlnetCollapsed={setControlnetCollapsed}
            upscaleModel={upscaleModel} setUpscaleModel={setUpscaleModel}
            ipAdapterEnabled={ipAdapterEnabled} setIpAdapterEnabled={setIpAdapterEnabled}
            ipAdapterImage={ipAdapterImage} setIpAdapterImage={setIpAdapterImage}
            ipAdapterModel={ipAdapterModel} setIpAdapterModel={setIpAdapterModel}
            clipVisionModel={clipVisionModel} setClipVisionModel={setClipVisionModel}
            ipAdapterWeight={ipAdapterWeight} setIpAdapterWeight={setIpAdapterWeight}
            ipAdapterStart={ipAdapterStart} setIpAdapterStart={setIpAdapterStart}
            ipAdapterEnd={ipAdapterEnd} setIpAdapterEnd={setIpAdapterEnd}
            ipAdapterCollapsed={ipAdapterCollapsed} setIpAdapterCollapsed={setIpAdapterCollapsed}
            cfg={cfg} setCfg={setCfg}
            steps={steps} setSteps={setSteps}
            seed={seed} setSeed={setSeed}
            width={width} setWidth={setWidth}
            height={height} setHeight={setHeight}
            denoise={denoise} setDenoise={setDenoise}
            batch={batch} setBatch={setBatch}
            mode={mode}
            jobs={jobs}
            endpointSettings={endpointSettings}
            onSaveEndpointSettings={(next) => saveEndpointSettings.mutate(next)}
            savingEndpointSettings={saveEndpointSettings.isPending}
            comfyOptions={comfyOptions}
            loadingComfyOptions={loadingComfyOptions}
            onRefreshComfyOptions={() => refetchComfyOptions()}
            projects={projects}
            projectName={projectName}
            setProjectName={setProjectName}
            selectedProjectId={selectedProjectId}
            setSelectedProjectId={setSelectedProjectId}
            onSaveProject={() => saveProject.mutate()}
            savingProject={saveProject.isPending}
            onLoadProject={() => { layout.dismiss(); loadSelectedProject(); }}
            onNewProject={startNewProject}
            onDeleteProject={() => selectedProject && deleteProject.mutate(selectedProject.id)}
            deletingProject={deleteProject.isPending}
          />
        </StudioPanel>

        <main ref={layout.workspace} className="flex min-h-0 min-w-0 flex-1 flex-col [container-type:inline-size]">
          {view === "testing" && (
            <TestingView
              modelFamily={modelFamily}
              comfyOptions={comfyOptions}
              selectedTestModels={selectedTestModels}
              onSelectedTestModelsChange={setSelectedTestModels}
              testRunId={testRunId}
              onRunComparison={(newTestRunId) => {
                setTestRunIdAndPersist(newTestRunId);
              }}
              onNewRun={() => setTestRunIdAndPersist(null)}
              buildBaseParams={() => {
                const composed = promptMode === "blocks"
                  ? composeFinalPrompt(sections)
                  : { positive: fullPrompt, negative: fullNegativePrompt };
                return {
                  params: {
                    modelFamily, guidance, mossSlg,
                    sampler, scheduler, cfg, steps, seed,
                    width, height, denoise: denoiseRef.current, batch, vae, lora, loraStrength,
                    controlnet, controlnetEnabled, controlnetImageUrl: controlnetImage, controlnetStrength, controlnetStart, controlnetEnd,
                    upscaleModel, sections,
                    ipAdapterEnabled,
                    ipAdapterImageUrl: ipAdapterImage,
                    ipAdapterModel,
                    clipVisionModel,
                    ipAdapterWeight,
                    ipAdapterStart,
                    ipAdapterEnd,
                    maskPadding: 0,
                    sourceImageUrl: null,
                    maskImageUrl: null,
                  },
                  prompt: composed.positive,
                  negativePrompt: composed.negative,
                };
              }}
              batch={batch}
            />
          )}
            <div className={view === "testing" ? "hidden" : "flex flex-col flex-1 min-h-0"}>
              {/* Tabs */}
              <div className="shrink-0 border-b border-border bg-background/60 px-3 py-2">
                <Tabs value={mode} onValueChange={(v) => setMode(v as Mode)}>
                  <TabsList className="studio-modes h-auto max-w-full bg-card/60" data-testid="tabs-mode">
                    <TabsTrigger value="text2image" data-testid="tab-text2image">
                      <Wand2 className="h-3.5 w-3.5 mr-1.5" /> text2image
                    </TabsTrigger>
                    <TabsTrigger value="img2img" data-testid="tab-img2img">
                      <ImageIcon className="h-3.5 w-3.5 mr-1.5" /> img2img
                    </TabsTrigger>
                    <TabsTrigger value="inpaint" data-testid="tab-inpaint">
                      <Eraser className="h-3.5 w-3.5 mr-1.5" /> inpainting
                    </TabsTrigger>
                    <TabsTrigger value="draw" data-testid="tab-draw">
                      <Brush className="h-3.5 w-3.5 mr-1.5" /> drawing / touch-up
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>

              <div className={`min-h-0 flex-1 overflow-y-auto ${mode === "draw" ? "" : "studio-editors"}`}>
                {/* Canvas / preview area */}
                <div className={mode === "draw" ? "h-full p-3" : "studio-preview min-w-0 p-3"}>
                  <div className={mode === "draw" ? "block h-full" : "hidden"}>
                    <DrawCanvas
                      ref={drawRef}
                      baseImage={drawBase}
                      initialDocument={drawDocument}
                      documentKey={drawDocumentKey}
                      active={view === "comic" && mode === "draw" && !layout.activeDrawer}
                      onSend={(d, target) => sendBackFromDraw(d, target)}
                      defaultWidth={width}
                      defaultHeight={height}
                    />
                  </div>
                  <div className={mode === "draw" ? "hidden" : "block"}>
                    <WorkspacePreview
                      mode={mode}
                      selectedImage={selectedImage}
                      i2iBase={i2iBase}
                      inpaintBase={inpaintBase}
                      inpaintMask={inpaintMask}
                      gallery={activeGallery}
                      jobs={jobs}
                      onOpenViewer={(index) => setViewerState({ mode: activeGalleryMode, index })}
                      onSendImageTo={sendImageToMode}
                      onSetI2i={(url) => setI2iBase(url)}
                      onSetInpaint={(url) => {
                        setInpaintBase(url);
                        setInpaintMask(null);
                      }}
                      onMaskChange={setInpaintMask}
                    />
                  </div>
                </div>

                <div className={mode === "draw" ? "hidden" : "studio-prompts min-w-0 border-t border-border p-3"}>
                  <PromptWorkspace
                    promptMode={promptMode}
                    onPromptModeChange={setPromptMode}
                    sections={sections}
                    onSectionsChange={setSections}
                    fullPrompt={fullPrompt}
                    onFullPromptChange={setFullPrompt}
                    fullNegativePrompt={fullNegativePrompt}
                    onFullNegativePromptChange={setFullNegativePrompt}
                    onMoveBlocksToFull={() => {
                      const composed = composeFinalPrompt(sections);
                      setFullPrompt(composed.positive);
                      setFullNegativePrompt(composed.negative);
                      setPromptMode("full");
                      toast({ title: "Moved to full prompt", description: "The composed positive and negative prompts are now editable in Full Prompt mode." });
                    }}
                  />
                </div>
              </div>
            </div>
        </main>

        <StudioPanel panel={layout.right}>
          <ComicRail
            comicId={resolvedActiveComicId}
            selectedImage={selectedImage}
            onViewImage={(index) => { layout.dismiss(); setComicViewerIndex(index); }}
            onSendBack={(url, target) => {
              layout.dismiss();
              setSelectedImage(url);
              if (target === "img2img") setI2iBase(url);
              else if (target === "inpaint") {
                setInpaintBase(url);
                setInpaintMask(null);
              }
              else resetDrawing(url);
              setMode(target);
            }}
          />
        </StudioPanel>
      </div>
      {viewerState !== null && galleryByMode[viewerState.mode]?.[viewerState.index] && (
        <ImageViewer
          items={galleryByMode[viewerState.mode]}
          index={viewerState.index}
          onIndexChange={(index) => setViewerState({ ...viewerState, index })}
          onClose={() => setViewerState(null)}
          onSendTo={(url, target) => {
            sendImageToMode(url, target);
            setViewerState(null);
          }}
          onAddToComic={(_url, item) => addViewedImageToComic.mutate(item)}
          addingToComic={addViewedImageToComic.isPending}
          onEditLettering={async (item) => {
            await openImageLettering(item);
            setViewerState(null);
          }}
          onUseAsIpAdapter={(url) => {
            setIpAdapterImage(url);
            setIpAdapterEnabled(true);
            setViewerState(null);
          }}
          onUseAsControlNet={(url) => {
            setControlnetImage(url);
            setControlnetEnabled(true);
            setViewerState(null);
          }}
        />
      )}
      {comicViewerIndex !== null && panels[comicViewerIndex] && (
        <ImageViewer
          items={panels.map((panel, index) => {
            let meta: Partial<GalleryItem> = {};
            if (panel.metadataJson) {
              try {
                const m = JSON.parse(panel.metadataJson) as Record<string, unknown>;
                meta = {
                  prompt: typeof m.prompt === "string" ? m.prompt : undefined,
                  negativePrompt: typeof m.negativePrompt === "string" ? m.negativePrompt : undefined,
                  model: typeof m.model === "string" ? m.model : undefined,
                  sampler: typeof m.sampler === "string" ? m.sampler : undefined,
                  scheduler: typeof m.scheduler === "string" ? m.scheduler : undefined,
                  steps: typeof m.steps === "number" ? m.steps : undefined,
                  cfg: typeof m.cfg === "number" ? m.cfg : undefined,
                  seed: typeof m.seed === "number" ? m.seed : undefined,
                  width: typeof m.width === "number" ? m.width : undefined,
                  height: typeof m.height === "number" ? m.height : undefined,
                  denoise: typeof m.denoise === "number" ? m.denoise : undefined,
                  mode: typeof m.mode === "string" ? m.mode : undefined,
                  jobId: typeof m.jobId === "number" ? m.jobId : undefined,
                  createdAt: typeof m.createdAt === "number" ? m.createdAt : undefined,
                };
              } catch {
                // ignore malformed metadata
              }
            }
            return {
              url: panel.imageUrl,
              prompt: meta.prompt || panel.caption || "Comic panel",
              negativePrompt: meta.negativePrompt || "",
              filename: `comic_panel_${index + 1}.png`,
              mode: meta.mode || "comic",
              panelId: panel.id,
              ...meta,
            };
          })}
          index={comicViewerIndex}
          onIndexChange={setComicViewerIndex}
          onClose={() => setComicViewerIndex(null)}
          onSendTo={(url, target) => {
            sendImageToMode(url, target);
            setComicViewerIndex(null);
          }}
          onAddToComic={(_url, item) => addViewedImageToComic.mutate(item)}
          addingToComic={addViewedImageToComic.isPending}
          onEditLettering={(item) => {
            const panel = typeof item.panelId === "number" ? panels.find((p) => p.id === item.panelId) : panels[comicViewerIndex];
            if (panel) openPanelLettering(panel);
            setComicViewerIndex(null);
          }}
          onUseAsIpAdapter={(url) => {
            setIpAdapterImage(url);
            setIpAdapterEnabled(true);
            setComicViewerIndex(null);
          }}
          onUseAsControlNet={(url) => {
            setControlnetImage(url);
            setControlnetEnabled(true);
            setComicViewerIndex(null);
          }}
        />
      )}
      {letteringPanel && (
        <div className="fixed inset-0 z-[60] bg-background/92 backdrop-blur-md flex items-center justify-center p-3" data-testid="dialog-viewer-lettering">
          <div className="absolute inset-0" onClick={() => setLetteringPanel(null)} />
          <div className="relative w-full max-w-5xl max-h-[94vh] overflow-auto rounded-lg border border-border bg-card shadow-2xl p-5">
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <div className="text-lg font-semibold">Panel lettering</div>
                <div className="text-xs text-muted-foreground mt-1">Add or edit text, captions, and speech bubbles for this comic panel.</div>
              </div>
              <Button type="button" size="sm" variant="outline" className="h-8 w-8 p-0" onClick={() => setLetteringPanel(null)} data-testid="button-close-viewer-lettering">
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
            <LetteringEditor
              panel={letteringPanel}
              bubbles={letteringDraft}
              selectedId={selectedLetteringId}
              selectedBubble={letteringDraft.find((item) => item.id === selectedLetteringId) || null}
              onSelect={setSelectedLetteringId}
              onAdd={addLetteringBubble}
              onChange={(id, patch) => setLetteringDraft((items) => items.map((item) => item.id === id ? { ...item, ...patch } : item))}
              onRemove={(id) => {
                setLetteringDraft((items) => items.filter((item) => item.id !== id));
                if (selectedLetteringId === id) setSelectedLetteringId(null);
              }}
              onSave={() => updatePanelLettering.mutate({ id: letteringPanel.id, bubbles: letteringDraft })}
              saving={updatePanelLettering.isPending}
            />
          </div>
        </div>
      )}
    </div>
  );
}

// --- Testing View ---
function TestingView({
  modelFamily,
  comfyOptions,
  selectedTestModels,
  onSelectedTestModelsChange,
  testRunId,
  onRunComparison,
  onNewRun,
  buildBaseParams,
  batch,
}: {
  modelFamily: ModelFamilyId;
  comfyOptions: ComfyOptions;
  selectedTestModels: string[];
  onSelectedTestModelsChange: (models: string[]) => void;
  testRunId: number | null;
  onRunComparison: (testRunId: number) => void;
  onNewRun: () => void;
  buildBaseParams: () => { params: Record<string, unknown>; prompt: string; negativePrompt: string };
  batch: number;
}) {
  const { toast } = useToast();
  const [testViewerState, setTestViewerState] = useState<{ items: GalleryItem[]; index: number } | null>(null);

  const discovered = modelsForFamily(modelFamily, comfyOptions);
  const modelOptions = discovered.length ? discovered : MODEL_FAMILIES[modelFamily].modelVariants ?? [MODEL_FAMILIES[modelFamily].defaultCheckpoint];

  const toggleModel = (model: string) => {
    onSelectedTestModelsChange(
      selectedTestModels.includes(model)
        ? selectedTestModels.filter((m) => m !== model)
        : [...selectedTestModels, model]
    );
  };

  const selectAll = () => onSelectedTestModelsChange([...modelOptions]);
  const clearAll = () => onSelectedTestModelsChange([]);

  const { data: testJobs = [], isFetching: fetchingTestJobs } = useQuery<Job[]>({
    queryKey: ["/api/test-jobs", testRunId],
    queryFn: async () => {
      if (testRunId === null) return [];
      const res = await apiRequest("GET", `/api/test-jobs?testRunId=${testRunId}`, undefined);
      return res.json() as Promise<Job[]>;
    },
    enabled: testRunId !== null,
    refetchInterval: (query) => {
      const data = query.state.data as Job[] | undefined;
      if (!data) return 1500;
      const anyActive = data.some((j) => j.status === "queued" || j.status === "running");
      return anyActive ? 1500 : false;
    },
  });

  const runComparison = useMutation({
    mutationFn: async () => {
      if (selectedTestModels.some((model) => !modelOptions.includes(model))) throw new Error("Choose models for the current family again.");
      if (selectedTestModels.length === 0) throw new Error("Select at least one model.");
      const newTestRunId = Date.now();
      const base = buildBaseParams();
      await Promise.all(
        selectedTestModels.map((testModel) =>
          apiRequest("POST", "/api/jobs", {
            mode: "text2image",
            comicId: null,
            testRunId: newTestRunId,
            testModel,
            paramsJson: JSON.stringify({ ...base.params, model: testModel }),
            prompt: base.prompt,
            negativePrompt: base.negativePrompt,
            imageUrl: null,
            status: "queued",
            createdAt: Date.now(),
          })
        )
      );
      return newTestRunId;
    },
    onSuccess: (newTestRunId) => {
      onRunComparison(newTestRunId);
      queryClient.invalidateQueries({ queryKey: ["/api/test-jobs", newTestRunId] });
      toast({
        title: "Queued",
        description: `Queued ${selectedTestModels.length} model${selectedTestModels.length > 1 ? "s" : ""} × batch ${batch} = ${selectedTestModels.length * batch} image${selectedTestModels.length * batch > 1 ? "s" : ""}.`,
      });
    },
    onError: (err) => {
      toast({
        title: "Could not queue comparison",
        description: err instanceof Error ? err.message : "Try again.",
        variant: "destructive",
      });
    },
  });

  // Group test jobs by model
  const jobsByModel = useMemo(() => {
    const map = new Map<string, Job[]>();
    for (const job of testJobs) {
      const key = job.testModel || "unknown";
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(job);
    }
    return map;
  }, [testJobs]);

  const hasResults = testJobs.length > 0;
  const anyRunning = testJobs.some((j) => j.status === "queued" || j.status === "running");
  void fetchingTestJobs;

  return (
    <div className="flex-1 min-h-0 flex flex-col" data-testid="testing-view">
      <div className="shrink-0 border-b border-border bg-background/60 px-4 py-3 flex flex-wrap items-center gap-3">
        <FlaskConical className="h-4 w-4 text-vermillion flex-shrink-0" />
        <span className="text-sm font-medium">Model comparison</span>
        {anyRunning && <span className="text-[11px] font-mono text-amber-400 animate-pulse">· running…</span>}
        <div className="ml-auto flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 text-xs"
            onClick={onNewRun}
            data-testid="button-testing-new-run"
          >
            New run
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-8 bg-vermillion text-primary-foreground hover:bg-vermillion/90 text-xs"
            onClick={() => runComparison.mutate()}
            disabled={selectedTestModels.length === 0 || runComparison.isPending}
            data-testid="button-testing-run"
          >
            <FlaskConical className="h-3.5 w-3.5 mr-1.5" />
            Run comparison
          </Button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto [overflow-wrap:anywhere]">
        <div className="p-4 flex flex-col gap-4">
          {/* Model multi-select */}
          <div className="rounded-md border border-border bg-card/40 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <span className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground">{MODEL_FAMILIES[modelFamily].label} models to compare</span>
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" variant="ghost" className="h-6 text-[11px] px-2" onClick={selectAll}>Select all</Button>
                <Button type="button" size="sm" variant="ghost" className="h-6 text-[11px] px-2" onClick={clearAll}>Clear</Button>
              </div>
            </div>
            <div className="flex flex-col gap-2">
              {modelOptions.map((m) => (
                <div key={m} className="flex items-center gap-2">
                  <Checkbox
                    id={`test-model-${m}`}
                    checked={selectedTestModels.includes(m)}
                    onCheckedChange={() => toggleModel(m)}
                  />
                  <label
                    htmlFor={`test-model-${m}`}
                    className="text-xs font-mono cursor-pointer select-none"
                  >
                    {m}
                  </label>
                </div>
              ))}
              {modelOptions.length === 0 && (
                <div className="text-xs text-muted-foreground italic">No checkpoints found. Refresh ComfyUI options in Settings.</div>
              )}
            </div>
            {selectedTestModels.length > 0 && (
              <div className="mt-2 text-[11px] text-muted-foreground">
                {selectedTestModels.length} model{selectedTestModels.length > 1 ? "s" : ""} × batch {batch} = {selectedTestModels.length * batch} image{selectedTestModels.length * batch > 1 ? "s" : ""}
              </div>
            )}
          </div>

          {/* Results */}
          {!hasResults && testRunId === null && (
            <div className="rounded-md border border-border bg-card/40 p-6 text-center text-xs text-muted-foreground">
              Select models and click "Run comparison" to generate images side by side.
            </div>
          )}
          {testRunId !== null && !hasResults && (
            <div className="rounded-md border border-border bg-card/40 p-6 text-center text-xs text-muted-foreground">
              Loading results…
            </div>
          )}

          {hasResults && (
            <div className="flex flex-col gap-6">
              <div className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground">
                Run #{testRunId} · {testJobs.length} job{testJobs.length > 1 ? "s" : ""} · click thumbnail to enlarge
              </div>
              {Array.from(jobsByModel.entries()).map(([modelName, modelJobs]) => {
                const allImages: GalleryItem[] = modelJobs.flatMap((job) => galleryItemsForJob(job));
                const isModelRunning = modelJobs.some((j) => j.status === "queued" || j.status === "running");
                const hasError = modelJobs.some((j) => j.status === "error");
                const errorMsg = modelJobs.find((j) => j.status === "error")?.errorMessage;

                return (
                  <div key={modelName} className="rounded-md border border-border bg-card/40">
                    <div className="px-3 py-2 border-b border-border flex items-center gap-2">
                      <span className="text-xs font-mono font-medium truncate">{modelName}</span>
                      {isModelRunning && (
                        <span className="flex items-center gap-1 text-[11px] text-amber-400">
                          <Loader2 className="h-3 w-3 animate-spin" /> running…
                        </span>
                      )}
                      {hasError && !isModelRunning && (
                        <Badge variant="destructive" className="text-[10px]">error</Badge>
                      )}
                      {!isModelRunning && !hasError && allImages.length > 0 && (
                        <Badge variant="outline" className="text-[10px]">{allImages.length} image{allImages.length > 1 ? "s" : ""}</Badge>
                      )}
                    </div>
                    {hasError && errorMsg && (
                      <div className="px-3 py-2 text-xs text-destructive">{errorMsg}</div>
                    )}
                    {allImages.length > 0 ? (
                      <div className="p-3 grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-2">
                        {allImages.map((item, idx) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => setTestViewerState({ items: allImages, index: idx })}
                            className="relative aspect-[3/4] rounded-md overflow-hidden border bg-card hover-elevate border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vermillion"
                            data-testid={`test-thumb-${modelName}-${idx}`}
                          >
                            <img src={item.url} alt="" className="absolute inset-0 w-full h-full object-cover" loading="lazy" decoding="async" />
                            {item.jobId && (
                              <div className="absolute top-1 left-1 px-1 py-0.5 rounded-sm bg-background/85 border border-vermillion/50 text-vermillion text-[9px] font-mono uppercase tracking-wider">
                                #{item.jobId}{typeof item.batchIndex === "number" ? `.${item.batchIndex + 1}` : ""}
                              </div>
                            )}
                          </button>
                        ))}
                      </div>
                    ) : (
                      !isModelRunning && !hasError && (
                        <div className="p-4 text-xs text-muted-foreground italic">No images yet.</div>
                      )
                    )}
                    {isModelRunning && allImages.length === 0 && (
                      <div className="p-4 flex items-center gap-2 text-xs text-muted-foreground">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        Generating…
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Test image viewer — no Add-to-comic */}
      {testViewerState !== null && testViewerState.items[testViewerState.index] && (
        <ImageViewer
          items={testViewerState.items}
          index={testViewerState.index}
          onIndexChange={(idx) => setTestViewerState({ ...testViewerState, index: idx })}
          onClose={() => setTestViewerState(null)}
          onSendTo={() => setTestViewerState(null)}
          onAddToComic={() => { /* no-op: testing sandbox */ }}
          addingToComic={false}
          hideAddToComic
          onUseAsIpAdapter={() => setTestViewerState(null)}
          onUseAsControlNet={() => setTestViewerState(null)}
        />
      )}
    </div>
  );
}

// --- Comic Tab Bar component ---
function ComicTabBar({
  comics,
  activeComicId,
  renamingTabId,
  renamingTabValue,
  activeView,
  onTabClick,
  onTestingTabClick,
  onAddComic,
  onRenameStart,
  onRenameChange,
  onRenameCommit,
  onRenameCancel,
  onDeleteComic,
}: {
  comics: Comic[];
  activeComicId: number | null;
  renamingTabId: number | null;
  renamingTabValue: string;
  activeView: "comic" | "testing";
  onTabClick: (id: number) => void;
  onTestingTabClick: () => void;
  onAddComic: () => void;
  onRenameStart: (comic: Comic) => void;
  onRenameChange: (value: string) => void;
  onRenameCommit: () => void;
  onRenameCancel: () => void;
  onDeleteComic: (id: number) => void;
}) {
  return (
    <div
      className="flex min-w-0 flex-1 items-end gap-0 px-2 pt-1 overflow-x-auto overflow-y-hidden"
      data-testid="comic-tab-bar"
      style={{ minHeight: 36 }}
    >
      {comics.map((comic) => {
        const isActive = comic.id === activeComicId && activeView === "comic";
        const isRenaming = comic.id === renamingTabId;
        return (
          <div
            key={comic.id}
            className={`group relative flex items-center gap-1 px-3 py-1.5 rounded-t-md border border-b-0 border-border mr-0.5 cursor-pointer select-none min-w-0 max-w-[180px] shrink-0 ${
              isActive
                ? "bg-background text-foreground border-b-background z-10"
                : "bg-sidebar/60 text-muted-foreground hover:bg-sidebar/90"
            }`}
            onClick={() => { if (!isRenaming) onTabClick(comic.id); }}
            data-testid={`comic-tab-${comic.id}`}
          >
            {isRenaming ? (
              <Input
                autoFocus
                value={renamingTabValue}
                onChange={(e) => onRenameChange(e.target.value)}
                onBlur={onRenameCommit}
                onKeyDown={(e) => {
                  if (e.key === "Enter") { e.preventDefault(); onRenameCommit(); }
                  if (e.key === "Escape") { e.preventDefault(); onRenameCancel(); }
                }}
                className="h-5 px-1 py-0 text-xs w-28 bg-background"
                data-testid={`comic-tab-rename-input-${comic.id}`}
                onClick={(e) => e.stopPropagation()}
              />
            ) : (
              <span
                className="text-xs truncate max-w-[120px]"
                onDoubleClick={(e) => { e.stopPropagation(); onRenameStart(comic); }}
                data-testid={`comic-tab-name-${comic.id}`}
              >
                {comic.name}
              </span>
            )}
            {comics.length > 1 && (
              <button
                type="button"
                className="ml-1 h-4 w-4 flex items-center justify-center rounded-sm opacity-0 group-hover:opacity-100 hover:bg-destructive/20 hover:text-destructive transition-opacity shrink-0"
                onClick={(e) => { e.stopPropagation(); onDeleteComic(comic.id); }}
                data-testid={`comic-tab-close-${comic.id}`}
                aria-label={`Close ${comic.name}`}
              >
                <X className="h-2.5 w-2.5" />
              </button>
            )}
          </div>
        );
      })}
      <button
        type="button"
        className="flex items-center justify-center h-7 w-7 rounded-t-md border border-b-0 border-border bg-sidebar/60 hover:bg-sidebar/90 text-muted-foreground shrink-0 mb-0"
        onClick={onAddComic}
        data-testid="comic-tab-add"
        aria-label="New comic"
      >
        <Plus className="h-3 w-3" />
      </button>
      {/* Separator + Testing tab */}
      <div className="flex items-end ml-2">
        <div className="h-5 w-px bg-border self-center mr-2" />
        <button
          type="button"
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-t-md border border-b-0 border-border shrink-0 cursor-pointer select-none text-xs ${
            activeView === "testing"
              ? "bg-background text-vermillion border-b-background z-10"
              : "bg-sidebar/60 text-muted-foreground hover:bg-sidebar/90"
          }`}
          onClick={onTestingTabClick}
          data-testid="testing-tab"
          aria-label="Testing"
        >
          <FlaskConical className="h-3.5 w-3.5" />
          Testing
        </button>
      </div>
    </div>
  );
}

function PromptWorkspace({
  promptMode,
  onPromptModeChange,
  sections,
  onSectionsChange,
  fullPrompt,
  onFullPromptChange,
  fullNegativePrompt,
  onFullNegativePromptChange,
  onMoveBlocksToFull,
}: {
  promptMode: "blocks" | "full";
  onPromptModeChange: (mode: "blocks" | "full") => void;
  sections: PromptSections;
  onSectionsChange: (sections: PromptSections) => void;
  fullPrompt: string;
  onFullPromptChange: (value: string) => void;
  fullNegativePrompt: string;
  onFullNegativePromptChange: (value: string) => void;
  onMoveBlocksToFull: () => void;
}) {
  return (
    <div className="flex flex-col gap-3" data-testid="prompt-workspace">
      <div className="flex rounded-md border border-border overflow-hidden bg-card/50">
        <Button
          type="button"
          size="sm"
          variant={promptMode === "full" ? "default" : "ghost"}
          aria-pressed={promptMode === "full"}
          className="h-8 flex-1 rounded-none"
          onClick={() => onPromptModeChange("full")}
          data-testid="button-prompt-mode-full"
        >
          Full prompt
        </Button>
        <Button
          type="button"
          size="sm"
          variant={promptMode === "blocks" ? "default" : "ghost"}
          aria-pressed={promptMode === "blocks"}
          className="h-8 flex-1 rounded-none"
          onClick={() => onPromptModeChange("blocks")}
          data-testid="button-prompt-mode-blocks"
        >
          Prompt blocks
        </Button>
      </div>
      {promptMode === "blocks" && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="min-h-8 whitespace-normal justify-center text-[11px]"
          onClick={onMoveBlocksToFull}
          data-testid="button-move-blocks-to-full"
        >
          <ArrowLeft className="h-3.5 w-3.5 mr-1.5" /> Move composed prompt to Full prompt
        </Button>
      )}
      {promptMode === "blocks" ? (
        <PromptBuilder sections={sections} onChange={onSectionsChange} />
      ) : (
        <div className="flex flex-col gap-3 rounded-md border border-border bg-card/40 p-3" data-testid="full-prompt-editor">
          <div>
            <Label className="text-[10px] uppercase tracking-widest text-muted-foreground">Positive prompt</Label>
            <Textarea
              value={fullPrompt}
              onChange={(e) => onFullPromptChange(e.target.value)}
              placeholder="Write one normal positive prompt here…"
              className="mt-1 min-h-[180px] resize-y text-xs"
              data-testid="textarea-full-prompt"
            />
          </div>
          <div>
            <Label className="text-[10px] uppercase tracking-widest text-muted-foreground">Negative prompt</Label>
            <Textarea
              value={fullNegativePrompt}
              onChange={(e) => onFullNegativePromptChange(e.target.value)}
              placeholder="Negative prompt…"
              className="mt-1 min-h-[96px] resize-y text-xs"
              data-testid="textarea-full-negative-prompt"
            />
          </div>
        </div>
      )}
    </div>
  );
}

// ----------------------------- Top bar -----------------------------
function TopBar({
  running,
  onQueue,
  queueing,
  disabled,
  mode,
  endpointSettings,
}: {
  running: number;
  onQueue: () => void;
  queueing: boolean;
  disabled: boolean;
  mode: Mode;
  endpointSettings: EndpointSettings;
}) {
  return (
    <header className="h-14 flex-shrink-0 border-b border-border bg-[hsl(var(--ink))]/90 backdrop-blur px-3 sm:px-4 flex items-center gap-3 sm:gap-4">
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="inline-flex h-8 w-8 flex-shrink-0 items-center justify-center" aria-label="Panel Maker Studio logo">
          <svg viewBox="0 0 64 64" className="h-8 w-8" role="img" aria-hidden="true">
            <rect width="64" height="64" rx="14" fill="#0F0F14" />
            <rect x="22" y="17" width="26" height="31" rx="5" fill="#1A1A24" stroke="#2D2D3D" strokeWidth="3" />
            <rect x="16" y="11" width="26" height="31" rx="5" fill="#1A1A24" stroke="#7C5CBF" strokeWidth="3" />
            <path d="M22 20h14M22 27h7M32 27h4M22 34h14" stroke="#2D2D3D" strokeWidth="3" strokeLinecap="round" />
            <circle cx="40" cy="41" r="10" fill="#55D6A7" stroke="#0F0F14" strokeWidth="3" />
            <path d="M36.5 45.5v-9h5c2.7 0 4.5 1.7 4.5 4s-1.8 5-4.5 5h-5Zm2.8-2.7h1.9c1.3 0 2-.8 2-2s-.7-1.8-2-1.8h-1.9v3.8Z" fill="#0F0F14" />
          </svg>
        </span>
        <div className="leading-tight min-w-0">
          <div className="font-display text-base text-foreground truncate">Panel Maker Studio</div>
          <div className="hidden min-[380px]:block text-[10px] uppercase tracking-[0.22em] text-muted-foreground truncate">AI comic panel studio</div>
        </div>
      </div>

      <div className="hidden lg:flex min-w-0 items-center gap-1 ml-2">
        <Pill icon={<Cpu className="h-3 w-3" />} label="ComfyUI" sub={endpointSettings.comfyUrl.replace(/^https?:\/\//, "")} tone="off" testId="pill-comfy" />
      </div>

      <div className="ml-auto flex items-center gap-2">
        <Badge variant="outline" className="font-mono text-[10px] hidden sm:inline-flex" data-testid="badge-running-jobs">
          {running} active
        </Badge>
        <Button
          onClick={onQueue}
          disabled={disabled || queueing || mode === "draw"}
          className="bg-vermillion text-primary-foreground hover:bg-vermillion/90 h-9 px-3 sm:px-4"
          data-testid="button-generate"
        >
          <Wand2 className="h-3.5 w-3.5 sm:mr-1.5" />
          <span className="hidden sm:inline">{queueing ? "Queueing…" : mode === "draw" ? "Drawing mode" : `Generate (${mode})`}</span>
          <span className="sm:hidden">{queueing ? "…" : "Generate"}</span>
        </Button>
      </div>
    </header>
  );
}

function Pill({ icon, label, sub, tone, testId }: { icon: React.ReactNode; label: string; sub: string; tone: "on" | "off"; testId?: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2 px-2 py-1 rounded-md border border-border bg-card/40" data-testid={testId}>
      <span className={tone === "on" ? "text-vermillion" : "text-muted-foreground"}>{icon}</span>
      <div className="min-w-0 leading-tight">
        <div className="text-[11px] font-medium">{label}</div>
        <div className="truncate text-[9px] text-muted-foreground font-mono" title={sub}>{sub}</div>
      </div>
      <span className={`h-1.5 w-1.5 rounded-full ${tone === "on" ? "bg-vermillion" : "bg-muted-foreground/40"}`} />
    </div>
  );
}

// ----------------------------- Controls panel -----------------------------
interface ControlsProps {
  modelFamily: ModelFamilyId; setModelFamily: (v: ModelFamilyId) => void;
  mossSlg: boolean; setMossSlg: (value: boolean) => void;
  guidance: number; setGuidance: (v: number) => void;
  model: string; setModel: (v: string) => void;
  sampler: string; setSampler: (v: string) => void;
  scheduler: string; setScheduler: (v: string) => void;
  vae: string; setVae: (v: string) => void;
  lora: string; setLora: (v: string) => void;
  loraStrength: number; setLoraStrength: (v: number) => void;
  controlnet: string; setControlnet: (v: string) => void;
  controlnetEnabled: boolean; setControlnetEnabled: (v: boolean) => void;
  controlnetImage: string | null; setControlnetImage: (v: string | null) => void;
  controlnetStrength: number; setControlnetStrength: (v: number) => void;
  controlnetStart: number; setControlnetStart: (v: number) => void;
  controlnetEnd: number; setControlnetEnd: (v: number) => void;
  controlnetCollapsed: boolean; setControlnetCollapsed: (v: boolean) => void;
  upscaleModel: string; setUpscaleModel: (v: string) => void;
  ipAdapterEnabled: boolean; setIpAdapterEnabled: (v: boolean) => void;
  ipAdapterImage: string | null; setIpAdapterImage: (v: string | null) => void;
  ipAdapterModel: string; setIpAdapterModel: (v: string) => void;
  clipVisionModel: string; setClipVisionModel: (v: string) => void;
  ipAdapterWeight: number; setIpAdapterWeight: (v: number) => void;
  ipAdapterStart: number; setIpAdapterStart: (v: number) => void;
  ipAdapterEnd: number; setIpAdapterEnd: (v: number) => void;
  ipAdapterCollapsed: boolean; setIpAdapterCollapsed: (v: boolean) => void;
  cfg: number; setCfg: (v: number) => void;
  steps: number; setSteps: (v: number) => void;
  seed: number; setSeed: (v: number) => void;
  width: number; setWidth: (v: number) => void;
  height: number; setHeight: (v: number) => void;
  denoise: number; setDenoise: (v: number) => void;
  batch: number; setBatch: (v: number) => void;
  mode: Mode;
  jobs: Job[];
  endpointSettings: EndpointSettings;
  onSaveEndpointSettings: (settings: EndpointSettings) => void;
  savingEndpointSettings: boolean;
  comfyOptions: ComfyOptions;
  loadingComfyOptions: boolean;
  onRefreshComfyOptions: () => void;
  projects: Project[];
  projectName: string;
  setProjectName: (v: string) => void;
  selectedProjectId: string;
  setSelectedProjectId: (v: string) => void;
  onSaveProject: () => void;
  savingProject: boolean;
  onLoadProject: () => void;
  onNewProject: () => void;
  onDeleteProject: () => void;
  deletingProject: boolean;
}
function ControlsPanel(p: ControlsProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const usesUnet = MODEL_FAMILIES[p.modelFamily].loader.kind === "unet";
  const discoveredModels = usesUnet ? p.comfyOptions.diffusionModels : p.comfyOptions.checkpoints;
  const modelFallback = usesUnet ? MODEL_FAMILIES[p.modelFamily].modelVariants ?? [MODEL_FAMILIES[p.modelFamily].defaultCheckpoint] : MODELS;
  const modelOptions = discoveredModels.length ? discoveredModels : modelFallback;
  const modelSourceLabel = usesUnet ? "diffusion_models" : "checkpoints";
  const samplerOptions = p.comfyOptions.samplers.length ? p.comfyOptions.samplers : SAMPLERS;
  const schedulerOptions = p.comfyOptions.schedulers.length ? p.comfyOptions.schedulers : SCHEDULERS;
  const ipAdapterReady = p.comfyOptions.ipAdapterNodes.includes("IPAdapterAdvanced");
  const readImageFile = (file: File | undefined, setter: (v: string | null) => void) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setter(typeof reader.result === "string" ? reader.result : null);
    reader.readAsDataURL(file);
  };

  return (
    <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto overscroll-contain scroll-pt-12 [overflow-wrap:anywhere]">
      <div className="px-3 pb-3">
        <Tabs defaultValue="generation" className="w-full" onValueChange={() => scrollRef.current?.scrollTo(0, 0)}>
          <TabsList className="sticky top-0 z-10 grid h-auto w-full grid-cols-[1.25fr_1fr_1fr] rounded-none border-b border-border bg-sidebar px-0 py-2 [&>button]:px-1 [&>button]:text-xs" data-testid="tabs-control-panel">
            <TabsTrigger value="generation" data-testid="tab-generation-settings">Generation</TabsTrigger>
            <TabsTrigger value="projects" data-testid="tab-project-browser">Projects</TabsTrigger>
            <TabsTrigger value="settings" data-testid="tab-endpoint-settings">Settings</TabsTrigger>
          </TabsList>
          <TabsContent value="generation" className="mt-4 flex flex-col gap-4">
            <SectionHeader icon={<Settings2 className="h-3.5 w-3.5" />} label="Workflow & model" />
            <Field label="Model family">
              <Select value={p.modelFamily} onValueChange={(v) => p.setModelFamily(v as ModelFamilyId)}>
                <SelectTrigger className="h-8 text-xs" data-testid="select-model-family"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {MODEL_FAMILY_IDS.map((id) => (
                    <SelectItem key={id} value={id}>{MODEL_FAMILIES[id].label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <div className="rounded-md border border-border bg-card/40 p-2 text-[10px] leading-relaxed text-muted-foreground" data-testid="text-model-family-help">
              {MODEL_FAMILIES[p.modelFamily].description} Text-to-image, image-to-image and inpainting all run under this family. Default checkpoint: <span className="font-mono text-foreground">{MODEL_FAMILIES[p.modelFamily].defaultCheckpoint}</span> (override per family in Settings).
            </div>
            <div className={`rounded-md border p-2 text-[11px] leading-relaxed ${p.comfyOptions.ok ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-100" : "border-amber-500/30 bg-amber-500/10 text-amber-100"}`}>
              <div className="flex items-center gap-2">
                <span className="font-mono" data-testid="text-comfy-options-status">
                  {p.comfyOptions.ok ? "ComfyUI options loaded" : "ComfyUI offline / fallback options"}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="ml-auto h-7 px-2 text-[10px]"
                  onClick={p.onRefreshComfyOptions}
                  disabled={p.loadingComfyOptions}
                  data-testid="button-refresh-comfy-options"
                >
                  <RefreshCw className={`h-3 w-3 mr-1 ${p.loadingComfyOptions ? "animate-spin" : ""}`} />
                  Refresh
                </Button>
              </div>
              <div className="mt-1 text-[10px] opacity-80">
                {p.comfyOptions.sourceUrl} · {p.comfyOptions.checkpoints.length} checkpoints · {p.comfyOptions.diffusionModels.length} diffusion · {p.comfyOptions.textEncoders.length} encoders · {p.comfyOptions.loras.length} LoRAs · {p.comfyOptions.ipAdapters.length} IPAdapters
              </div>
              {p.comfyOptions.error && <div className="mt-1 text-[10px] opacity-80">{p.comfyOptions.error}</div>}
            </div>
            {p.modelFamily === "moss" && (
              <label className="flex items-center gap-2 text-xs">
                <Checkbox checked={p.mossSlg} onCheckedChange={(checked) => p.setMossSlg(checked === true)} data-testid="checkbox-moss-slg" />
                Skip layer guidance (layer 22)
              </label>
            )}
            <Field label={`Model (${modelSourceLabel})`}>
              <Select value={p.model} onValueChange={p.setModel}>
                <SelectTrigger className="h-8 text-xs" data-testid="select-model"><SelectValue /></SelectTrigger>
                <SelectContent>{modelOptions.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Sampler">
                <Select value={p.sampler} onValueChange={p.setSampler}>
                  <SelectTrigger className="h-8 text-xs" data-testid="select-sampler"><SelectValue /></SelectTrigger>
                  <SelectContent>{samplerOptions.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <Field label="Scheduler">
                <Select value={p.scheduler} onValueChange={p.setScheduler}>
                  <SelectTrigger className="h-8 text-xs" data-testid="select-scheduler"><SelectValue /></SelectTrigger>
                  <SelectContent>{schedulerOptions.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Field label="VAE">
                <Select value={p.vae} onValueChange={p.setVae}>
                  <SelectTrigger className="h-8 text-xs" data-testid="select-vae"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="automatic">automatic</SelectItem>
                    {p.comfyOptions.vaes.map((v) => <SelectItem key={v} value={v}>{v}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="LoRA">
                <Select value={p.lora} onValueChange={p.setLora}>
                  <SelectTrigger className="h-8 text-xs" data-testid="select-lora"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">none</SelectItem>
                    {p.comfyOptions.loras.map((v) => <SelectItem key={v} value={v}>{v}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
            </div>
            <SliderField label="LoRA strength" value={p.loraStrength} setValue={p.setLoraStrength} min={-2} max={2} step={0.05} testId="slider-lora-strength" numericInputTestId="input-lora-strength" disabled={p.lora === "none"} />
            <div className="grid grid-cols-2 gap-2">
              <Field label="ControlNet">
                <Select value={p.controlnet} onValueChange={p.setControlnet}>
                  <SelectTrigger className="h-8 text-xs" data-testid="select-controlnet"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">none</SelectItem>
                    {p.comfyOptions.controlnets.map((v) => <SelectItem key={v} value={v}>{v}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Upscale model">
                <Select value={p.upscaleModel} onValueChange={p.setUpscaleModel}>
                  <SelectTrigger className="h-8 text-xs" data-testid="select-upscale-model"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">none</SelectItem>
                    {p.comfyOptions.upscaleModels.map((v) => <SelectItem key={v} value={v}>{v}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
            </div>

            <SectionHeader icon={<ImageIcon className="h-3.5 w-3.5" />} label="Character reference / IPAdapter" />
            <div className={`rounded-md border p-2 flex flex-col gap-2 ${p.ipAdapterEnabled ? "border-vermillion/50 bg-vermillion/10" : "border-border bg-card/40"}`}>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 w-7 p-0"
                  aria-label="IPAdapter settings"
                  aria-expanded={!p.ipAdapterCollapsed}
                  onClick={() => p.setIpAdapterCollapsed(!p.ipAdapterCollapsed)}
                  data-testid="button-collapse-ipadapter"
                >
                  {p.ipAdapterCollapsed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={p.ipAdapterEnabled ? "default" : "outline"}
                  className="h-7 text-[11px]"
                  onClick={() => p.setIpAdapterEnabled(!p.ipAdapterEnabled)}
                  data-testid="button-toggle-ipadapter"
                >
                  {p.ipAdapterEnabled ? "IPAdapter on" : "IPAdapter off"}
                </Button>
                <span className="text-[10px] text-muted-foreground">
                  {ipAdapterReady ? "Uses IPAdapterAdvanced from ComfyUI." : "Install/enable ComfyUI IPAdapter Plus, then refresh options."}
                </span>
              </div>
              {!p.ipAdapterCollapsed && <div className="grid grid-cols-[60px_minmax(0,1fr)] gap-2 items-center">
                <div className="h-20 w-[60px] rounded border border-border bg-background/60 overflow-hidden flex items-center justify-center">
                  {p.ipAdapterImage ? <img src={p.ipAdapterImage} alt="Character reference" className="h-full w-full object-cover" data-testid="img-ipadapter-reference" /> : <ImageIcon className="h-5 w-5 text-muted-foreground" />}
                </div>
                <div className="flex flex-col gap-2">
                  <Input
                    type="file"
                    accept="image/*"
                    className="h-8 px-1.5 py-1.5 text-xs file:text-xs md:text-xs"
                    onChange={(e) => readImageFile(e.target.files?.[0], p.setIpAdapterImage)}
                    data-testid="input-ipadapter-image"
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => p.setIpAdapterImage(null)} data-testid="button-clear-ipadapter-image">Clear</Button>
                    <Button type="button" size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => p.setIpAdapterEnabled(true)} disabled={!p.ipAdapterImage} data-testid="button-use-ipadapter-image">Use reference</Button>
                  </div>
                </div>
              </div>}
              {!p.ipAdapterCollapsed && <div className="grid grid-cols-2 gap-2">
                <Field label="IPAdapter model">
                  <Select value={p.ipAdapterModel} onValueChange={p.setIpAdapterModel}>
                    <SelectTrigger className="h-8 text-xs" data-testid="select-ipadapter-model"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">none</SelectItem>
                      {p.comfyOptions.ipAdapters.map((v) => <SelectItem key={v} value={v}>{v}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
                <Field label="CLIP Vision">
                  <Select value={p.clipVisionModel} onValueChange={p.setClipVisionModel}>
                    <SelectTrigger className="h-8 text-xs" data-testid="select-clip-vision"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">none</SelectItem>
                      {p.comfyOptions.clipVisionModels.map((v) => <SelectItem key={v} value={v}>{v}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
              </div>}
              {!p.ipAdapterCollapsed && <SliderField label="Reference weight" value={p.ipAdapterWeight} setValue={p.setIpAdapterWeight} min={0} max={2} step={0.05} testId="slider-ipadapter-weight" numericInputTestId="input-ipadapter-weight" />}
              {!p.ipAdapterCollapsed && <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))] gap-2">
                <SliderField label="Start" value={p.ipAdapterStart} setValue={p.setIpAdapterStart} min={0} max={1} step={0.05} testId="slider-ipadapter-start" numericInputTestId="input-ipadapter-start" />
                <SliderField label="End" value={p.ipAdapterEnd} setValue={p.setIpAdapterEnd} min={0} max={1} step={0.05} testId="slider-ipadapter-end" numericInputTestId="input-ipadapter-end" />
              </div>}
            </div>

            <SectionHeader icon={<SlidersHorizontal className="h-3.5 w-3.5" />} label="ControlNet reference" />
            <div className={`rounded-md border p-2 flex flex-col gap-2 ${p.controlnetEnabled ? "border-vermillion/50 bg-vermillion/10" : "border-border bg-card/40"}`}>
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={() => p.setControlnetCollapsed(!p.controlnetCollapsed)} data-testid="button-collapse-controlnet">
                  {p.controlnetCollapsed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
                </Button>
                <Button type="button" size="sm" variant={p.controlnetEnabled ? "default" : "outline"} className="h-7 text-[11px]" onClick={() => p.setControlnetEnabled(!p.controlnetEnabled)} data-testid="button-toggle-controlnet">
                  {p.controlnetEnabled ? "ControlNet on" : "ControlNet off"}
                </Button>
                <span className="text-[10px] text-muted-foreground">Use a reference/control image for pose, depth, lineart, etc.</span>
              </div>
              {!p.controlnetCollapsed && (
                <>
                  <div className="grid grid-cols-[60px_minmax(0,1fr)] gap-2 items-center">
                    <div className="h-20 w-[60px] rounded border border-border bg-background/60 overflow-hidden flex items-center justify-center">
                      {p.controlnetImage ? <img src={p.controlnetImage} alt="ControlNet reference" className="h-full w-full object-cover" data-testid="img-controlnet-reference" /> : <ImageIcon className="h-5 w-5 text-muted-foreground" />}
                    </div>
                    <div className="flex flex-col gap-2">
                      <Input type="file" accept="image/*" className="h-8 px-1.5 py-1.5 text-xs file:text-xs md:text-xs" onChange={(e) => readImageFile(e.target.files?.[0], p.setControlnetImage)} data-testid="input-controlnet-image" />
                      <div className="flex flex-wrap gap-2">
                        <Button type="button" size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => p.setControlnetImage(null)} data-testid="button-clear-controlnet-image">Clear</Button>
                        <Button type="button" size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => p.setControlnetEnabled(true)} disabled={!p.controlnetImage} data-testid="button-use-controlnet-image">Use control</Button>
                      </div>
                    </div>
                  </div>
                  <Field label="ControlNet model">
                    <Select value={p.controlnet} onValueChange={p.setControlnet}>
                      <SelectTrigger className="h-8 text-xs" data-testid="select-controlnet-panel"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">none</SelectItem>
                        {p.comfyOptions.controlnets.map((v) => <SelectItem key={v} value={v}>{v}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </Field>
                  <SliderField label="Control strength" value={p.controlnetStrength} setValue={p.setControlnetStrength} min={0} max={2} step={0.05} testId="slider-controlnet-strength" numericInputTestId="input-controlnet-strength" />
                  <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))] gap-2">
                    <SliderField label="Start" value={p.controlnetStart} setValue={p.setControlnetStart} min={0} max={1} step={0.05} testId="slider-controlnet-start" numericInputTestId="input-controlnet-start" />
                    <SliderField label="End" value={p.controlnetEnd} setValue={p.setControlnetEnd} min={0} max={1} step={0.05} testId="slider-controlnet-end" numericInputTestId="input-controlnet-end" />
                  </div>
                </>
              )}
            </div>

            <SectionHeader icon={<Layers className="h-3.5 w-3.5" />} label="Sampling" />
            {MODEL_FAMILIES[p.modelFamily].architecture === "flux" ? (
              <>
                <SliderField label="Guidance" value={p.guidance} setValue={p.setGuidance} min={0} max={20} step={0.1} testId="slider-guidance" numericInputTestId="input-guidance" />
                <div className="rounded-md border border-border bg-card/40 p-2 text-[10px] leading-relaxed text-muted-foreground">
                  {MODEL_FAMILIES[p.modelFamily].label} is a distilled flow-matching model: CFG is fixed at 1 and image adherence is steered by Guidance instead.
                </div>
              </>
            ) : (
              <SliderField label="CFG" value={p.cfg} setValue={p.setCfg} min={1} max={20} step={0.1} testId="slider-cfg" />
            )}
            <SliderField label="Steps" value={p.steps} setValue={p.setSteps} min={4} max={80} step={1} testId="slider-steps" />
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 items-end">
              <Field label="Seed">
                <Input
                  type="number"
                  value={p.seed}
                  onChange={(e) => p.setSeed(Number(e.target.value))}
                  className="h-8 text-xs font-mono"
                  data-testid="input-seed"
                />
              </Field>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" variant="outline" size="sm" className="h-8 mb-0" onClick={() => p.setSeed(Math.floor(Math.random() * 2_147_483_647))} data-testid="button-random-seed">
                    <Dice5 className="h-3.5 w-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Randomize seed</TooltipContent>
              </Tooltip>
            </div>

            <SectionHeader icon={<ImageIcon className="h-3.5 w-3.5" />} label="Dimensions" />
            <div className="grid grid-cols-2 gap-2">
              <Field label="Width">
                <Input type="number" value={p.width} onChange={(e) => p.setWidth(Number(e.target.value))} step={64} min={64} max={2048} className="h-8 text-xs font-mono" data-testid="input-width" />
              </Field>
              <Field label="Height">
                <Input type="number" value={p.height} onChange={(e) => p.setHeight(Number(e.target.value))} step={64} min={64} max={2048} className="h-8 text-xs font-mono" data-testid="input-height" />
              </Field>
            </div>

            <SliderField
              label={p.mode === "inpaint" ? "Inpaint denoise" : "Denoise strength"}
              value={p.denoise}
              setValue={p.setDenoise}
              min={0}
              max={1}
              step={0.01}
              testId="slider-denoise"
              numericInputTestId="input-denoise"
              disabled={p.mode === "text2image"}
            />
            <SliderField label="Batch count" value={p.batch} setValue={p.setBatch} min={1} max={8} step={1} testId="slider-batch" />

            <SectionHeader icon={<History className="h-3.5 w-3.5" />} label="Recent jobs" />
            <div className="flex flex-col gap-1.5">
              {p.jobs.slice(0, 6).map((j) => (
                <div key={j.id} className="flex flex-col gap-1 text-[11px] px-2 py-1.5 rounded border border-border bg-card/40 font-mono" data-testid={`row-job-${j.id}`}>
                  <div className="flex items-center gap-2">
                    <span className="text-vermillion">#{j.id}</span>
                    <span className="text-muted-foreground">{j.mode}</span>
                    {j.mode !== "text2image" && (
                      <span className="text-muted-foreground" data-testid={`text-job-denoise-${j.id}`}>
                        denoise {jobParam(j, "denoise", "—")}
                      </span>
                    )}
                    <span className={`ml-auto ${j.status === "done" ? "text-emerald-400" : j.status === "error" ? "text-destructive" : "text-amber-400"}`}>
                      {j.status}
                    </span>
                  </div>
                  {j.status === "error" && j.errorMessage && (
                    <div className="text-[10px] leading-snug text-destructive/90 whitespace-normal" data-testid={`text-job-error-${j.id}`}>
                      {j.errorMessage}
                    </div>
                  )}
                </div>
              ))}
              {p.jobs.length === 0 && <div className="text-[11px] text-muted-foreground italic">no jobs yet</div>}
            </div>
          </TabsContent>
          <TabsContent value="projects" className="mt-4">
            <ProjectBrowserPanel
              projects={p.projects}
              projectName={p.projectName}
              setProjectName={p.setProjectName}
              selectedProjectId={p.selectedProjectId}
              setSelectedProjectId={p.setSelectedProjectId}
              onSaveProject={p.onSaveProject}
              savingProject={p.savingProject}
              onLoadProject={p.onLoadProject}
              onNewProject={p.onNewProject}
              onDeleteProject={p.onDeleteProject}
              deletingProject={p.deletingProject}
            />
          </TabsContent>
          <TabsContent value="settings" className="mt-4">
            <EndpointSettingsPanel
              settings={p.endpointSettings}
              onSave={p.onSaveEndpointSettings}
              saving={p.savingEndpointSettings}
              comfyOptions={p.comfyOptions}
            />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

const USE_DEFAULT = "__default__";

// A family CLIP/VAE selector. When ComfyUI is reachable and returned an
// inventory, render a dropdown of the discovered files plus a "use default"
// entry, and warn if the family's documented default isn't installed. When the
// inventory is empty (offline / discovery failed) fall back to a free-text
// input so manual overrides still work.
function AssetSelect({
  label,
  value,
  onChange,
  options,
  defaultFilename,
  testId,
}: {
  label: string;
  value: string | undefined;
  onChange: (v: string | undefined) => void;
  options: string[];
  defaultFilename: string;
  testId: string;
}) {
  const defaultInstalled = options.length === 0 || options.includes(defaultFilename);
  const current = (value ?? "").trim();
  const currentMissing = current.length > 0 && options.length > 0 && !options.includes(current);
  if (options.length === 0) {
    return (
      <Field label={label}>
        <Input
          value={value ?? ""}
          onChange={(e) => onChange(e.target.value || undefined)}
          placeholder={defaultFilename}
          className="h-8 text-xs font-mono"
          data-testid={`input-${testId}`}
        />
      </Field>
    );
  }
  return (
    <Field label={label}>
      <Select
        value={current.length ? current : USE_DEFAULT}
        onValueChange={(v) => onChange(v === USE_DEFAULT ? undefined : v)}
      >
        <SelectTrigger className="h-8 text-xs font-mono" data-testid={`select-${testId}`}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={USE_DEFAULT}>
            Default{defaultInstalled ? "" : " (missing!)"}: {defaultFilename}
          </SelectItem>
          {currentMissing && <SelectItem value={current}>{current} (not installed)</SelectItem>}
          {options.map((o) => (
            <SelectItem key={o} value={o}>{o}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!defaultInstalled && current.length === 0 && (
        <div className="mt-1 text-[10px] text-vermillion" data-testid={`warn-${testId}`}>
          Default "{defaultFilename}" not found in ComfyUI. Pick an installed file above.
        </div>
      )}
      {currentMissing && (
        <div className="mt-1 text-[10px] text-vermillion" data-testid={`warn-${testId}`}>
          "{current}" not found in ComfyUI. Pick an installed file above.
        </div>
      )}
    </Field>
  );
}

function EndpointSettingsPanel({
  settings,
  onSave,
  saving,
  comfyOptions,
}: {
  settings: EndpointSettings;
  onSave: (settings: EndpointSettings) => void;
  saving: boolean;
  comfyOptions: ComfyOptions;
}) {
  const [draft, setDraft] = useState<EndpointSettings>(settings);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  return (
    <div className="flex flex-col gap-4">
      <SectionHeader icon={<Cpu className="h-3.5 w-3.5" />} label="ComfyUI connection" />
      <div className="rounded-md border border-border bg-card/40 p-3 text-[11px] leading-relaxed text-muted-foreground">
        Enter the full URL or a host and port, such as <span className="font-mono text-foreground">127.0.0.1:8188</span>.
        The server adds <span className="font-mono">http://</span> if needed.
      </div>
      <Field label="ComfyUI URL">
        <Input
          value={draft.comfyUrl}
          onChange={(e) => setDraft((s) => ({ ...s, comfyUrl: e.target.value }))}
          placeholder="http://192.168.1.25:8188"
          className="h-8 text-xs font-mono"
          data-testid="input-comfy-url"
        />
      </Field>
      <SectionHeader icon={<Settings2 className="h-3.5 w-3.5" />} label="Model family checkpoints" />
      <div className="rounded-md border border-border bg-card/40 p-3 text-[11px] leading-relaxed text-muted-foreground">
        Optional. The exact <span className="font-mono text-foreground">.safetensors</span> filename ComfyUI should load for each model family when no checkpoint is picked in the Generation tab. Leave blank to use each family's documented default.
      </div>
      {MODEL_FAMILY_IDS.map((id) => {
        const key = `${id}Checkpoint` as `${ModelFamilyId}Checkpoint`;
        return (
          <Field key={id} label={`${MODEL_FAMILIES[id].label} checkpoint`}>
            <Input
              value={draft[key] ?? ""}
              onChange={(e) => setDraft((s) => ({ ...s, [key]: e.target.value }))}
              placeholder={MODEL_FAMILIES[id].defaultCheckpoint}
              className="h-8 text-xs font-mono"
              data-testid={`input-${id}-checkpoint`}
            />
          </Field>
        );
      })}
      <SectionHeader icon={<Settings2 className="h-3.5 w-3.5" />} label="Text encoders and VAEs" />
      <p className="text-xs text-muted-foreground">Choose the installed text encoder and VAE for each diffusion model family. The Generation tab's VAE selection overrides these defaults.</p>
      {MODEL_FAMILY_IDS.map((family) => {
        const loader = MODEL_FAMILIES[family].loader;
        if (loader.kind !== "unet" || loader.clip.mode !== "single" || family === "sdxl") return null;
        const clipKey = `${family}Clip` as const;
        const vaeKey = `${family}Vae` as const;
        return (
          <div key={family} className="flex flex-col gap-2">
            <div className="text-xs font-medium">{MODEL_FAMILIES[family].label}</div>
            <AssetSelect label="Text encoder" value={draft[clipKey]} onChange={(value) => setDraft((s) => ({ ...s, [clipKey]: value }))} options={comfyOptions.textEncoders} defaultFilename={loader.clip.name} testId={`${family}-clip`} />
            <AssetSelect label="VAE" value={draft[vaeKey]} onChange={(value) => setDraft((s) => ({ ...s, [vaeKey]: value }))} options={comfyOptions.vaes} defaultFilename={loader.vae} testId={`${family}-vae`} />
          </div>
        );
      })}

      <Button
        type="button"
        onClick={() => onSave(draft)}
        disabled={saving}
        className="bg-vermillion text-primary-foreground hover:bg-vermillion/90"
        data-testid="button-save-endpoints"
      >
        {saving ? "Saving…" : "Save settings"}
      </Button>
      <div className="rounded-md border border-border bg-background/50 p-2 text-[11px]">
        <div className="text-muted-foreground uppercase tracking-widest text-[9px]">ComfyUI target</div>
        <div className="font-mono truncate" data-testid="text-comfy-target">{settings.comfyUrl}</div>
      </div>
    </div>
  );
}

function ProjectBrowserPanel({
  projects,
  projectName,
  setProjectName,
  selectedProjectId,
  setSelectedProjectId,
  onSaveProject,
  savingProject,
  onLoadProject,
  onNewProject,
  onDeleteProject,
  deletingProject,
}: {
  projects: Project[];
  projectName: string;
  setProjectName: (value: string) => void;
  selectedProjectId: string;
  setSelectedProjectId: (value: string) => void;
  onSaveProject: () => void;
  savingProject: boolean;
  onLoadProject: () => void;
  onNewProject: () => void;
  onDeleteProject: () => void;
  deletingProject: boolean;
}) {
  return (
    <div className="flex flex-col gap-4" data-testid="project-browser">
      <SectionHeader icon={<FolderOpen className="h-3.5 w-3.5" />} label="Project browser" />
      <div className="rounded-md border border-border bg-card/40 p-3 text-[11px] leading-relaxed text-muted-foreground">
        Save the whole story workspace before closing Panel Maker Studio: prompts, settings, current image history, and comic panels.
      </div>
      <Field label="Project name">
        <Input
          value={projectName}
          onChange={(e) => setProjectName(e.target.value)}
          className="h-8 text-xs"
          placeholder="Chapter 1 — rooftop fight"
          data-testid="input-project-name"
        />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" size="sm" variant="outline" className="h-8" onClick={onNewProject} data-testid="button-new-project">
          New project
        </Button>
        <Button type="button" size="sm" className="h-8 bg-vermillion text-primary-foreground hover:bg-vermillion/90" onClick={onSaveProject} disabled={savingProject} data-testid="button-save-project">
          <Save className="h-3.5 w-3.5 mr-1" /> {savingProject ? "Saving…" : "Save"}
        </Button>
      </div>
      <Field label="Saved projects">
        <select
          value={selectedProjectId}
          onChange={(e) => setSelectedProjectId(e.target.value)}
          className="h-8 min-w-0 w-full rounded-md border border-border bg-background/60 px-2 text-xs text-foreground"
          data-testid="select-project"
        >
          <option value="">Select a project…</option>
          {projects.map((project) => (
            <option key={project.id} value={String(project.id)}>
              {project.name}
            </option>
          ))}
        </select>
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" size="sm" variant="outline" className="h-8" onClick={onLoadProject} disabled={!selectedProjectId} data-testid="button-load-project">
          <FolderOpen className="h-3.5 w-3.5 mr-1" /> Load
        </Button>
        <Button type="button" size="sm" variant="destructive" className="h-8" onClick={onDeleteProject} disabled={!selectedProjectId || deletingProject} data-testid="button-delete-project">
          <Trash2 className="h-3.5 w-3.5 mr-1" /> Delete
        </Button>
      </div>
      <div className="flex flex-col gap-1.5">
        {projects.slice(0, 8).map((project) => (
          <button
            key={project.id}
            type="button"
            className={`rounded-md border px-2 py-1.5 text-left text-[11px] ${String(project.id) === selectedProjectId ? "border-vermillion bg-vermillion/10" : "border-border bg-card/40"}`}
            onClick={() => setSelectedProjectId(String(project.id))}
            data-testid={`button-project-${project.id}`}
          >
            <div className="font-medium">{project.name}</div>
            <div className="font-mono text-[9px] text-muted-foreground">updated {new Date(project.updatedAt).toLocaleString()}</div>
          </button>
        ))}
        {projects.length === 0 && <div className="text-[11px] text-muted-foreground italic">No saved projects yet.</div>}
      </div>
    </div>
  );
}

function SectionHeader({ icon, label }: { icon: React.ReactNode; label: string }) {
  return (
    <div className="flex items-center gap-2 pt-1">
      <div className="text-vermillion">{icon}</div>
      <div className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground">{label}</div>
      <div className="flex-1 h-px bg-border" />
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label className="text-[10px] uppercase tracking-widest text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

function jobParam(job: Job, key: string, fallback: string) {
  try {
    const params = JSON.parse(job.paramsJson || "{}") as Record<string, unknown>;
    const value = params[key];
    return typeof value === "number" ? value.toFixed(key === "denoise" ? 2 : 0) : fallback;
  } catch {
    return fallback;
  }
}

function SliderField({
  label,
  value,
  setValue,
  min,
  max,
  step,
  testId,
  numericInputTestId,
  disabled,
}: {
  label: string;
  value: number;
  setValue: (v: number) => void;
  min: number;
  max: number;
  step: number;
  testId?: string;
  numericInputTestId?: string;
  disabled?: boolean;
}) {
  const clamp = (raw: number) => Math.max(min, Math.min(max, Number.isFinite(raw) ? raw : value));
  return (
    <div className={`flex flex-col gap-1 ${disabled ? "opacity-50" : ""}`}>
      <div className="flex items-center justify-between">
        <Label className="text-[10px] uppercase tracking-widest text-muted-foreground">{label}</Label>
        <span className="font-mono text-xs">{step < 1 ? value.toFixed(2) : value}</span>
      </div>
      <div className="flex items-center gap-2">
        <Slider value={[value]} min={min} max={max} step={step} onValueChange={(v) => setValue(clamp(v[0]))} disabled={disabled} data-testid={testId} />
        {numericInputTestId && (
          <Input
            type="number"
            min={min}
            max={max}
            step={step}
            value={step < 1 ? value.toFixed(2) : value}
            onChange={(e) => setValue(clamp(Number(e.target.value)))}
            disabled={disabled}
            className="h-7 w-[4.5rem] shrink-0 px-1.5 py-1 text-xs font-mono md:text-xs"
            data-testid={numericInputTestId}
          />
        )}
      </div>
    </div>
  );
}

// ----------------------------- Workspace preview -----------------------------
interface WorkspaceProps {
  mode: Mode;
  selectedImage: string | null;
  i2iBase: string | null;
  inpaintBase: string | null;
  inpaintMask: string | null;
  gallery: GalleryItem[];
  jobs: Job[];
  onOpenViewer: (index: number) => void;
  onSendImageTo: (imageUrl: string, target: Mode) => void;
  onSetI2i: (url: string | null) => void;
  onSetInpaint: (url: string | null) => void;
  onMaskChange: (maskDataUrl: string | null) => void;
}
function WorkspacePreview(p: WorkspaceProps) {
  const previewImage = p.mode === "img2img" ? p.i2iBase || p.selectedImage : p.mode === "inpaint" ? p.inpaintBase || p.selectedImage : p.selectedImage;

  const latestRunning = p.jobs.find((j) => j.status === "queued" || j.status === "running");

  return (
    <div className="flex flex-col gap-3">
      {/* large preview */}
      <div className="rounded-md border border-border bg-card/40 overflow-hidden">
        <div className="px-3 py-2 border-b border-border flex flex-wrap items-center gap-2 bg-background/60">
          <span className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground">
            {p.mode === "text2image" && "Latest output"}
            {p.mode === "img2img" && "Source → img2img"}
            {p.mode === "inpaint" && "Source → inpaint (paint a mask to limit re-gen)"}
          </span>
          {latestRunning && (
            <span className="text-[10px] font-mono text-amber-400 animate-pulse">
              · job #{latestRunning.id} {latestRunning.status}…
            </span>
          )}
          <div className="ml-auto flex flex-wrap items-center gap-1">
            {previewImage && (
              <>
                <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => p.onSendImageTo(previewImage, "img2img")} data-testid="button-send-i2i">
                  <ArrowRight className="h-3 w-3 mr-1" /> img2img
                </Button>
                <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => p.onSendImageTo(previewImage, "inpaint")} data-testid="button-send-inpaint">
                  <ArrowRight className="h-3 w-3 mr-1" /> inpaint
                </Button>
                <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => p.onSendImageTo(previewImage, "draw")} data-testid="button-send-draw">
                  <Brush className="h-3 w-3 mr-1" /> touch-up
                </Button>
              </>
            )}
          </div>
        </div>

        <div className="p-3 flex items-center justify-center min-h-[clamp(220px,44dvh,420px)] bg-[#0a0a0d]/40">
          {previewImage ? (
            <div className="relative min-w-0 max-w-full">
              {p.mode === "inpaint" ? (
                <InpaintMaskEditor
                  imageUrl={previewImage}
                  maskUrl={p.inpaintMask}
                  hasMask={Boolean(p.inpaintMask)}
                  onMaskChange={p.onMaskChange}
                />
              ) : (
                <img src={previewImage} alt="preview" className="max-h-[60vh] rounded-md ring-selected" data-testid="img-preview" />
              )}
            </div>
          ) : (
            <EmptyState mode={p.mode} />
          )}
        </div>
      </div>

      {/* Gallery */}
      <div className="rounded-md border border-border bg-card/40">
        <div className="px-3 py-2 border-b border-border flex flex-wrap gap-1 items-center justify-between">
          <span className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground">
            {p.mode === "text2image" ? "text2image" : p.mode === "img2img" ? "img2img" : "inpainting"} history · {p.gallery.length}
          </span>
          <span className="text-[10px] text-muted-foreground/70 font-mono">click to view · arrows navigate</span>
        </div>
        {p.gallery.length === 0 ? (
          <div className="p-6 text-center text-xs text-muted-foreground">
            Generated images will appear here after ComfyUI finishes a job.
          </div>
        ) : (
          <div className="p-3 grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-2">
          {p.gallery.map((item, i) => (
            <button
              key={i}
              type="button"
              onClick={() => p.onOpenViewer(i)}
              className="relative aspect-[3/4] rounded-md overflow-hidden border bg-card hover-elevate border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vermillion"
              data-testid={`thumb-${i}`}
            >
              <img src={item.url} alt="" className="absolute inset-0 w-full h-full object-cover" loading="lazy" decoding="async" />
              {item.jobId && (
                <div className="absolute top-1 left-1 px-1 py-0.5 rounded-sm bg-background/85 border border-vermillion/50 text-vermillion text-[9px] font-mono uppercase tracking-wider">
                  #{item.jobId}{typeof item.batchIndex === "number" ? `.${item.batchIndex + 1}` : ""}
                </div>
              )}
              {item.filename && (
                <div className="absolute inset-x-1 bottom-1 px-1 py-0.5 rounded-sm bg-background/85 border border-border text-[8px] font-mono text-muted-foreground truncate">
                  {item.filename}
                </div>
              )}
            </button>
          ))}
          </div>
        )}
      </div>
    </div>
  );
}

function InpaintMaskEditor({
  imageUrl,
  maskUrl,
  hasMask,
  onMaskChange,
}: {
  imageUrl: string;
  maskUrl: string | null;
  hasMask: boolean;
  onMaskChange: (maskDataUrl: string | null) => void;
}) {
  const baseRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const maskRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const loadedImageRef = useRef<string | null>(null);
  const currentMaskRef = useRef<string | null>(null);
  const readyRef = useRef(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const [brushSize, setBrushSize] = useState(48);
  const [maskPadding, setMaskPadding] = useState(8);
  const publishMask = (url: string | null) => {
    currentMaskRef.current = url;
    onMaskChange(url);
  };

  const exportMask = () => {
    const mask = maskRef.current;
    if (!mask || !readyRef.current) return;
    if (maskPadding <= 0) {
      publishMask(mask.toDataURL("image/png"));
      return;
    }
    const padded = document.createElement("canvas");
    padded.width = mask.width;
    padded.height = mask.height;
    const ctx = padded.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, padded.width, padded.height);
    ctx.globalCompositeOperation = "source-over";
    const step = Math.max(4, Math.floor(maskPadding / 4));
    for (let dx = -maskPadding; dx <= maskPadding; dx += step) {
      for (let dy = -maskPadding; dy <= maskPadding; dy += step) {
        if (Math.hypot(dx, dy) <= maskPadding) ctx.drawImage(mask, dx, dy);
      }
    }
    ctx.drawImage(mask, 0, 0);
    publishMask(padded.toDataURL("image/png"));
  };

  const clearMask = () => {
    const overlay = overlayRef.current;
    const mask = maskRef.current;
    if (!overlay || !mask) return;
    overlay.getContext("2d")?.clearRect(0, 0, overlay.width, overlay.height);
    const ctx = mask.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, mask.width, mask.height);
    }
    publishMask(null);
  };

  useEffect(() => {
    if (loadedImageRef.current === imageUrl && currentMaskRef.current === maskUrl) return;
    let cancelled = false;
    readyRef.current = false;
    setLoadError(null);
    void Promise.all([loadCanvasImage(imageUrl), maskUrl ? loadCanvasImage(maskUrl) : null]).then(([img, savedMask]) => {
      if (cancelled) return;
      const base = baseRef.current;
      const overlay = overlayRef.current;
      const mask = maskRef.current;
      if (!base || !overlay || !mask) return;
      const width = img.width;
      const height = img.height;
      for (const canvas of [base, overlay, mask]) {
        canvas.width = width;
        canvas.height = height;
      }
      const baseCtx = base.getContext("2d");
      const maskCtx = mask.getContext("2d");
      const overlayCtx = overlay.getContext("2d");
      baseCtx?.clearRect(0, 0, width, height);
      baseCtx?.drawImage(img, 0, 0, width, height);
      overlayCtx?.clearRect(0, 0, width, height);
      if (maskCtx) {
        maskCtx.fillStyle = "#000000";
        maskCtx.fillRect(0, 0, width, height);
        if (savedMask) {
          maskCtx.drawImage(savedMask, 0, 0, width, height);
          // Stored masks are grayscale. Recreate the purple editing overlay.
          const pixels = maskCtx.getImageData(0, 0, width, height);
          for (let i = 0; i < pixels.data.length; i += 4) {
            const coverage = pixels.data[i];
            pixels.data[i] = 124;
            pixels.data[i + 1] = 92;
            pixels.data[i + 2] = 191;
            pixels.data[i + 3] = Math.round(coverage * 0.68);
          }
          overlayCtx?.putImageData(pixels, 0, 0);
        }
      }
      loadedImageRef.current = imageUrl;
      currentMaskRef.current = maskUrl;
      readyRef.current = true;
    }).catch(() => {
      if (!cancelled) setLoadError("Could not load the saved image or mask. The saved mask has been kept.");
    });
    return () => {
      cancelled = true;
    };
  }, [imageUrl, maskUrl]);

  const pointFromEvent = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = overlayRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * canvas.width,
      y: ((event.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const paintToCanvases = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const overlay = overlayRef.current;
    const mask = maskRef.current;
    if (!overlay || !mask) return;
    for (const [canvas, strokeStyle] of [[overlay, "rgba(124, 92, 191, 0.68)"], [mask, "#ffffff"]] as const) {
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.lineWidth = brushSize;
      ctx.strokeStyle = strokeStyle;
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
      ctx.restore();
    }
  };

  const beginPaint = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!readyRef.current) return;
    const point = pointFromEvent(event);
    if (!point) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drawingRef.current = true;
    lastPointRef.current = point;
    paintToCanvases(point, point);
    exportMask();
  };

  const continuePaint = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const nativeEvents = typeof event.nativeEvent.getCoalescedEvents === "function"
      ? event.nativeEvent.getCoalescedEvents()
      : [event.nativeEvent];
    for (const pointerEvent of nativeEvents) {
      const canvas = overlayRef.current;
      if (!canvas) continue;
      const rect = canvas.getBoundingClientRect();
      const next = {
        x: ((pointerEvent.clientX - rect.left) / rect.width) * canvas.width,
        y: ((pointerEvent.clientY - rect.top) / rect.height) * canvas.height,
      };
      const prev = lastPointRef.current;
      if (!prev) continue;
      paintToCanvases(prev, next);
      lastPointRef.current = next;
    }
  };

  const endPaint = () => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    lastPointRef.current = null;
    exportMask();
  };

  return (
    <div className="flex flex-col gap-2 items-center" data-testid="inpaint-mask-editor">
      {loadError && <p role="alert" className="text-xs text-destructive">{loadError}</p>}
      <div className="relative max-h-[60vh] max-w-full rounded-md ring-selected overflow-hidden">
        <canvas ref={baseRef} className="block max-h-[60vh] max-w-full" data-testid="canvas-inpaint-base" />
        <canvas
          ref={overlayRef}
          className="absolute inset-0 h-full w-full cursor-crosshair touch-none"
          onPointerDown={beginPaint}
          onPointerMove={continuePaint}
          onPointerUp={endPaint}
          onPointerCancel={endPaint}
          onPointerLeave={endPaint}
          data-testid="canvas-inpaint-mask"
        />
        <canvas ref={maskRef} className="hidden" data-testid="canvas-inpaint-mask-export" />
        <div className="absolute top-2 left-2 px-2 py-0.5 rounded-sm bg-[#0a0a0d]/85 border border-vermillion/60 text-[10px] font-mono text-vermillion pointer-events-none">
          paint mask: purple = regenerate
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2 rounded-md border border-border bg-background/80 p-2">
        <Label className="text-[10px] uppercase tracking-widest text-muted-foreground">Brush</Label>
        <div className="w-36">
          <Slider value={[brushSize]} min={4} max={180} step={1} onValueChange={(v) => setBrushSize(v[0])} data-testid="slider-inpaint-brush" />
        </div>
        <Input type="number" min={4} max={180} value={brushSize} onChange={(e) => setBrushSize(Math.max(4, Math.min(180, Number(e.target.value) || 4)))} className="h-7 w-[4.5rem] shrink-0 px-1.5 py-1 text-xs font-mono md:text-xs" data-testid="input-inpaint-brush" />
        <Label className="text-[10px] uppercase tracking-widest text-muted-foreground">Padding</Label>
        <Input
          type="number"
          min={0}
          max={96}
          value={maskPadding}
          onChange={(e) => setMaskPadding(Math.max(0, Number(e.target.value) || 0))}
          onBlur={exportMask}
          className="h-7 w-20 shrink-0 px-1.5 py-1 text-xs font-mono md:text-xs"
          data-testid="input-inpaint-padding"
        />
        <Button type="button" size="sm" variant="outline" className="h-7 text-[11px]" onClick={clearMask} data-testid="button-clear-inpaint-mask">
          Clear mask
        </Button>
        <Badge variant={hasMask ? "default" : "outline"} className="text-[10px] font-mono" data-testid="badge-inpaint-mask-status">
          {hasMask ? "mask ready" : "paint before generate"}
        </Badge>
      </div>
    </div>
  );
}

function ImageViewer({
  items,
  index,
  onIndexChange,
  onClose,
  onSendTo,
  onAddToComic,
  addingToComic,
  onEditLettering,
  onUseAsIpAdapter,
  onUseAsControlNet,
  hideAddToComic,
}: {
  items: GalleryItem[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  onSendTo: (url: string, target: Mode) => void;
  onAddToComic: (url: string, item: GalleryItem) => void;
  addingToComic: boolean;
  onEditLettering?: (item: GalleryItem) => void | Promise<void>;
  onUseAsIpAdapter: (url: string) => void;
  onUseAsControlNet: (url: string) => void;
  hideAddToComic?: boolean;
}) {
  const item = items[index];
  const canPrev = index > 0;
  const canNext = index < items.length - 1;
  const goPrev = () => canPrev && onIndexChange(index - 1);
  const goNext = () => canNext && onIndexChange(index + 1);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        goPrev();
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        goNext();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [index, canPrev, canNext]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!item) return null;

  return (
    <div className="fixed inset-0 z-50 bg-background/92 backdrop-blur-md flex items-center justify-center p-3" data-testid="image-viewer">
      <div className="absolute inset-0" onClick={onClose} />
      <div className="relative w-full max-w-7xl max-h-[calc(100dvh-1.5rem)] rounded-lg border border-border bg-card shadow-2xl overflow-auto grid grid-cols-1 lg:h-[94dvh] lg:grid-rows-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_minmax(300px,28%)]">
        <div className="relative min-w-0 bg-background flex flex-col lg:overflow-y-auto">
          <div className="sticky top-0 z-10 min-h-11 shrink-0 px-3 border-b border-border flex items-center gap-2 bg-card">
            <div className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground font-mono">
              Image {index + 1} / {items.length}
            </div>
            {item.jobId && (
              <Badge variant="outline" className="text-[10px] font-mono">
                job #{item.jobId}{typeof item.batchIndex === "number" ? ` · batch ${item.batchIndex + 1}` : ""}
              </Badge>
            )}
            {item.filename && (
              <Badge variant="outline" className="min-w-0 truncate text-[10px] font-mono" data-testid="badge-viewer-filename">
                {item.filename}
              </Badge>
            )}
            <Button type="button" size="sm" variant="outline" className="ml-auto h-7 px-2" onClick={onClose} data-testid="button-close-viewer">
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>

          <div className="relative flex-1 min-h-36 flex items-center justify-center p-4">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="!absolute left-3 top-1/2 -translate-y-1/2 h-10 w-10 p-0 rounded-full bg-card/80"
              disabled={!canPrev}
              onClick={goPrev}
              data-testid="button-viewer-prev"
            >
              <ChevronLeft className="h-5 w-5" />
            </Button>
            <img src={item.url} alt="generated output" className="max-w-full max-h-[65dvh] lg:max-h-full rounded-md border border-border object-contain" data-testid="img-viewer" />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="!absolute right-3 top-1/2 -translate-y-1/2 h-10 w-10 p-0 rounded-full bg-card/80"
              disabled={!canNext}
              onClick={goNext}
              data-testid="button-viewer-next"
            >
              <ChevronRight className="h-5 w-5" />
            </Button>
          </div>

          <div className="shrink-0 border-t border-border bg-card/80 p-3 flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => onSendTo(item.url, "img2img")} data-testid="button-viewer-img2img">
              <ArrowRight className="h-3.5 w-3.5 mr-1" /> Move to img2img
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => onSendTo(item.url, "inpaint")} data-testid="button-viewer-inpaint">
              <Eraser className="h-3.5 w-3.5 mr-1" /> Move to inpainting
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => onSendTo(item.url, "draw")} data-testid="button-viewer-draw">
              <Brush className="h-3.5 w-3.5 mr-1" /> Move to drawing
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => onUseAsIpAdapter(item.url)} data-testid="button-viewer-ipadapter">
              <ImageIcon className="h-3.5 w-3.5 mr-1" /> Use as IPAdapter
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => onUseAsControlNet(item.url)} data-testid="button-viewer-controlnet">
              <SlidersHorizontal className="h-3.5 w-3.5 mr-1" /> Use as ControlNet
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => downloadImageUrl(item.url, item.filename)} data-testid="button-viewer-download">
              <Download className="h-3.5 w-3.5 mr-1" /> Download
            </Button>
            {onEditLettering && (
              <Button type="button" size="sm" variant="outline" onClick={() => onEditLettering(item)} data-testid="button-viewer-lettering">
                <Type className="h-3.5 w-3.5 mr-1" /> Text / bubbles
              </Button>
            )}
            {!hideAddToComic && (
              <Button
                type="button"
                size="sm"
                className="bg-vermillion text-primary-foreground hover:bg-vermillion/90"
                onClick={() => onAddToComic(item.url, item)}
                disabled={addingToComic}
                data-testid="button-viewer-add-comic"
              >
                <BookOpen className="h-3.5 w-3.5 mr-1" /> Add to comic
              </Button>
            )}
          </div>
        </div>

        <aside className="min-w-0 border-t lg:border-t-0 lg:border-l border-border bg-sidebar/60 [overflow-wrap:anywhere] lg:overflow-y-auto">
          <div className="p-4 flex flex-col gap-4">
            <SectionHeader icon={<Sparkles className="h-3.5 w-3.5" />} label="Prompt used" />
            <div className="rounded-md border border-border bg-background/50 p-3">
              <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">Positive prompt</div>
              <div className="text-xs leading-relaxed whitespace-pre-wrap" data-testid="text-viewer-prompt">
                {item.prompt || "No prompt metadata found for this image."}
              </div>
            </div>
            <div className="rounded-md border border-border bg-background/50 p-3">
              <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">Negative prompt</div>
              <div className="text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground" data-testid="text-viewer-negative">
                {item.negativePrompt || "None"}
              </div>
            </div>
            <div className="rounded-md border border-border bg-background/50 p-3 font-mono text-[11px] text-muted-foreground space-y-1">
              <div>mode: <span className="text-foreground">{item.mode || "unknown"}</span></div>
              {item.jobId && <div>job: <span className="text-foreground">#{item.jobId}</span></div>}
              {typeof item.batchIndex === "number" && <div>batch image: <span className="text-foreground">{item.batchIndex + 1}</span></div>}
              {item.createdAt && <div>created: <span className="text-foreground">{new Date(item.createdAt).toLocaleString()}</span></div>}
              {item.model && <div>model: <span className="text-foreground">{item.model}</span></div>}
              {item.sampler && <div>sampler: <span className="text-foreground">{item.sampler}</span></div>}
              {item.scheduler && <div>scheduler: <span className="text-foreground">{item.scheduler}</span></div>}
              {typeof item.steps === "number" && <div>steps: <span className="text-foreground">{item.steps}</span></div>}
              {typeof item.cfg === "number" && <div>CFG: <span className="text-foreground">{item.cfg}</span></div>}
              {typeof item.seed === "number" && <div>seed: <span className="text-foreground">{item.seed}</span></div>}
              {item.width && item.height && <div>size: <span className="text-foreground">{item.width}×{item.height}</span></div>}
            </div>
            <div className="text-[11px] text-muted-foreground leading-relaxed">
              Use the side arrows or keyboard ArrowLeft / ArrowRight to move through generated images. Escape closes the viewer.
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

function EmptyState({ mode }: { mode: Mode }) {
  return (
    <div className="text-center max-w-md py-8">
      <div className="inline-flex h-16 w-16 items-center justify-center mb-4" aria-label="Panel Maker Studio logo">
        <svg viewBox="0 0 64 64" className="h-16 w-16 drop-shadow-[0_0_22px_rgba(85,214,167,0.18)]" role="img" aria-hidden="true">
          <rect width="64" height="64" rx="14" fill="#0F0F14" />
          <rect x="22" y="17" width="26" height="31" rx="5" fill="#1A1A24" stroke="#2D2D3D" strokeWidth="3" />
          <rect x="16" y="11" width="26" height="31" rx="5" fill="#1A1A24" stroke="#7C5CBF" strokeWidth="3" />
          <path d="M22 20h14M22 27h7M32 27h4M22 34h14" stroke="#2D2D3D" strokeWidth="3" strokeLinecap="round" />
          <circle cx="40" cy="41" r="10" fill="#55D6A7" stroke="#0F0F14" strokeWidth="3" />
          <path d="M36.5 45.5v-9h5c2.7 0 4.5 1.7 4.5 4s-1.8 5-4.5 5h-5Zm2.8-2.7h1.9c1.3 0 2-.8 2-2s-.7-1.8-2-1.8h-1.9v3.8Z" fill="#0F0F14" />
        </svg>
      </div>
      <div className="font-display text-lg mb-1">A blank page is the hardest panel.</div>
      <p className="text-sm text-muted-foreground">
        {mode === "text2image" && "Write a full prompt or arrange prompt blocks, then press Generate."}
        {mode === "img2img" && "Pick an image from the history below or the comic rail, then tune denoise and Generate."}
        {mode === "inpaint" && "Pick a base image and paint a mask region to regenerate only that area."}
      </p>
    </div>
  );
}
