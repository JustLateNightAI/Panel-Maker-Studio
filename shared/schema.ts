import { sqliteTable, text, integer, uniqueIndex } from "drizzle-orm/sqlite-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { DEFAULT_ENDPOINT_SETTINGS } from "./models";

export * from "./models";

// Comics — each comic is a separate working context with its own panels/jobs.
export const comics = sqliteTable("comics", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  position: integer("position").notNull(),
  snapshotJson: text("snapshot_json").notNull().default("{}"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const insertComicSchema = createInsertSchema(comics).omit({ id: true });
export type InsertComic = z.infer<typeof insertComicSchema>;
export type Comic = typeof comics.$inferSelect;

// Generation job records — ComfyUI-backed generation status.
export const jobs = sqliteTable("jobs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  comicId: integer("comic_id"),
  mode: text("mode").notNull(), // 'text2image' | 'img2img' | 'inpaint'
  status: text("status").notNull(), // 'queued' | 'running' | 'done' | 'error'
  paramsJson: text("params_json").notNull(),
  imageUrl: text("image_url"), // result image (data URL or asset path)
  generatedImagesJson: text("generated_images_json"), // JSON array of every returned image in a batch
  errorMessage: text("error_message"),
  prompt: text("prompt").notNull().default(""),
  negativePrompt: text("negative_prompt").notNull().default(""),
  createdAt: integer("created_at").notNull(),
  testRunId: integer("test_run_id"),
  testModel: text("test_model"),
});

export const insertJobSchema = createInsertSchema(jobs).omit({ id: true });
export type InsertJob = z.infer<typeof insertJobSchema>;
export type Job = typeof jobs.$inferSelect;

// Comic panels — vertical assembly rail.
export const panels = sqliteTable("panels", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  comicId: integer("comic_id"),
  imageUrl: text("image_url").notNull(),
  caption: text("caption").notNull().default(""),
  letteringJson: text("lettering_json").notNull().default("[]"),
  position: integer("position").notNull(),
  metadataJson: text("metadata_json"),
});

export const insertPanelSchema = createInsertSchema(panels).omit({ id: true });
export type InsertPanel = z.infer<typeof insertPanelSchema>;
export type Panel = typeof panels.$inferSelect;

// Saved prompt stacks — named modular prompt presets for characters, styles, etc.
export const promptStacks = sqliteTable("prompt_stacks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  sectionsJson: text("sections_json").notNull(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
}, (table) => ({
  nameIdx: uniqueIndex("prompt_stacks_name_idx").on(table.name),
}));

export const insertPromptStackSchema = createInsertSchema(promptStacks).omit({ id: true });
export type InsertPromptStack = z.infer<typeof insertPromptStackSchema>;
export type PromptStack = typeof promptStacks.$inferSelect;

// Story/comic projects — saved snapshots of the whole working session.
export const projects = sqliteTable("projects", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  snapshotJson: text("snapshot_json").notNull(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
}, (table) => ({
  nameIdx: uniqueIndex("projects_name_idx").on(table.name),
}));

export const insertProjectSchema = createInsertSchema(projects).omit({ id: true });
export type InsertProject = z.infer<typeof insertProjectSchema>;
export type Project = typeof projects.$inferSelect;

// Key/value app settings — e.g. the JSON blob of local service endpoints.
export const appSettings = sqliteTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export type AppSetting = typeof appSettings.$inferSelect;

// ComfyUI connection and model overrides are stored server-side.
export const endpointSettingsSchema = z.object({
  comfyUrl: z.string().min(1).default(DEFAULT_ENDPOINT_SETTINGS.comfyUrl),
  // Per-family checkpoint / diffusion-model overrides. Empty/omitted => use env
  // var or the family's documented default checkpoint (see MODEL_FAMILIES).
  sdxlCheckpoint: z.string().optional(),
  animaCheckpoint: z.string().optional(),
  krea2Checkpoint: z.string().optional(),
  mossCheckpoint: z.string().optional(),
  mossClip: z.string().optional(),
  mossVae: z.string().optional(),
  // Anima uses a SINGLE Qwen text encoder (CLIPLoader) + the Qwen image VAE.
  // Empty/omitted => env var or the family's documented default.
  animaClip: z.string().optional(),
  animaVae: z.string().optional(),
  // Krea 2 uses a SINGLE Qwen3-VL encoder (CLIPLoader type krea2) + Qwen image VAE.
  krea2Clip: z.string().optional(),
  krea2Vae: z.string().optional(),
  // --- Legacy fields. Kept optional so existing stored settings still parse;
  // they are dropped on the next PUT /api/settings save (zod .parse strips
  // unknown keys). Not read anywhere anymore. ---
  animaClip1: z.string().optional(),
  animaClip2: z.string().optional(),
  krea2ClipL: z.string().optional(),
  krea2T5: z.string().optional(),
  krea2Clip1: z.string().optional(),
  krea2Clip2: z.string().optional(),
});
export type EndpointSettings = z.infer<typeof endpointSettingsSchema>;

export const comfyOptionsSchema = z.object({
  ok: z.boolean(),
  sourceUrl: z.string(),
  refreshedAt: z.number(),
  checkpoints: z.array(z.string()),
  // UNETLoader.unet_name inventory (the ComfyUI diffusion_models folder).
  diffusionModels: z.array(z.string()),
  // CLIPLoader.clip_name inventory (the ComfyUI text_encoders / clip folder).
  // Used for Anima's Qwen encoder and Krea 2's Qwen3-VL encoder.
  textEncoders: z.array(z.string()),
  clipTypes: z.array(z.string()).default([]),
  nodes: z.array(z.string()).default([]),
  samplers: z.array(z.string()),
  schedulers: z.array(z.string()),
  vaes: z.array(z.string()),
  loras: z.array(z.string()),
  controlnets: z.array(z.string()),
  upscaleModels: z.array(z.string()),
  ipAdapters: z.array(z.string()),
  clipVisionModels: z.array(z.string()),
  ipAdapterNodes: z.array(z.string()),
  embeddings: z.array(z.string()),
  error: z.string().optional(),
});
export type ComfyOptions = z.infer<typeof comfyOptionsSchema>;
