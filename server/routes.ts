import type { Express } from "express";
import type { Server } from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { storage } from "./storage";
import { endpointSettingsSchema, insertJobSchema, insertPanelSchema, insertPromptStackSchema, insertProjectSchema, MODEL_FAMILIES, findMissingAssets } from "@shared/schema";
import { z } from "zod";
import { normalizeEndpoint, fetchJsonWithTimeout, postJsonWithTimeout, sleep, resolveModelFamily, resolveJobLoader, buildTextToImageWorkflow, buildImageToImageWorkflow, buildInpaintWorkflow, discoverComfyOptions } from "@shared/comfy";
import type { GenerationParams } from "@shared/comfy";
export { resolveModelFamily, resolveCheckpoint, resolveJobLoader, buildTextToImageWorkflow, buildImageToImageWorkflow, buildInpaintWorkflow, discoverComfyOptions } from "@shared/comfy";


const assetDir = path.resolve(process.cwd(), "data", "assets");
fs.mkdirSync(assetDir, { recursive: true });

function extensionFromMimeType(mime: string): string {
  const value = (mime || "").toLowerCase();
  if (value.includes("jpeg") || value.includes("jpg")) return "jpg";
  if (value.includes("webp")) return "webp";
  return "png";
}

// Persist a binary image buffer into the data/assets store and return its
// stable /api/assets/<hash>.<ext> URL. Content-addressed so identical images
// dedupe automatically. Used both by POST /api/assets (data URL upload from
// the client) and by runComfyJob (server-side fetch from ComfyUI).
function persistBufferAsAsset(buffer: Buffer, mime: string): string {
  const ext = extensionFromMimeType(mime);
  const hash = crypto.createHash("sha256").update(buffer).digest("hex");
  const filename = `${hash}.${ext}`;
  const filePath = path.join(assetDir, filename);
  if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, buffer);
  return `/api/assets/${filename}`;
}

const queueSchema = insertJobSchema.extend({
  mode: z.enum(["text2image", "img2img", "inpaint"]),
});

async function queuePrompt(baseUrl: string, prompt: Record<string, unknown>): Promise<string> {
  const clientId = `panel-maker-studio-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const data = await postJsonWithTimeout(`${baseUrl}/prompt`, { prompt, client_id: clientId });
  if (!data?.prompt_id) throw new Error("ComfyUI did not return a prompt_id.");
  return data.prompt_id;
}

function extractComfyExecutionError(history: any): string | null {
  const status = history?.status;
  const messages = Array.isArray(status?.messages) ? status.messages : [];
  for (const msg of messages) {
    const kind = Array.isArray(msg) ? msg[0] : msg?.type;
    const data = Array.isArray(msg) ? msg[1] : msg;
    if (kind !== "execution_error" || !data || typeof data !== "object") continue;
    const node = data.node_type || data.node_id || "ComfyUI";
    const message = String(data.exception_message || data.exception_type || "execution failed");
    return `${node}: ${message}`;
  }
  if (status?.status_str === "error") return "ComfyUI execution failed.";
  return null;
}

function findHistoryImages(history: any): Array<{ filename: string; subfolder?: string; type?: string }> {
  const firstHistoryItem = Object.values(history || {})[0] as any;
  const outputs = history?.outputs || firstHistoryItem?.outputs || {};
  const images: Array<{ filename: string; subfolder?: string; type?: string }> = [];
  for (const output of Object.values(outputs) as any[]) {
    for (const image of output?.images || []) {
      if (image?.filename) images.push(image);
    }
  }
  return images;
}

async function pollHistoryForImages(baseUrl: string, promptId: string): Promise<Array<{ filename: string; subfolder?: string; type?: string }>> {
  const deadline = Date.now() + 5 * 60_000;
  while (Date.now() < deadline) {
    const history = await fetchJsonWithTimeout(`${baseUrl}/history/${encodeURIComponent(promptId)}`, 15000);
    const promptHistory = history?.[promptId] || history;
    const executionError = extractComfyExecutionError(promptHistory);
    if (executionError) throw new Error(executionError);
    const images = findHistoryImages(promptHistory);
    if (images.length) return images;
    await sleep(1000);
  }
  throw new Error("Timed out waiting for ComfyUI output images.");
}

async function fetchComfyImageAsAssetUrl(baseUrl: string, image: { filename: string; subfolder?: string; type?: string }): Promise<string> {
  const params = new URLSearchParams({
    filename: image.filename,
    subfolder: image.subfolder || "",
    type: image.type || "output",
  });
  const res = await fetch(`${baseUrl}/view?${params.toString()}`);
  if (!res.ok) throw new Error(`Could not fetch ComfyUI image: ${res.status} ${res.statusText}`);
  const contentType = res.headers.get("content-type") || "image/png";
  const buffer = Buffer.from(await res.arrayBuffer());
  return persistBufferAsAsset(buffer, contentType);
}

const extensionFromMime = extensionFromMimeType;

async function imageUrlToBlob(imageUrl: string): Promise<{ blob: Blob; ext: string }> {
  if (imageUrl.startsWith("data:")) {
    const match = imageUrl.match(/^data:([^;,]+)(;base64)?,(.*)$/);
    if (!match) throw new Error("Invalid image data URL.");
    const mime = match[1] || "image/png";
    const payload = match[3] || "";
    const buffer = match[2] ? Buffer.from(payload, "base64") : Buffer.from(decodeURIComponent(payload));
    return { blob: new Blob([buffer], { type: mime }), ext: extensionFromMime(mime) };
  }
  // Local /api/assets/<filename> URLs are relative — server can read them
  // directly from the asset store instead of issuing an HTTP request to itself.
  const assetMatch = imageUrl.match(/^\/api\/assets\/([^/?#]+)$/);
  if (assetMatch) {
    const filename = path.basename(assetMatch[1]);
    const filePath = path.join(assetDir, filename);
    if (!filePath.startsWith(assetDir) || !fs.existsSync(filePath)) {
      throw new Error(`Local asset not found: ${filename}`);
    }
    const buffer = fs.readFileSync(filePath);
    const ext = filename.split(".").pop()?.toLowerCase() || "png";
    const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "webp" ? "image/webp" : "image/png";
    return { blob: new Blob([buffer], { type: mime }), ext: extensionFromMime(mime) };
  }
  const res = await fetch(imageUrl);
  if (!res.ok) throw new Error(`Could not fetch source image: ${res.status} ${res.statusText}`);
  const mime = res.headers.get("content-type") || "image/png";
  return { blob: new Blob([await res.arrayBuffer()], { type: mime }), ext: extensionFromMime(mime) };
}

async function uploadImageToComfy(baseUrl: string, imageUrl: string, prefix: string): Promise<string> {
  const { blob, ext } = await imageUrlToBlob(imageUrl);
  const filename = `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}.${ext}`;
  const form = new FormData();
  form.append("image", blob, filename);
  form.append("overwrite", "true");
  form.append("type", "input");
  const res = await fetch(`${baseUrl}/upload/image`, { method: "POST", body: form });
  if (!res.ok) throw new Error(`Could not upload image to ComfyUI: ${res.status} ${res.statusText}: ${await res.text()}`);
  const data = await res.json().catch(() => ({}));
  return data?.name || filename;
}

// ---- In-process generation queue --------------------------------------------
// Jobs run inside this Node process. ComfyUI can only sensibly work one prompt
// at a time on a single GPU, so we serialize jobs through a small FIFO queue
// with a concurrency cap instead of firing every request at ComfyUI at once.
// Set GENERATION_CONCURRENCY > 1 only if your ComfyUI box can truly run
// multiple prompts in parallel.
const GENERATION_CONCURRENCY = Math.max(1, parseInt(process.env.GENERATION_CONCURRENCY || "1", 10));
const jobQueue: Array<{ jobId: number; input: z.infer<typeof queueSchema> }> = [];
let activeJobs = 0;

function enqueueJob(jobId: number, input: z.infer<typeof queueSchema>) {
  jobQueue.push({ jobId, input });
  pumpQueue();
}

function pumpQueue() {
  while (activeJobs < GENERATION_CONCURRENCY && jobQueue.length > 0) {
    const next = jobQueue.shift()!;
    activeJobs += 1;
    void runComfyJob(next.jobId, next.input).finally(() => {
      activeJobs -= 1;
      pumpQueue();
    });
  }
}

async function runComfyJob(jobId: number, input: z.infer<typeof queueSchema>) {
  await storage.updateJob(jobId, { status: "running", errorMessage: null });
  try {
    const settings = await storage.getEndpointSettings();
    const baseUrl = normalizeEndpoint(settings.comfyUrl);
    const params = JSON.parse(input.paramsJson || "{}") as GenerationParams;
    const family = resolveModelFamily(params);
    const arch = MODEL_FAMILIES[family].architecture;
    const loader = resolveJobLoader(family, params, settings);
    let ipAdapterFilename: string | null = null;
    let controlnetFilename: string | null = null;
    if (params.ipAdapterEnabled) {
      if (!params.ipAdapterImageUrl) throw new Error("IPAdapter is enabled but no character reference image was provided.");
      if (!params.ipAdapterModel || params.ipAdapterModel === "none") throw new Error("IPAdapter is enabled but no IPAdapter model was selected.");
      if (!params.clipVisionModel || params.clipVisionModel === "none") throw new Error("IPAdapter is enabled but no CLIP Vision model was selected.");
      ipAdapterFilename = await uploadImageToComfy(baseUrl, params.ipAdapterImageUrl, "panel-maker-studio-ipadapter-ref");
    }
    if (params.controlnetEnabled) {
      if (!params.controlnetImageUrl) throw new Error("ControlNet is enabled but no control image was provided.");
      if (!params.controlnet || params.controlnet === "none") throw new Error("ControlNet is enabled but no ControlNet model was selected.");
      controlnetFilename = await uploadImageToComfy(baseUrl, params.controlnetImageUrl, "panel-maker-studio-controlnet-ref");
    }

    let workflow: Record<string, unknown>;
    if (input.mode === "text2image") {
      workflow = buildTextToImageWorkflow({
        prompt: input.prompt || "",
        negativePrompt: input.negativePrompt || "",
        params,
        arch,
        loader,
        ipAdapterFilename,
        controlnetFilename,
      });
    } else if (input.mode === "img2img") {
      if (!params.sourceImageUrl) throw new Error("img2img needs a source image. Move an image to img2img first.");
      const sourceFilename = await uploadImageToComfy(baseUrl, params.sourceImageUrl, "panel-maker-studio-i2i-source");
      workflow = buildImageToImageWorkflow({
        prompt: input.prompt || "",
        negativePrompt: input.negativePrompt || "",
        params,
        arch,
        loader,
        sourceFilename,
        ipAdapterFilename,
        controlnetFilename,
      });
    } else if (input.mode === "inpaint") {
      if (!params.sourceImageUrl) throw new Error("Inpainting needs a source image. Move an image to inpainting first.");
      if (!params.maskImageUrl) throw new Error("Inpainting needs a painted mask. Paint over the part you want to regenerate first.");
      const sourceFilename = await uploadImageToComfy(baseUrl, params.sourceImageUrl, "panel-maker-studio-inpaint-source");
      const maskFilename = await uploadImageToComfy(baseUrl, params.maskImageUrl, "panel-maker-studio-inpaint-mask");
      workflow = buildInpaintWorkflow({
        prompt: input.prompt || "",
        negativePrompt: input.negativePrompt || "",
        params,
        arch,
        loader,
        sourceFilename,
        maskFilename,
        ipAdapterFilename,
        controlnetFilename,
      });
    } else {
      throw new Error(`Unsupported generation mode: ${input.mode}`);
    }
    const promptId = await queuePrompt(baseUrl, workflow);
    const images = await pollHistoryForImages(baseUrl, promptId);
    const imageItems = await Promise.all(images.map(async (image) => ({
      url: await fetchComfyImageAsAssetUrl(baseUrl, image),
      filename: image.filename,
    })));
    const imageUrls = imageItems.map((image) => image.url);
    await storage.updateJob(jobId, {
      status: "done",
      imageUrl: imageUrls[0] || null,
      generatedImagesJson: JSON.stringify(imageItems),
      errorMessage: null,
    });
  } catch (err) {
    await storage.updateJob(jobId, {
      status: "error",
      errorMessage: err instanceof Error ? err.message : "Unknown ComfyUI generation error.",
    });
  }
}

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  // Jobs run in-process, so a restart leaves any in-flight job orphaned in the
  // DB as 'queued'/'running'. Mark those as errored on boot so the UI doesn't
  // poll forever on a job that will never finish.
  const resetCount = await storage.resetStuckJobs();
  if (resetCount > 0) {
    console.log(`Reset ${resetCount} stuck job(s) left over from a previous run.`);
  }

  // ---- Local image assets -----------------------------------------------------
  // Project snapshots should not embed huge data URLs in SQLite. The frontend
  // persists canvas/mask exports here first, then stores these lightweight URLs.
  app.get("/api/assets/:filename", async (req, res) => {
    const filename = path.basename(req.params.filename);
    const filePath = path.join(assetDir, filename);
    if (!filePath.startsWith(assetDir) || !fs.existsSync(filePath)) {
      return res.status(404).json({ error: "Asset not found." });
    }
    res.sendFile(filePath);
  });

  app.post("/api/assets", async (req, res) => {
    const dataUrl = String(req.body?.dataUrl || "");
    const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/);
    if (!match) return res.status(400).json({ error: "Expected a data:image data URL." });
    const buffer = Buffer.from(match[2], "base64");
    const url = persistBufferAsAsset(buffer, `image/${match[1]}`);
    res.json({ url });
  });

  // ---- Settings ---------------------------------------------------------------
  app.get("/api/settings", async (_req, res) => {
    res.json(await storage.getEndpointSettings());
  });

  app.put("/api/settings", async (req, res) => {
    const trimOrUndefined = (value: unknown): string | undefined => {
      const trimmed = String(value ?? "").trim();
      return trimmed.length ? trimmed : undefined;
    };
    const parsed = endpointSettingsSchema.safeParse({
      comfyUrl: normalizeEndpoint(req.body?.comfyUrl),
      sdxlCheckpoint: trimOrUndefined(req.body?.sdxlCheckpoint),
      animaCheckpoint: trimOrUndefined(req.body?.animaCheckpoint),
      krea2Checkpoint: trimOrUndefined(req.body?.krea2Checkpoint),
      mossCheckpoint: trimOrUndefined(req.body?.mossCheckpoint),
      mossClip: trimOrUndefined(req.body?.mossClip),
      mossVae: trimOrUndefined(req.body?.mossVae),
      // Anima: single Qwen text encoder + Qwen image VAE.
      animaClip: trimOrUndefined(req.body?.animaClip),
      animaVae: trimOrUndefined(req.body?.animaVae),
      // Krea 2: single Qwen3-VL encoder (CLIPLoader type krea2) + Qwen image VAE.
      krea2Clip: trimOrUndefined(req.body?.krea2Clip),
      krea2Vae: trimOrUndefined(req.body?.krea2Vae),
      // Legacy fields intentionally not passed through: any previously stored
      // animaClip1/animaClip2/krea2ClipL/krea2T5/krea2Clip1/krea2Clip2 are dropped on this save.
    });
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.flatten() });
    }
    res.json(await storage.updateEndpointSettings(parsed.data));
  });

  app.get("/api/comfy/options", async (_req, res) => {
    const settings = await storage.getEndpointSettings();
    res.json(await discoverComfyOptions(settings.comfyUrl));
  });

  // ---- Comics ----------------------------------------------------------------
  app.get("/api/comics", async (_req, res) => {
    res.json(await storage.listComics());
  });

  app.post("/api/comics", async (req, res) => {
    const name = String(req.body?.name || "").trim();
    if (!name) return res.status(400).json({ error: "name is required" });
    const comic = await storage.createComic(name);
    res.json(comic);
  });

  app.get("/api/comics/:id", async (req, res) => {
    const comic = await storage.getComic(Number(req.params.id));
    if (!comic) return res.status(404).json({ error: "not found" });
    res.json(comic);
  });

  app.patch("/api/comics/:id", async (req, res) => {
    const id = Number(req.params.id);
    const patch: Record<string, unknown> = {};
    if (typeof req.body?.name === "string") patch.name = req.body.name.trim();
    if (typeof req.body?.snapshotJson === "string") patch.snapshotJson = req.body.snapshotJson;
    if (typeof req.body?.position === "number") patch.position = req.body.position;
    patch.updatedAt = Date.now();
    const comic = await storage.updateComic(id, patch as Parameters<typeof storage.updateComic>[1]);
    if (!comic) return res.status(404).json({ error: "not found" });
    res.json(comic);
  });

  app.delete("/api/comics/:id", async (req, res) => {
    const id = Number(req.params.id);
    const all = await storage.listComics();
    if (all.length <= 1) {
      return res.status(400).json({ error: "Cannot delete the last remaining comic." });
    }
    await storage.deleteComic(id);
    res.json({ ok: true });
  });

  // ---- Jobs (ComfyUI) ----------------------------------------------------------
  app.get("/api/jobs", async (req, res) => {
    const comicIdRaw = req.query.comicId;
    let comicId: number;
    if (comicIdRaw !== undefined) {
      comicId = Number(comicIdRaw);
      if (!Number.isFinite(comicId) || comicId <= 0) {
        return res.status(400).json({ error: "comicId must be a positive integer" });
      }
    } else {
      // Backwards-compat: default to lowest-id comic
      const allComics = await storage.listComics();
      if (allComics.length === 0) return res.json([]);
      comicId = allComics[0].id;
    }
    res.json(await storage.listJobs(comicId));
  });

  app.get("/api/jobs/:id", async (req, res) => {
    const job = await storage.getJob(Number(req.params.id));
    if (!job) return res.status(404).json({ error: "not found" });
    res.json(job);
  });

  app.post("/api/jobs", async (req, res) => {
    // Test jobs have testRunId set and comicId null; normal jobs require a valid comicId.
    const testRunId = req.body?.testRunId !== undefined && req.body?.testRunId !== null
      ? Number(req.body.testRunId)
      : null;
    const testModel = typeof req.body?.testModel === "string" ? req.body.testModel : null;
    const isTestJob = testRunId !== null && Number.isFinite(testRunId);

    let comicId: number | null = null;
    if (!isTestJob) {
      comicId = Number(req.body?.comicId);
      if (!Number.isFinite(comicId) || comicId <= 0) {
        return res.status(400).json({ error: "comicId is required and must be a positive integer (or provide testRunId for test jobs)" });
      }
    }

    const parsed = queueSchema.safeParse({
      ...req.body,
      comicId,
      testRunId: isTestJob ? testRunId : null,
      testModel: isTestJob ? testModel : null,
      status: "queued",
      createdAt: Date.now(),
    });
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.flatten() });
    }

    // Pre-flight asset check for UNET families (Anima, Krea2). The concrete
    // model / CLIP / VAE filenames these families need often are not present in
    // a given ComfyUI install, and submitting them yields an opaque 400 blob
    // from ComfyUI's validator. When ComfyUI is reachable we resolve the
    // filenames and compare against the discovered inventory up front, blocking
    // with one actionable message instead. If ComfyUI is offline we skip the
    // check so manual/offline overrides still work.
    try {
      const settings = await storage.getEndpointSettings();
      const params = JSON.parse(parsed.data.paramsJson || "{}") as GenerationParams;
      const family = resolveModelFamily(params);
      if (MODEL_FAMILIES[family].loader.kind !== "checkpoint") {
        const options = await discoverComfyOptions(settings.comfyUrl);
        if (options.ok) {
          const uiChoice = (params.model || "").trim();
          const effectiveSettings = uiChoice
            ? { ...settings, [`${family}Checkpoint`]: uiChoice }
            : settings;
          if (family === "moss" && (!options.clipTypes.includes("moss_image") || !options.nodes.includes("EmptyFlux2LatentImage"))) {
            return res.status(400).json({ error: "MOSS Image needs native MOSS support in ComfyUI. Update ComfyUI, then refresh the model options." });
          }
          if (family === "moss" && params.mossSlg && !options.nodes.includes("SkipLayerGuidanceDiTSimple")) {
            return res.status(400).json({ error: "Skip layer guidance is unavailable in this ComfyUI install. Update ComfyUI or turn off skip layer guidance." });
          }
          const missing = findMissingAssets(family, effectiveSettings, options, process.env, params);
          if (missing.length > 0) {
            const details = missing.map((m) => `${m.label}: "${m.filename}"`).join(", ");
            return res.status(400).json({
              error:
                `${MODEL_FAMILIES[family].label} cannot run: the following file(s) were not found in ComfyUI — ${details}. ` +
                `Pick installed files in Settings (or install these) and try again.`,
              missingAssets: missing,
            });
          }
        }
      }
    } catch {
      // Discovery/parsing hiccup — don't block the job on a best-effort check;
      // ComfyUI will still validate at queue time.
    }

    const job = await storage.createJob(parsed.data);
    enqueueJob(job.id, parsed.data);
    res.json(job);
  });

  // ---- Test jobs ---------------------------------------------------------------
  app.get("/api/test-jobs", async (req, res) => {
    const testRunIdRaw = req.query.testRunId;
    if (testRunIdRaw === undefined) {
      return res.status(400).json({ error: "testRunId query param is required" });
    }
    const testRunId = Number(testRunIdRaw);
    if (!Number.isFinite(testRunId)) {
      return res.status(400).json({ error: "testRunId must be a number" });
    }
    res.json(await storage.listTestJobs(testRunId));
  });

  // ---- Panels (vertical comic rail) -------------------------------------------
  app.get("/api/panels", async (req, res) => {
    const comicIdRaw = req.query.comicId;
    let comicId: number;
    if (comicIdRaw !== undefined) {
      comicId = Number(comicIdRaw);
      if (!Number.isFinite(comicId) || comicId <= 0) {
        return res.status(400).json({ error: "comicId must be a positive integer" });
      }
    } else {
      // Backwards-compat: default to lowest-id comic
      const allComics = await storage.listComics();
      if (allComics.length === 0) return res.json([]);
      comicId = allComics[0].id;
    }
    res.json(await storage.listPanels(comicId));
  });

  app.post("/api/panels", async (req, res) => {
    const comicId = Number(req.body?.comicId);
    if (!Number.isFinite(comicId) || comicId <= 0) {
      return res.status(400).json({ error: "comicId is required and must be a positive integer" });
    }
    const all = await storage.listPanels(comicId);
    const parsed = insertPanelSchema.safeParse({
      ...req.body,
      comicId,
      caption: typeof req.body?.caption === "string" ? req.body.caption : "",
      letteringJson: typeof req.body?.letteringJson === "string" ? req.body.letteringJson : "[]",
      position: all.length,
    });
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.flatten() });
    }
    const panel = await storage.createPanel(parsed.data);
    res.json(panel);
  });

  app.patch("/api/panels/:id", async (req, res) => {
    const id = Number(req.params.id);
    const panel = await storage.updatePanel(id, req.body);
    if (!panel) return res.status(404).json({ error: "not found" });
    res.json(panel);
  });

  app.delete("/api/panels/:id", async (req, res) => {
    await storage.deletePanel(Number(req.params.id));
    res.json({ ok: true });
  });

  app.post("/api/panels/reorder", async (req, res) => {
    const schema = z.object({ comicId: z.number(), ids: z.array(z.number()) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    res.json(await storage.reorderPanels(parsed.data.comicId, parsed.data.ids));
  });

  // ---- Prompt stacks -----------------------------------------------------------
  app.get("/api/prompt-stacks", async (_req, res) => {
    res.json(await storage.listPromptStacks());
  });

  app.post("/api/prompt-stacks", async (req, res) => {
    const now = Date.now();
    const parsed = insertPromptStackSchema.safeParse({
      name: String(req.body?.name || "").trim(),
      sectionsJson: req.body?.sectionsJson,
      createdAt: now,
      updatedAt: now,
    });
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    try {
      const sections = JSON.parse(parsed.data.sectionsJson);
      if (!Array.isArray(sections)) throw new Error("Prompt stack must be an array of prompt blocks.");
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : "Invalid prompt stack JSON." });
    }
    res.json(await storage.upsertPromptStack(parsed.data));
  });

  app.delete("/api/prompt-stacks/:id", async (req, res) => {
    await storage.deletePromptStack(Number(req.params.id));
    res.json({ ok: true });
  });

  // ---- Projects ---------------------------------------------------------------
  app.get("/api/projects", async (_req, res) => {
    res.json(await storage.listProjects());
  });

  app.post("/api/projects", async (req, res) => {
    const now = Date.now();
    const parsed = insertProjectSchema.safeParse({
      name: String(req.body?.name || "").trim(),
      snapshotJson: req.body?.snapshotJson,
      createdAt: now,
      updatedAt: now,
    });
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    try {
      JSON.parse(parsed.data.snapshotJson);
    } catch {
      return res.status(400).json({ error: "Invalid project snapshot JSON." });
    }
    res.json(await storage.upsertProject(parsed.data));
  });

  app.delete("/api/projects/:id", async (req, res) => {
    await storage.deleteProject(Number(req.params.id));
    res.json({ ok: true });
  });

  // Keep unknown API requests out of the frontend's HTML fallback.
  app.use("/api", (_req, res) => res.status(404).json({ error: "API route not found." }));

  return httpServer;
}
